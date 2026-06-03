/**
 * refine.mjs — Motor "deep" de AutoCorte.
 *
 * Pipeline de DOS pasadas (mucho más preciso que detectCuts a nivel segmento):
 *   1) Segmentos de Whisper como columna (bordes de frase fiables).
 *   2) Descartar frases finales incompletas ("...") o sobrantes (<=2 tokens).
 *   3) Quitar SILENCIOS INTERNOS reales (silencedetect) dentro de cada frase.
 *   4) Re-transcribir cada tramo y eliminar ARRANQUES EN FALSO / REPETICIONES
 *      (toma i descartada si es prefijo de i+1, igual, o comparte >=3 palabras
 *       de arranque — la misma frase dicha otra vez). Se conserva la última.
 *
 * Resuelve los casos que detectCuts NO ve: repeticiones y colas incompletas que
 * Whisper mete DENTRO de un mismo segmento.
 */
import { spawnSync } from "node:child_process";
import { getSilences, transcribe } from "./core.mjs";

const norm = (s) => (s || "").toLowerCase().normalize("NFD")
  .replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").trim().replace(/\s+/g, " ");
const leadWords = (a, b) => {
  const x = a.split(" "), y = b.split(" ");
  let k = 0; while (k < x.length && k < y.length && x[k] === y[k]) k++;
  return k;
};
// fracción de palabras (únicas) de `short` que aparecen en `long`.
const containedFrac = (short, long) => {
  const sw = [...new Set(short.split(" ").filter(Boolean))];
  if (!sw.length) return 0;
  const L = new Set(long.split(" ").filter(Boolean));
  return sw.filter((w) => L.has(w)).length / sw.length;
};
/** ¿a y b son la misma toma? (prefijo, igual, mismo arranque, o contención) */
const sameTake = (a, b) => {
  if (!a || !b) return false;
  if (b.startsWith(a) || a.startsWith(b) || a === b) return true;
  if (leadWords(a, b) >= 3) return true;
  const [s, l] = a.split(" ").length <= b.split(" ").length ? [a, b] : [b, a];
  return s.split(" ").filter(Boolean).length >= 4 && containedFrac(s, l) >= 0.8;
};

/** Divide un [start,end] restando silencios internos largos, con padding. */
function splitBySilence(seg, silences, { minInternal, pad, srcDur }) {
  const internal = silences.filter((z) => z.e > seg.start + 0.05 && z.s < seg.end - 0.05);
  let cursor = seg.start; const subs = [];
  for (const z of internal) {
    const cutStart = Math.max(seg.start, z.s);
    if (cutStart - cursor > 0.15) subs.push({ start: cursor, end: cutStart });
    cursor = Math.min(seg.end, z.e);
  }
  if (subs.length === 0) subs.push({ start: seg.start, end: seg.end });
  else if (seg.end - cursor > 0.15) subs.push({ start: cursor, end: seg.end });
  else subs[subs.length - 1].end = seg.end; // cubrir el borde de frase (no clipear)
  return subs.map((s) => ({
    start: +Math.max(0, s.start - pad).toFixed(3),
    end: +Math.min(srcDur, s.end + pad).toFixed(3),
  }));
}

/**
 * Motor deep. Devuelve { keep:[{start,end,text}], removed:[{...,reason}] }.
 * @param video    ruta del vídeo original
 * @param audioMp3 ruta del audio extraído (para silencedetect + re-transcripción)
 * @param transcript  resultado Whisper (segments + words)
 * @param apiKey   OpenAI key (re-transcripción por tramo)
 */
export async function refineDeep(video, audioMp3, transcript, apiKey, opts = {}) {
  const {
    minInternal = 0.50,  // silencio interno mínimo a quitar (s)
    pad = 0.10,          // respiro a cada lado
    noiseDb = -32,       // umbral de silencio
    lang = "es",
    srcDur = transcript.duration || Infinity,
  } = opts;

  // 1) segmentos; descartar incompletos/sobrantes (al final de la lista)
  let segs = (transcript.segments || [])
    .map((s) => ({ start: s.start, end: s.end, text: (s.text || "").trim() }))
    .filter((s) => s.text);
  segs = segs.filter((s) => {
    const incompleto = /(\.\.\.|…)\s*$/.test(s.text);
    const sobrante = norm(s.text).split(" ").filter(Boolean).length <= 2;
    return !incompleto && !sobrante;
  });

  // 2) silencios reales del audio
  const silences = getSilences(audioMp3, { noiseDb, minSil: minInternal });

  // 3) dividir cada frase por silencios internos
  let ranges = [];
  for (const seg of segs) ranges.push(...splitBySilence(seg, silences, { minInternal, pad, srcDur }));
  ranges.sort((a, b) => a.start - b.start);
  // fusionar solapes tras el padding
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end + 0.05) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }

  // 4) re-transcribir cada tramo y eliminar arranques en falso / repeticiones
  for (let i = 0; i < merged.length; i++) {
    const r = merged[i]; const tmp = audioMp3.replace(/\.mp3$/i, `.r${i}.mp3`);
    spawnSync("ffmpeg", ["-y", "-ss", `${r.start}`, "-to", `${r.end}`, "-i", video,
      "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", tmp], { encoding: "utf8" });
    let txt = "";
    try { txt = ((await transcribe(tmp, apiKey, { language: lang })).text || "").trim(); } catch {}
    r.text = txt; r.n = norm(txt);
  }

  const drop = new Array(merged.length).fill(false);
  for (let i = 0; i < merged.length; i++) if (!merged[i].n) drop[i] = true; // tramos sin voz
  // Comparar cada toma con la ANTERIOR conservada; si son la misma toma,
  // descartar la más corta (menos completa).
  let prev = -1;
  for (let i = 0; i < merged.length; i++) {
    if (drop[i]) continue;
    if (prev >= 0 && sameTake(merged[prev].n, merged[i].n)) {
      if (merged[prev].n.split(" ").length <= merged[i].n.split(" ").length) { drop[prev] = true; prev = i; }
      else drop[i] = true;
    } else prev = i;
  }

  const keep = [], removed = [];
  merged.forEach((r, i) => {
    const o = { start: r.start, end: r.end, text: r.text };
    if (drop[i]) removed.push({ ...o, reason: "arranque en falso / repetición" });
    else keep.push(o);
  });

  return {
    source_duration: +(transcript.duration || 0).toFixed(2),
    kept_duration: +keep.reduce((s, r) => s + (r.end - r.start), 0).toFixed(2),
    leadIn: pad, tail: pad, deep: true, keep, removed,
  };
}
