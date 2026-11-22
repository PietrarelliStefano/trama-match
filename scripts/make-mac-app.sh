#!/usr/bin/env bash
# Crea Trama Match.app: si apre con un doppio clic (Applicazioni, Launchpad, Dock), ha la sua finestra
# e la sua icona, e si chiude come ogni app (⌘Q). Usa questa cartella: dopo un `git pull` basta
# riaprire l'app, che si aggiorna da sola. I dati restano in Dati accanto al programma, o in ~/TramaMatch.
#
# Uso (sul Mac):  ./scripts/make-mac-app.sh            → /Applications (o ~/Applications)
#                 ./scripts/make-mac-app.sh ~/Desktop  → in un'altra cartella
set -euo pipefail

[ "$(uname)" = "Darwin" ] || { echo "Va eseguito sul Mac."; exit 1; }
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-}"
if [ -z "$DEST" ]; then
  if [ -w /Applications ]; then DEST="/Applications"; else DEST="$HOME/Applications"; fi
fi
mkdir -p "$DEST"
APP="$DEST/Trama Match.app"
ID="it.trama.match"
# L'app col nome di prima (MatchMind.app, fatta da questo script) lascia il posto alla nuova: docs/RINOMINA.md §3.
OLD_APP="$DEST/MatchMind.app"
if [ -d "$OLD_APP" ] && grep -q "it.matchmind.app" "$OLD_APP/Contents/Info.plist" 2>/dev/null; then
  echo "Tolgo $OLD_APP (sostituita da Trama Match.app; se è nel Dock, toglila anche da lì)."
  rm -rf "$OLD_APP"
fi

# Non sovrascrivere un'altra app con lo stesso nome.
if [ -e "$APP" ] && ! grep -q "$ID" "$APP/Contents/Info.plist" 2>/dev/null; then
  echo "Esiste già $APP e non è stata creata da questo script: spostala o scegli un'altra cartella."
  exit 1
fi

echo "Preparo motore e interfaccia (la prima volta può richiedere qualche minuto)…"
"$REPO/start.sh" --prepare

echo "Creo ${APP}…"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# Icona: dal PNG 1024×1024 a tutte le misure di macOS.
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ICONSET="$WORK/AppIcon.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$REPO/scripts/assets/TramaMatch.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$REPO/scripts/assets/TramaMatch.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

VERSION="$(git -C "$REPO" log -1 --format=%cd --date=format:%Y.%m.%d 2>/dev/null || echo 1.0)"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Trama Match</string>
  <key>CFBundleDisplayName</key><string>Trama Match</string>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleExecutable</key><string>TramaMatch</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.sports</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Uso personale</string>
  <key>NSDesktopFolderUsageDescription</key><string>Trama Match tiene programma, dati e video nella sua cartella sulla Scrivania.</string>
</dict>
</plist>
PLIST

# Avvio: prepara (solo se serve), poi motore + finestra. Senza Terminale: i messaggi vanno nella cartella log dei dati.
REPO_Q="$(printf '%q' "$REPO")"
cat > "$APP/Contents/MacOS/launcher.sh" <<LAUNCHER
#!/bin/bash
REPO=$REPO_Q
# Un'app aperta dal Finder non vede il PATH del Terminale: ffmpeg, python e node di Homebrew stanno qui.
export PATH="/opt/homebrew/bin:/usr/local/bin:\$PATH"
# Node installato con nvm (serve solo quando l'interfaccia va ricostruita dopo un aggiornamento).
[ -s "\$HOME/.nvm/nvm.sh" ] && . "\$HOME/.nvm/nvm.sh" >/dev/null 2>&1
[ -d "\$REPO/../Dati" ] && export TRAMA_MATCH_HOME="\${TRAMA_MATCH_HOME:-\${MATCHMIND_HOME:-\$(cd "\$REPO/../Dati" && pwd)}}"
DEFAULT_HOME="\$HOME/TramaMatch"
[ -d "\$HOME/MatchMind" ] && [ ! -d "\$HOME/TramaMatch" ] && DEFAULT_HOME="\$HOME/MatchMind"
LOGS="\${TRAMA_MATCH_HOME:-\${MATCHMIND_HOME:-\$DEFAULT_HOME}}/log"
mkdir -p "\$LOGS"
fail() {
  osascript -e "display dialog \"\$1\" buttons {\"OK\"} default button 1 with icon stop with title \"Trama Match\"" >/dev/null
  exit 1
}
: >>"\$LOGS/avvio.log" 2>/dev/null \\
  || fail "macOS non permette a Trama Match di usare la sua cartella. Apri Impostazioni di Sistema, Privacy e sicurezza, File e cartelle, e abilita la Scrivania per Trama Match; poi riapri l'app."
[ -x "\$REPO/start.sh" ] || fail "Non trovo Trama Match in \$REPO. Se hai spostato la cartella, rifai l'app con scripts/make-mac-app.sh."
if [ ! -f "\$REPO/engine/.venv/.installed" ] || [ "\$REPO/engine/pyproject.toml" -nt "\$REPO/engine/.venv/.installed" ] \\
   || [ ! -f "\$REPO/app/dist/index.html" ] || [ -n "\$(find "\$REPO/app/src" "\$REPO/app/index.html" -newer "\$REPO/app/dist/index.html" -print -quit 2>/dev/null)" ]; then
  osascript -e 'display notification "Aggiorno Trama Match: qualche istante." with title "Trama Match"' >/dev/null 2>&1 || true
fi
"\$REPO/start.sh" --prepare >>"\$LOGS/avvio.log" 2>&1 \\
  || fail "Trama Match non è riuscito a prepararsi. Dettagli in \$LOGS/avvio.log"
export TRAMA_MATCH_ICON="\$(cd "\$(dirname "\$0")/../Resources" && pwd)/AppIcon.icns"
cd "\$REPO"
VENV_PY="\$REPO/engine/.venv/bin/python"
# Il python del venv rilancia quello dentro Python.app, e il Mac lo vede come un'altra app (seconda icona nel Dock).
# Una copia dentro questa app resta Trama Match; il venv si indica con __PYVENV_LAUNCHER__. Si rinnova se Python cambia.
HERE_PY="\$(cd "\$(dirname "\$0")" && pwd)/TramaMatch-python"
BASE_PY="\$("\$VENV_PY" -c 'import sys; print(sys.base_prefix)')/Resources/Python.app/Contents/MacOS/Python"
if [ -x "\$BASE_PY" ]; then
  if ! cmp -s "\$BASE_PY" "\$HERE_PY"; then
    if cp -f "\$BASE_PY" "\$HERE_PY" 2>>"\$LOGS/avvio.log"; then
      codesign --force --deep -s - -i $ID "\$(cd "\$(dirname "\$0")/../.." && pwd)" >>"\$LOGS/avvio.log" 2>&1
    else
      rm -f "\$HERE_PY"
    fi
  fi
fi
if [ -x "\$HERE_PY" ] && __PYVENV_LAUNCHER__="\$VENV_PY" "\$HERE_PY" -c 'import trama_match.desktop' 2>>"\$LOGS/avvio.log"; then
  export __PYVENV_LAUNCHER__="\$VENV_PY"
  exec "\$HERE_PY" -m trama_match.desktop >>"\$LOGS/trama-match.log" 2>&1
fi
# Riserva: funziona comunque, con l'icona di Python accanto.
exec "\$VENV_PY" -m trama_match.desktop >>"\$LOGS/trama-match.log" 2>&1
LAUNCHER
chmod +x "$APP/Contents/MacOS/launcher.sh"

# La Scrivania è protetta: macOS chiede il permesso solo a un'app con un eseguibile vero e firmato, non a uno script.
command -v clang >/dev/null || { echo "Serve il compilatore: esegui 'xcode-select --install' e riprova."; exit 1; }
cat > "$WORK/starter.c" <<'STARTER'
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) {
  char self[PATH_MAX], real[PATH_MAX], script[PATH_MAX];
  uint32_t n = sizeof self;
  if (_NSGetExecutablePath(self, &n) || !realpath(self, real)) return 1;
  snprintf(script, sizeof script, "%s/launcher.sh", dirname(real));
  execl("/bin/bash", "bash", script, (char *)NULL);
  return 1;
}
STARTER
clang -O2 -o "$APP/Contents/MacOS/TramaMatch" "$WORK/starter.c"
cp -f "$("$REPO/engine/.venv/bin/python" -c 'import sys; print(sys.base_prefix)')/Resources/Python.app/Contents/MacOS/Python" "$APP/Contents/MacOS/TramaMatch-python"
codesign --force --deep -s - -i "$ID" "$APP"
touch "$APP"   # il Finder rilegge l'icona

echo ""
echo "Fatto: $APP"
echo "Aprila con un doppio clic (o da Launchpad); per tenerla nel Dock: clic destro sull'icona → Opzioni → Mantieni nel Dock."
