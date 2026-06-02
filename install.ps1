# install.ps1 — Instala la skill "corte-preciso" en Claude Code (Windows)
#
#   irm https://raw.githubusercontent.com/danielopazopaez/corte-preciso/main/install.ps1 | iex
#
$ErrorActionPreference = "Stop"
$Skill = "corte-preciso"
$Repo  = "https://github.com/danielopazopaez/corte-preciso.git"
$Target = Join-Path $HOME ".claude\skills\$Skill"

Write-Host ""
Write-Host "  Instalador: skill 'corte-preciso' para Claude Code" -ForegroundColor Cyan
Write-Host ""

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "  X ERROR: necesitas Git. https://git-scm.com/download/win" -ForegroundColor Red; exit 1
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "  X ERROR: necesitas Node 20+. https://nodejs.org" -ForegroundColor Red; exit 1
}
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Host "  ! AVISO: no encuentro ffmpeg. Instálalo con:  winget install Gyan.FFmpeg" -ForegroundColor Yellow
}
if (-not (Test-Path (Join-Path $HOME ".claude"))) {
  Write-Host "  X ERROR: no encuentro ~\.claude. ¿Tienes Claude Code instalado?" -ForegroundColor Red; exit 1
}

New-Item -ItemType Directory -Path (Join-Path $HOME ".claude\skills") -Force | Out-Null
if (Test-Path $Target) {
  $r = Read-Host "  Ya existe '$Skill'. ¿Actualizar? (s/n)"
  if ($r -notmatch "^[Ss]$") { Write-Host "  Cancelado."; exit 0 }
  Remove-Item -Path $Target -Recurse -Force
}

Write-Host "  -> Descargando..."
$tmp = New-TemporaryFile | ForEach-Object { Remove-Item $_; New-Item -ItemType Directory -Path $_ }
git clone --depth 1 --quiet $Repo (Join-Path $tmp "s")
Remove-Item -Path (Join-Path $tmp "s\.git") -Recurse -Force
Move-Item -Path (Join-Path $tmp "s") -Destination $Target
Remove-Item -Path $tmp -Recurse -Force

Write-Host ""
Write-Host "  OK Instalada en: $Target" -ForegroundColor Green
Write-Host "  Uso: reinicia Claude Code y di 'corta este video', o:"
Write-Host "       node `"$Target\bin\corte.mjs`" tu-video.mp4"
Write-Host "  Recuerda definir OPENAI_API_KEY (variable de entorno o .env)."
Write-Host ""
