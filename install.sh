#!/usr/bin/env bash
# install.sh — Instala la skill "corte-preciso" en Claude Code (macOS / Linux)
#
#   curl -fsSL https://raw.githubusercontent.com/danielopazopaez/corte-preciso/main/install.sh | bash
#
set -euo pipefail
SKILL="corte-preciso"
REPO="https://github.com/danielopazopaez/corte-preciso.git"
TARGET="$HOME/.claude/skills/$SKILL"

echo ""
echo "  Instalador: skill 'corte-preciso' para Claude Code"
echo ""

command -v git  >/dev/null 2>&1 || { echo "  X ERROR: necesitas Git."; exit 1; }
command -v node >/dev/null 2>&1 || { echo "  X ERROR: necesitas Node 20+. https://nodejs.org"; exit 1; }
command -v ffmpeg >/dev/null 2>&1 || echo "  ! AVISO: no encuentro ffmpeg (brew install ffmpeg / apt install ffmpeg)."
[ -d "$HOME/.claude" ] || { echo "  X ERROR: no encuentro ~/.claude. ¿Tienes Claude Code instalado?"; exit 1; }

mkdir -p "$HOME/.claude/skills"
if [ -d "$TARGET" ]; then
  read -p "  Ya existe '$SKILL'. ¿Actualizar? (s/n): " r
  [[ "$r" =~ ^[Ss]$ ]] || { echo "  Cancelado."; exit 0; }
  rm -rf "$TARGET"
fi

echo "  -> Descargando..."
TMP=$(mktemp -d)
git clone --depth 1 --quiet "$REPO" "$TMP/s"
rm -rf "$TMP/s/.git"
mv "$TMP/s" "$TARGET"
rm -rf "$TMP"

echo ""
echo "  OK Instalada en: $TARGET"
echo "  Uso: reinicia Claude Code y di 'corta este video', o:"
echo "       node \"$TARGET/bin/corte.mjs\" tu-video.mp4"
echo "  Recuerda definir OPENAI_API_KEY (variable de entorno o .env)."
echo ""
