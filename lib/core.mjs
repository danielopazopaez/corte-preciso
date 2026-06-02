/**
 * Corte Preciso — núcleo.
 * Funciones puras + helpers de FFmpeg/Whisper. Sin estado global.
 *
 * Pipeline: extractAudio → transcribe → detectCuts → applyCuts → report
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { openAsBlob } from "node:fs";
import { join, basename, extname, dirname } from "node:path";
import { spawnSync } from "node:child_process";

// ──────────────────────────────────────────────────────────────────────────
// FFmpeg helpers
// ──────────────────────────────────────────────────────────────────────────

export function ff(args, opts = {}) {
  const r = spawnSync("ffmpeg", args, { encoding: "utf8", ...opts });
  if (r.error) throw new Error("No se pudo ejecutar ffmpeg. ¿Está instalado y en PATH? " + r.error.message);
  if (r.status !== 0) throw new Error("FFmpeg falló:\n" + (r.stderr || "").split("\n").slice(-12).join("\n"));
  return r;
}

export function ffprobe(args) {
  const r = spawnSync("ffprobe", args, { encoding: "utf8" });
  if (r.error) throw new Error("No se pudo ejecutar ffprobe. ¿FFmpeg en PATH? " + r.error.message);
  return (r.stdout || "").trim();
}

export function probeVideo(file) {
  const out = ffprobe(["-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate,color_transfer,codec_name",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1", file]);
  const get = (k) => (out.match(new RegExp(`^${k}=(.*)$`, "m")) || [])[1];
  const fr = (get("r_frame_rate") || "30/1").split("/");
  return {
    width: +get("width") || 0,
    height: +get("height") || 0,
    fps: fr[1] ? +fr[0] / +fr[1] : +fr[0],
    duration: +get("duration") || 0,
    colorTransfer: get("color_transfer") || "",
    codec: get("codec_name") || "",
    isHDR: get("color_transfer") === "arib-std-b67" || get("color_transfer") === "smpte2084",
  };
}

export function extractAudio(srcVideo, outMp3) {
  ff(["-y", "-i", srcVideo, "-vn", "-ac", "1", "-ar", "16000",
    "-c:a", "libmp3lame", "-b:a", "64k", outMp3]);
  return outMp3;
}

// ──────────────────────────────────────────────────────────────────────────
// Entorno (.env minimal)
// ──────────────────────────────────────────────────────────────────────────

export function loadEnv(file) {
  const env = {};
  if (file && existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i !== -1) env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
  }
  return env;
}

// ──────────────────────────────────────────────────────────────────────────
// Transcripción (Whisper / OpenAI) con timestamps por palabra
// ──────────────────────────────────────────────────────────────────────────

export async function transcribe(audioPath, apiKey, { language } = {}) {
  const blob = await openAsBlob(audioPath);
  const form = new FormData();
  form.append("file", blob, "audio.mp3");
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  if (language) form.append("language", language);

  const resp = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!resp.ok) throw new Error(`OpenAI ${resp.status}: ${(await resp.text()).slice(0, 400)}`);
  return resp.json();
}

// ──────────────────────────────────────────────────────────────────────────
// Detección de cortes (la precisión vive aquí)
// ──────────────────────────────────────────────────────────────────────────

const FILLERS = new Set([
  "eh", "ehh", "em", "emm", "mmm", "mm", "m", "este", "esto", "pues", "bueno",
  "ya", "osea", "aja", "ajá", "ah", "ahh", "no", "a", "ver", "haber", "o", "sea", "tipo",
  "uh", "uhh", "um", "umm", "like", "so",
]);

/** Normaliza: minúsculas, sin acentos, sin puntuación, tokens. */
export function normTokens(text) {
  return (text || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function commonPrefixLen(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

// Prefijo común a nivel de caracteres (para tartamudeos: "transqui" ~ "transcribe")
function commonStrPrefix(x, y) {
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

/**
 * Agrupa palabras en "frases" por huecos de silencio y construye cortes.
 *
 * Reglas (en orden):
 *  1) SILENCIO: huecos entre palabras > phraseGap separan frases; el silencio
 *     entre frases conservadas se elimina solo (solo guardamos los tramos de habla).
 *  2) MULETILLAS: frases cortas formadas solo por muletillas → se cortan.
 *  3) ARRANQUES EN FALSO / REPETICIONES: frases consecutivas que comparten el
 *     mismo inicio (≥2 tokens) forman un "grupo de tomas"; se conserva la MEJOR
 *     (más palabras, y a igualdad la de mayor duración real) y se cortan las demás.
 *  4) Lo demás se conserva.
 *
 * Devuelve { keep:[{start,end,text}], removed:[{start,end,text,reason}] }
 * con los bordes anclados a palabra (leadIn/tail) para cortes limpios.
 */
export function detectCuts(transcript, opts = {}) {
  const {
    phraseGap = 0.45,   // (fallback) silencio que separa frases si no hay segmentos
    leadIn = 0.06,      // entrar un poco antes de la 1ª palabra
    tail = 0.10,        // respiro tras la última palabra
    minPrefix = 2,      // tokens en común para considerar "misma toma"
    keepPick = "best",  // best | last | first
    dur = transcript.duration || Infinity,
  } = opts;

  const words = (transcript.words || []).map((w) => ({
    text: (w.word || "").trim(),
    start: w.start,
    end: w.end,
  })).filter((w) => w.text);

  // 1) Unidad = SEGMENTOS de Whisper (una toma/enunciado por segmento).
  //    Son mucho más fiables que agrupar por huecos de palabra.
  //    Fallback: si no hay segmentos, agrupar palabras por silencio.
  let phrases;
  if (Array.isArray(transcript.segments) && transcript.segments.length) {
    phrases = transcript.segments
      .map((s) => ({ start: s.start, end: s.end, text: (s.text || "").trim() }))
      .filter((p) => p.text);
  } else {
    phrases = [];
    let cur = null;
    for (const w of words) {
      if (!cur || w.start - cur.end > phraseGap) { cur = { words: [w], start: w.start, end: w.end }; phrases.push(cur); }
      else { cur.words.push(w); cur.end = w.end; }
    }
    for (const p of phrases) p.text = p.words.map((w) => w.text).join(" ");
  }
  for (const p of phrases) {
    p.norm = normTokens(p.text);
    p.isFiller = p.norm.length > 0 && p.norm.length <= 2 && p.norm.every((t) => FILLERS.has(t));
  }

  // Bordes precisos: anclar a las palabras reales dentro del segmento.
  function snap(p) {
    const inside = words.filter((w) => w.end > p.start && w.start < p.end);
    if (!inside.length) return { start: p.start, end: p.end };
    return {
      start: Math.min(...inside.map((w) => w.start)),
      end: Math.max(...inside.map((w) => w.end)),
    };
  }

  // Estado de decisión por frase
  const decided = phrases.map(() => null); // 'keep' | {reason}

  // 2) Muletillas
  phrases.forEach((p, i) => { if (p.isFiller) decided[i] = { cut: "muletilla / descarte verbal" }; });

  // 2b) Duplicados fantasma de Whisper: muchas palabras en un tiempo imposible.
  const nwords = (i) => phrases[i].norm.length;
  const ndur = (i) => phrases[i].end - phrases[i].start;
  const MIN_SEC_PER_WORD = 0.10; // ritmo humano máximo realista (~10 palabras/seg)
  phrases.forEach((p, i) => {
    if (decided[i]) return;
    if (nwords(i) >= 4 && ndur(i) < nwords(i) * MIN_SEC_PER_WORD) {
      decided[i] = { cut: "duplicado fantasma (timestamp imposible)" };
    }
  });

  // 3) Grupos de tomas (frases sin decidir, consecutivas, mismo inicio)
  const valid = (i) => ndur(i) >= nwords(i) * MIN_SEC_PER_WORD;
  // "mejor toma": una toma válida gana a un artefacto; luego más palabras
  // (más completa); a igualdad, la MÁS CORTA (menos silencio/duda).
  const isBetter = (i, j) => {
    const vi = valid(i), vj = valid(j);
    if (vi !== vj) return vi;
    if (nwords(i) !== nwords(j)) return nwords(i) > nwords(j);
    return ndur(i) < ndur(j);
  };
  const idxs = phrases.map((_, i) => i).filter((i) => decided[i] === null);
  let g = 0;
  while (g < idxs.length) {
    const group = [idxs[g]];
    let rep = idxs[g];
    let k = g + 1;
    while (k < idxs.length) {
      const q = phrases[idxs[k]];
      const prev = phrases[idxs[k - 1]];
      if (commonPrefixLen(prev.norm, q.norm) >= minPrefix ||
          commonPrefixLen(phrases[rep].norm, q.norm) >= minPrefix) {
        group.push(idxs[k]);
        if (nwords(idxs[k]) > nwords(rep)) rep = idxs[k];
        k++;
      } else break;
    }
    if (group.length > 1) {
      let best = group[0];
      for (const i of group) {
        if (keepPick === "first") { best = group[0]; break; }
        if (keepPick === "last") { if (i >= best) best = i; }
        else if (isBetter(i, best)) best = i;
      }
      for (const i of group) {
        decided[i] = (i === best) ? "keep"
          : { cut: i < best ? "arranque en falso / toma previa" : "toma repetida" };
      }
    } else {
      decided[group[0]] = "keep";
    }
    g += group.length;
  }

  // 3b) Fragmentos incompletos (arranques cortados / tartamudeos) que preceden
  //     a una toma que empieza igual → arranque en falso.
  const incomplete = (p) => /(\.\.\.|…)\s*$/.test(p.text.trim()) || p.norm.length <= 2;
  const headMatch = (a, b) => {
    if (!a.length || !b.length) return false;
    if (a[0] === b[0]) return true;
    return commonStrPrefix(a[0], b[0]) >= 4; // tartamudeo
  };
  for (let i = 0; i < phrases.length; i++) {
    if (decided[i] !== "keep" || !incomplete(phrases[i])) continue;
    let seen = 0;
    for (let j = i + 1; j < phrases.length && seen < 2; j++) {
      if (phrases[j].isFiller) continue;
      seen++;
      if (headMatch(phrases[i].norm, phrases[j].norm)) {
        decided[i] = { cut: "arranque en falso / fragmento" };
        break;
      }
    }
  }

  // 4) Construir keep/removed con bordes precisos (anclados a palabra)
  const clamp = (s) => Math.max(0, Math.min(dur, s));
  const keep = [];
  const removed = [];
  phrases.forEach((p, i) => {
    if (decided[i] === "keep") {
      const sn = snap(p);
      keep.push({
        start: +clamp(sn.start - leadIn).toFixed(3),
        end: +clamp(sn.end + tail).toFixed(3),
        text: p.text,
      });
    } else {
      removed.push({ start: +p.start.toFixed(3), end: +p.end.toFixed(3), text: p.text, reason: decided[i].cut });
    }
  });
  keep.sort((a, b) => a.start - b.start);

  const keptDur = keep.reduce((s, r) => s + (r.end - r.start), 0);
  return {
    source_duration: +(transcript.duration || 0).toFixed(2),
    kept_duration: +keptDur.toFixed(2),
    leadIn, tail,
    keep, removed,
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Silencio real por AUDIO (silencedetect) — para recortar bordes con precisión
// ──────────────────────────────────────────────────────────────────────────

/** Devuelve intervalos de silencio [{s,e}] (en segundos, tiempo de origen). */
export function getSilences(file, { noiseDb = -30, minSil = 0.22 } = {}) {
  const r = spawnSync("ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-af", `silencedetect=noise=${noiseDb}dB:d=${minSil}`, "-f", "null", "-"],
    { encoding: "utf8" });
  const text = (r.stderr || "") + (r.stdout || "");
  const sils = [];
  let s = null;
  for (const m of text.matchAll(/silence_(start|end):\s*(-?[0-9.]+)/g)) {
    if (m[1] === "start") s = parseFloat(m[2]);
    else if (s !== null) { sils.push({ s, e: parseFloat(m[2]) }); s = null; }
  }
  return sils;
}

/**
 * Recorta el INICIO y el FINAL de cada toma al habla real, usando los silencios
 * detectados por audio. Soluciona "silencios al final" que los timestamps de
 * Whisper no reflejan. No toca pausas internas (preserva cadencia natural).
 */
export function refineEdges(keep, silences, { lead = 0.05, tail = 0.08, minLen = 0.25 } = {}) {
  return keep.map((r) => {
    let s0 = r.start, e0 = r.end;
    for (const z of silences) {
      // silencio que cubre el INICIO de la toma → entrar tras él
      if (z.s <= s0 + 0.05 && z.e > s0 && z.e < e0 - minLen) s0 = Math.max(s0, z.e - lead);
      // silencio que cubre el FINAL de la toma (cola) → cortar al empezar el silencio
      if (z.s > s0 + minLen && z.e >= e0 - 0.05) e0 = Math.min(e0, z.s + tail);
    }
    if (e0 - s0 < minLen) { s0 = r.start; e0 = r.end; } // no recortar en exceso
    return { ...r, start: +s0.toFixed(3), end: +e0.toFixed(3) };
  });
}

// ──────────────────────────────────────────────────────────────────────────
// Aplicar cortes (FFmpeg, un solo pase, A/V en sync, HDR-aware)
// ──────────────────────────────────────────────────────────────────────────

const TONEMAP =
  "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709," +
  "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";

/**
 * mode: "auto"  → SDR compatible si es HDR (tonemap), copia formato si no
 *       "sdr"   → fuerza SDR 8-bit compatible (reproducible en todos lados)
 *       "hdr"   → preserva HDR 10-bit (HEVC) para reimportar a editores (CapCut)
 */
export function applyCuts(srcVideo, cuts, outPath, { mode = "auto" } = {}) {
  const info = probeVideo(srcVideo);
  const ranges = [...cuts.keep].sort((a, b) => a.start - b.start);
  if (!ranges.length) throw new Error("No hay tramos que conservar.");
  const between = ranges.map((r) => `between(t,${r.start.toFixed(3)},${r.end.toFixed(3)})`).join("+");

  const wantHDR = mode === "hdr" || (mode === "auto" && false); // auto = SDR salvo que pidan hdr
  let vChain, vCodec;
  if (wantHDR && info.isHDR) {
    vChain = `select='${between}',setpts=N/FRAME_RATE/TB`;
    vCodec = ["-c:v", "libx265", "-crf", "18", "-pix_fmt", "yuv420p10le",
      "-x265-params", "hdr-opt=1:repeat-headers=1:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", "-tag:v", "hvc1"];
  } else {
    vChain = `select='${between}',setpts=N/FRAME_RATE/TB` + (info.isHDR ? `,${TONEMAP}` : ",format=yuv420p");
    vCodec = ["-c:v", "libx264", "-profile:v", "high", "-level", "4.2", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "medium"];
  }

  const filter = `[0:v]${vChain}[v];[0:a]aselect='${between}',asetpts=N/SR/TB[a]`;
  ff(["-y", "-i", srcVideo, "-filter_complex", filter, "-map", "[v]", "-map", "[a]",
    ...vCodec, "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outPath]);
  return { outPath, ranges, info, hdr: wantHDR && info.isHDR };
}

// ──────────────────────────────────────────────────────────────────────────
// Reporte legible
// ──────────────────────────────────────────────────────────────────────────

export function buildReport(cuts) {
  const fmt = (s) => {
    const m = Math.floor(s / 60), ss = (s % 60).toFixed(1).padStart(4, "0");
    return `${m}:${ss}`;
  };
  let md = `# ✂️ Reporte de corte\n\n`;
  md += `- Duración original: **${fmt(cuts.source_duration)}** (${cuts.source_duration}s)\n`;
  md += `- Duración final: **${fmt(cuts.kept_duration)}** (${cuts.kept_duration}s)\n`;
  md += `- Recortado: **${(cuts.source_duration - cuts.kept_duration).toFixed(1)}s** · tomas conservadas: ${cuts.keep.length} · fragmentos quitados: ${cuts.removed.length}\n\n`;
  md += `## ✅ Conservado\n\n`;
  for (const k of cuts.keep) md += `- [${fmt(k.start)}–${fmt(k.end)}] ${k.text}\n`;
  md += `\n## 🗑️ Quitado\n\n`;
  for (const r of cuts.removed) md += `- [${fmt(r.start)}–${fmt(r.end)}] _(${r.reason})_ ${r.text}\n`;
  return md;
}

export function defaultOutName(srcVideo, suffix = "_cortado", ext = ".mp4") {
  return join(dirname(srcVideo), basename(srcVideo, extname(srcVideo)) + suffix + ext);
}
