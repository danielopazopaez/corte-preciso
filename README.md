# ✂️ AutoCorte — corte de vídeo automático

> Cortador de vídeo por IA para Claude Code. Hace **una cosa, excelente**: quitar lo que sobra.

Elimina **silencios**, **muletillas** (`eh`, `mmm`, `este`…), **arranques en falso**, **tartamudeos** y **tomas repetidas** de tus grabaciones, conservando siempre **la mejor toma** de cada frase. Pasa de una grabación bruta a un vídeo "al grano" en segundos, sin editar a mano.

[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-green)](LICENSE)
[![Windows](https://img.shields.io/badge/Windows-✓-blue)](#) [![macOS](https://img.shields.io/badge/macOS-✓-blue)](#) [![Linux](https://img.shields.io/badge/Linux-✓-blue)](#)

---

## ✨ Por qué es distinta

- 🎯 **Precisión real.** No corta solo por volumen de audio (como los cortadores de silencio clásicos): **transcribe** y entiende el texto, así detecta cuando te equivocas y repites, cuando arrancas en falso, o cuando tartamudeas — y conserva la toma buena.
- 🔁 **No destructiva y reversible.** Tu vídeo original nunca se toca. Genera un **plan editable** (`cuts.json`) y un **reporte legible** (`report.md`) de qué se quita y por qué. ¿No te gusta un corte? Lo mueves en el JSON y listo.
- 🎬 **Bordes limpios.** Cada toma se ancla a tus palabras reales: no clipea el inicio ni deja cola de silencio.
- 📱 **HDR-aware.** Detecta vídeo HDR de iPhone (HLG/10-bit) y lo entrega reproducible en cualquier lado (SDR) o preservado en 10-bit para reimportarlo a tu editor.
- 🪶 **Ligera.** Solo Node + FFmpeg. Sin dependencias npm, sin Python.

> Hace **solo corte**. Para subtítulos y filtros, exporta el clip y termínalo en tu editor favorito.

## 📦 Requisitos

- [**FFmpeg**](https://ffmpeg.org/) y `ffprobe` en el PATH.
- **Node.js 20+**.
- Una **API key de OpenAI** (transcripción Whisper, ≈ $0.006/min).

## 🚀 Instalación

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/danielopazopaez/autocorte/main/install.ps1 | iex
```

**macOS / Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/danielopazopaez/autocorte/main/install.sh | bash
```

O manual:
```bash
git clone https://github.com/danielopazopaez/autocorte ~/.claude/skills/autocorte
```

Pon tu API key en una variable de entorno `OPENAI_API_KEY`, o en un archivo `.env`.

## 🎬 Uso

Desde Claude Code, di *"corta este vídeo"* o `/autocorte`, o usa el CLI:

```bash
# 1) Planificar (NO toca el vídeo): muestra qué se quita y qué se conserva
node bin/corte.mjs "mi-video.mp4"

# 2) Aplicar cuando estés conforme
node bin/corte.mjs "mi-video.mp4" --apply
```

Salida: `mi-video_cortado.mp4` + carpeta `mi-video.corte/` con el plan y el reporte.

### Opciones útiles

```bash
node bin/corte.mjs video.mp4 --deep --apply         # motor 2 pasadas: quita silencios internos + repeticiones intra-frase
node bin/corte.mjs video.mp4 --apply --mode hdr     # preserva 10-bit para reimportar a CapCut
node bin/corte.mjs video.mp4 --keep last            # en repeticiones, conserva la última toma
node bin/corte.mjs video.mp4 --lead 0.15 --tail 0.04 # bordes más holgados al inicio, más secos al final
node bin/corte.mjs video.mp4 --lang es              # fija el idioma
```

### 🔬 Modo `--deep` (recomendado para tomas repetidas)

El modo normal corta por **segmento** de Whisper y no ve las repeticiones que
Whisper mete *dentro* de un segmento (p. ej. "subtítulos, imágenes, subtítulos,
imágenes, sonidos…"). `--deep` quita además los **silencios internos** y
**re-transcribe cada tramo** para eliminar arranques en falso, repeticiones y
finales incompletos, conservando la última toma buena. Cuesta unas pocas
transcripciones extra (céntimos) y deja el corte realmente "al grano".

## 🧠 Cómo decide los cortes

1. Transcribe con **Whisper** (timestamps por palabra).
2. Toma cada **segmento** como una "toma".
3. Quita **muletillas** (frases cortas solo de relleno).
4. Agrupa **tomas que empiezan igual** y conserva la **más completa**; corta arranques en falso y repeticiones.
5. Detecta **fragmentos y tartamudeos** ("transqui" → "transcribe") y los quita.
6. Ancla los bordes a tus palabras y corta con FFmpeg en un solo pase (A/V en sync).

## 🙏 Créditos

- Inspirado por [auto-editor](https://github.com/WyattBlue/auto-editor) (dominio público) en la idea de cortar "espacio muerto" — aquí añadimos comprensión del texto para cortar errores.
- Construido sobre [FFmpeg](https://ffmpeg.org/) y [Whisper](https://platform.openai.com/docs/guides/speech-to-text) (OpenAI).

## 📄 Licencia

[MIT](LICENSE) — úsala, modifícala, regálala o véndela. Conserva el aviso de copyright.
