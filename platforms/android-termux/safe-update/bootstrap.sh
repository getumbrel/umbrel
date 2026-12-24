#!/usr/bin/env bash
# One time, in the normal Termux prompt (~ $): installs the `umbrel-update` command.
# Trust model: this first download trusts GitHub over HTTPS; every update after it is
# verified against the public key in allowed_signers.
set -euo pipefail
REPO="${UA_REPO:-brawlstarsarthurgg415-byte/umbrel-on-android}"
BRANCH="${UA_BRANCH:-android-termux}"
ROOT="${UMBREL_ANDROID_ROOT:-$HOME/umbrel-android}"
BIN="${PREFIX:-/usr/local}/bin"
TOOLS="$ROOT/tools"
FILES=(lib.sh umbrel-update umbrel-uninstall health.sh allowed_signers)
command -v ssh-keygen >/dev/null || { echo "Falta o ssh-keygen. Rode: pkg install openssh"; exit 1; }
command -v curl >/dev/null || { echo "Falta o curl. Rode: pkg install curl"; exit 1; }
mkdir -p "$TOOLS" "$BIN"
for f in "${FILES[@]}"; do
  if [[ -n "${UA_BOOTSTRAP_SRC_DIR:-}" ]]; then cp "$UA_BOOTSTRAP_SRC_DIR/$f" "$TOOLS/$f"   # test seam
  else curl -fsSL "https://raw.githubusercontent.com/$REPO/$BRANCH/platforms/android-termux/safe-update/$f" -o "$TOOLS/$f"; fi
done
chmod +x "$TOOLS/umbrel-update" "$TOOLS/umbrel-uninstall" "$TOOLS/health.sh"
# Wrapper: prefer the updater shipped inside the current (already signed) release.
cat > "$BIN/umbrel-update" <<WRAP
#!/usr/bin/env bash
cur="$ROOT/current/platforms/android-termux/safe-update/umbrel-update"
[[ -x "\$cur" ]] && exec "\$cur" "\$@"
exec "$TOOLS/umbrel-update" "\$@"
WRAP
chmod +x "$BIN/umbrel-update"
echo "Instalado. Teste com:  umbrel-update status"
