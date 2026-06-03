#!/usr/bin/env node
/**
 * ✂️ Corte Preciso — CLI
 *
 *   node corte.mjs <video>                 → analiza y propone cortes (NO toca el vídeo)
 *   node corte.mjs <video> --apply         → aplica los cortes → <video>_cortado.mp4
 *
 * Flags:
 *   --apply              aplica el corte (si no, solo planifica + reporte)
 *   --mode sdr|hdr|auto  formato de salida (def. sdr = compatible; hdr = preserva 10-bit p/ CapCut)
 *   --keep best|last|first  qué toma conservar en repeticiones (def. best)
 *   --gap <seg>          silencio que separa frases (def. 0.45)
 *   --lead <seg>         entrada antes de cada frase (def. 0.06)
 *   --tail <seg>         respiro tras cada frase (def. 0.10)
 *   --lang <código>      idioma (def. auto; ej. es, en)
 *   --redetect           re-analiza aunque exista cuts.json
 *   --refresh            re-transcribe aunque exista transcript.json
 *   --key <sk-...>       API key OpenAI (si no, usa OPENAI_API_KEY o .env)
 *
 * Trabaja en  <dir-del-video>/<nombre>.corte/  (audio, transcript, cuts, report).
 * El vídeo original NUNCA se modifica.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname, basename, extname, resolve } from "node:path";
import {
  probeVideo, extractAudio, loadEnv, transcribe, detectCuts,
  getSilences, refineEdges, applyCuts, buildReport, defaultOutName,
} from "../lib/core.mjs";
import { refineDeep } from "../lib/refine.mjs";

// ── args ──
const argv = process.argv.slice(2);
if (!argv.length || argv.includes("-h") || argv.includes("--help")) {
  console.log(readFileSync(new URL(import.meta.url)).toString().split("\n").slice(2, 26).join("\n").replace(/^\s*\*?/gm, ""));
  process.exit(0);
}
const flag = (name, def) => { const i = argv.indexOf("--" + name); return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def; };
const has = (name) => argv.includes("--" + name);
const video = resolve(argv.find((a) => !a.startsWith("--") && (a !== flag("mode") && a !== flag("keep") && a !== flag("gap") && a !== flag("lead") && a !== flag("tail") && a !== flag("lang") && a !== flag("key"))) || "");

if (!existsSync(video)) { console.error("❌ No encuentro el vídeo: " + video); process.exit(1); }

const mode = (flag("mode", "sdr")).toLowerCase();
const keepPick = (flag("keep", "best")).toLowerCase();
const opts = {
  phraseGap: +flag("gap", 0.45),
  leadIn: +flag("lead", 0.06),
  tail: +flag("tail", 0.10),
  keepPick,
};

// ── workdir ──
const work = join(dirname(video), basename(video, extname(video)) + ".corte");
mkdirSync(work, { recursive: true });
const P = (f) => join(work, f);

// ── API key ──
const key = flag("key") ||
  loadEnv(P(".env")).OPENAI_API_KEY ||
  loadEnv(join(dirname(video), ".env")).OPENAI_API_KEY ||
  loadEnv(join(process.cwd(), ".env")).OPENAI_API_KEY ||
  process.env.OPENAI_API_KEY;

console.log(`\n✂️  CORTE PRECISO\n   Vídeo: ${video}`);
const info = probeVideo(video);
console.log(`   ${info.width}x${info.height} · ${info.fps.toFixed(0)}fps · ${info.duration.toFixed(1)}s${info.isHDR ? " · HDR" : ""}\n`);

// ── 1) transcripción (con caché) ──
let transcript;
if (existsSync(P("transcript.json")) && !has("refresh")) {
  transcript = JSON.parse(readFileSync(P("transcript.json"), "utf8"));
  console.log("📄 Transcripción en caché (usa --refresh para rehacer).");
} else {
  if (!key) { console.error("❌ Falta OPENAI_API_KEY (--key, variable de entorno o .env). Necesaria para transcribir."); process.exit(1); }
  console.log(`🎙️  Transcribiendo (~$${(info.duration / 60 * 0.006).toFixed(3)} en Whisper)…`);
  extractAudio(video, P("audio.mp3"));
  transcript = await transcribe(P("audio.mp3"), key, { language: flag("lang") });
  writeFileSync(P("transcript.json"), JSON.stringify(transcript, null, 2));
  console.log(`   ${(transcript.words || []).length} palabras con timestamp.`);
}

// ── 2) detección (con caché editable) ──
let cuts;
if (existsSync(P("cuts.json")) && !has("redetect")) {
  cuts = JSON.parse(readFileSync(P("cuts.json"), "utf8"));
  console.log("✂️  Usando cuts.json existente (edítalo a mano o usa --redetect).");
} else if (has("deep")) {
  // Motor DEEP (2 pasadas): quita silencios internos y elimina repeticiones /
  // arranques en falso / final incompleto re-transcribiendo cada tramo.
  if (!key) { console.error("❌ Falta OPENAI_API_KEY (el modo --deep re-transcribe cada tramo)."); process.exit(1); }
  if (!existsSync(P("audio.mp3"))) extractAudio(video, P("audio.mp3"));
  console.log("🔬 Modo DEEP: re-transcribiendo tramos para quitar repeticiones y arranques en falso…");
  cuts = await refineDeep(video, P("audio.mp3"), transcript, key, { srcDur: info.duration, lang: flag("lang") || "es" });
  writeFileSync(P("cuts.json"), JSON.stringify(cuts, null, 2));
} else {
  cuts = detectCuts(transcript, { ...opts, dur: info.duration });
  // Recorte de bordes por AUDIO real: elimina colas de silencio que los
  // timestamps de Whisper no reflejan.
  if (!existsSync(P("audio.mp3"))) extractAudio(video, P("audio.mp3"));
  const sils = getSilences(P("audio.mp3"));
  cuts.keep = refineEdges(cuts.keep, sils, { lead: 0.05, tail: 0.08 });
  cuts.kept_duration = +cuts.keep.reduce((s, r) => s + (r.end - r.start), 0).toFixed(2);
  cuts.refined = true;
  writeFileSync(P("cuts.json"), JSON.stringify(cuts, null, 2));
}
writeFileSync(P("report.md"), buildReport(cuts));

// ── resumen ──
console.log(`\n   Conservo ${cuts.keep.length} tomas (${cuts.kept_duration}s) · quito ${cuts.removed.length} fragmentos`);
console.log(`   De ${cuts.source_duration}s → ${cuts.kept_duration}s\n`);
console.log("🗑️  Quitado:");
for (const r of cuts.removed) console.log(`   [${r.start.toFixed(1)}-${r.end.toFixed(1)}] (${r.reason}) ${r.text.slice(0, 60)}`);
console.log("\n✅ Conservado:");
for (const k of cuts.keep) console.log(`   [${k.start.toFixed(1)}-${k.end.toFixed(1)}] ${k.text.slice(0, 60)}`);
console.log(`\n📋 Reporte: ${P("report.md")}\n📝 Plan editable: ${P("cuts.json")}`);

// ── 3) aplicar ──
if (has("apply")) {
  const out = defaultOutName(video);
  console.log(`\n⚙️  Aplicando corte (modo ${mode})…`);
  const r = applyCuts(video, cuts, out, { mode });
  console.log(`✅ Listo: ${out}${r.hdr ? "  [HDR preservado]" : ""}`);
} else {
  console.log(`\n👉 Revisa el plan. Cuando estés conforme:  node corte.mjs "${video}" --apply`);
}
