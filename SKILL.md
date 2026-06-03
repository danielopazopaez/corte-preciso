---
name: autocorte
description: Corta vídeos automáticamente y con precisión quirúrgica — elimina silencios, muletillas ("eh", "mmm"), arranques en falso, tartamudeos y tomas repetidas, conservando siempre la mejor toma. Transcribe el audio con timestamps por palabra y decide los cortes; el vídeo original nunca se toca y todo es reversible (plan editable + reporte). Úsala cuando alguien quiera limpiar una grabación bruta, quitar errores al hablar, cortar silencios, o dejar un vídeo "al grano" sin editar a mano. Solo hace CORTE (no subtítulos ni filtros). Triggers: "corta este vídeo", "quítame los silencios", "elimina mis errores", "limpia esta grabación", "quita las muletillas", "deja solo lo bueno", "corte automático", "edita los cortes".
---

# ✂️ AutoCorte

Cortador de vídeo por IA enfocado en **una sola cosa, hecha excelente**: quitar lo que sobra.

- Quita **silencios**, **muletillas**, **arranques en falso**, **tartamudeos** y **tomas repetidas**.
- Conserva **la mejor toma** de cada frase.
- **No destructivo**: el original no se toca; genera `<nombre>_cortado.mp4`.
- **Reversible y transparente**: un plan editable (`cuts.json`) + un reporte legible (`report.md`).
- **HDR-aware**: detecta vídeo HDR de iPhone y lo entrega reproducible (SDR) o preservado (10-bit) para reimportar a editores.

> Hace SOLO corte. Para subtítulos/filtros, exporta el clip y termínalo en tu editor.

## Requisitos

- **FFmpeg** y **ffprobe** en PATH.
- **Node 20+** (usa `fetch`/`FormData`/`openAsBlob` nativos; sin dependencias npm).
- **OPENAI_API_KEY** (transcripción Whisper, ≈ $0.006/min). Vía `--key`, variable de entorno, o un `.env`.

## Cómo la uso (flujo del agente)

1. **Pide el vídeo**: ruta del archivo a cortar. Si no hay `OPENAI_API_KEY`, pídela y guárdala en un `.env` (nunca la imprimas).
2. **Planifica** (no toca el vídeo):
   ```bash
   node bin/corte.mjs "<ruta-del-video>"
   ```
   Esto transcribe (con caché), detecta los cortes y escribe `<video>.corte/cuts.json` + `report.md`. Muestra al usuario el resumen de **lo que se quita y lo que se conserva**.
3. **Espera revisión.** El usuario puede pedir ajustes (ver "Ajustes finos"). Si quiere quitar/recuperar un corte concreto, edita `cuts.json` (mover entre `keep` y `removed`) — no hace falta re-detectar.
4. **Aplica** cuando dé el OK:
   ```bash
   node bin/corte.mjs "<ruta-del-video>" --apply
   ```
   Genera `<video>_cortado.mp4` y lo abre para verificar.

**Regla dura:** nunca apliques el corte sin haber mostrado antes el plan, salvo que el usuario pida "corta y aplica directo".

## Ajustes finos (flags)

| Flag | Qué hace | Def. |
|---|---|---|
| `--apply` | Aplica el corte (si no, solo planifica) | — |
| `--deep` | **Motor 2 pasadas**: quita silencios internos + elimina repeticiones / arranques en falso / final incompleto (re-transcribe cada tramo). Requiere `OPENAI_API_KEY`. | — |
| `--mode sdr\|hdr\|auto` | Formato de salida. `sdr`=compatible; `hdr`=preserva 10-bit para reimportar a CapCut/editor | `sdr` |
| `--keep best\|last\|first` | Qué toma conservar en repeticiones (`best`=más completa) | `best` |
| `--gap <seg>` | Silencio que separa frases (fallback sin segmentos) | `0.45` |
| `--lead <seg>` | Entrada antes de cada frase (evita clipear el inicio) | `0.06` |
| `--tail <seg>` | Respiro tras cada frase (evita cola de silencio) | `0.10` |
| `--lang <código>` | Idioma de la transcripción (ej. `es`, `en`) | auto |
| `--redetect` | Re-analiza aunque exista `cuts.json` | — |
| `--refresh` | Re-transcribe aunque exista `transcript.json` | — |
| `--key <sk-...>` | API key de OpenAI | — |

Síntomas → ajuste:
- *Se come palabras al inicio* → sube `--lead` (0.12–0.20).
- *Queda cola de silencio* → baja `--tail` (0.04).
- *Une o separa tomas de más* → ajusta `--gap`.
- *En repeticiones quieres la última toma* → `--keep last`.

## Cómo decide los cortes (metodología)

1. **Unidad = segmentos de Whisper** (una toma/enunciado por segmento; más fiable que cortar por huecos de palabra).
2. **Muletillas**: frases de ≤2 tokens compuestas solo por muletillas (`eh`, `mmm`, `no`, `ah`, `este`, `o sea`, …) → fuera.
3. **Grupos de tomas**: frases consecutivas que comparten el mismo inicio (≥2 tokens) se agrupan; se conserva la **mejor** (más palabras; a igualdad, mayor duración real) y se cortan las demás (arranques en falso / repeticiones).
4. **Fragmentos y tartamudeos**: frases incompletas (terminan en "…" o ≤2 tokens) seguidas por una toma que empieza igual — incluyendo tartamudeos por prefijo de caracteres ("transqui" → "transcribe") — → fuera.
5. **Bordes precisos**: cada toma conservada se ancla a sus palabras reales con `lead`/`tail`, eliminando silencios al inicio/fin sin clipear.
6. **Corte A/V sincronizado**: un solo pase de FFmpeg con `select`/`aselect`.

### Modo DEEP (`--deep`) — recomendado para grabaciones con tomas repetidas

El modo por defecto trabaja a nivel de **segmento** de Whisper, y no ve las
repeticiones o colas incompletas que Whisper mete **dentro** de un mismo segmento
(p. ej. "subtítulos, imágenes, subtítulos, imágenes, sonidos…"). `--deep` lo
resuelve con dos pasadas (`lib/refine.mjs`):

1. Usa los segmentos de Whisper como columna (bordes de frase fiables).
2. Descarta frases finales **incompletas** ("…") o **sobrantes** (≤2 tokens).
3. Quita **silencios internos** reales de cada frase (`silencedetect`), no solo los bordes.
4. **Re-transcribe cada tramo** y elimina **arranques en falso / repeticiones**:
   una toma se descarta si es prefijo de la siguiente, es igual, o comparte ≥3
   palabras de arranque (misma frase dicha otra vez). Se conserva la última completa.

Cuesta unas pocas transcripciones extra de Whisper (céntimos), pero deja el corte
"al grano" sin repeticiones. Verificación: transcribe el resultado y comprueba que
no quedan frases duplicadas ni colas incompletas.

## Archivos

```
autocorte/
├── SKILL.md
├── README.md
├── LICENSE                (MIT)
├── package.json
├── install.sh / install.ps1
├── bin/corte.mjs          (CLI)
├── lib/core.mjs           (transcribe + detect + cut + report)
└── lib/refine.mjs         (motor --deep: silencios internos + dedup por re-transcripción)
```

El espacio de trabajo de cada vídeo vive en `<dir-del-video>/<nombre>.corte/`
(`audio.mp3`, `transcript.json`, `cuts.json`, `report.md`). El original nunca se modifica.
