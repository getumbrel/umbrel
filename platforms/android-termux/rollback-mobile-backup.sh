#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ROOT="\${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="\${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
DATA_DIR="\${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
BACKUP_ROOT="\${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
TARGET="\${1:-$(cat "$BACKUP_ROOT/LATEST" 2>/dev/null || true)}"
die(){ echo "[rollback][ERRO] $*" >&2; exit 1; }
say(){ echo "[rollback] $*"; }
[[ -n "$TARGET" && -d "$TARGET" ]] || die "Backup não encontrado. Use: rollback [pasta-do-backup]"
[[ -f "$TARGET/SHA256SUMS" && -f "$TARGET/manifest.txt" ]] || die "Backup incompleto."
(cd "$TARGET" && sha256sum -c SHA256SUMS) || die "Checksum inválido; nada foi restaurado."
TARGET="$(cd "$TARGET" && pwd)"
say "Criando backup de segurança do estado atual..."
bash "$ROOT/platforms/android-termux/backup-mobile.sh"
(cd "$TARGET" && sha256sum -c SHA256SUMS) || die "Backup escolhido mudou ou está corrompido."
EXPECTED_ROOT="$(sed -n 's/^umbrel_root=//p' "$TARGET/manifest.txt" | head -n1)"
EXPECTED_MOBY="$(sed -n 's/^moby_root=//p' "$TARGET/manifest.txt" | head -n1)"
EXPECTED_DATA="$(sed -n 's/^data_dir=//p' "$TARGET/manifest.txt" | head -n1)"
[[ "$EXPECTED_ROOT" == "$ROOT" && "$EXPECTED_MOBY" == "$MOBY_ROOT" && "$EXPECTED_DATA" == "$DATA_DIR" ]] || die "Backup pertence a outra instalação."
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || die "Repositórios não encontrados."
OLD_UMBREL="$(cat "$TARGET/umbrel.commit")"
OLD_MOBY="$(cat "$TARGET/moby.commit")"
[[ "$OLD_UMBREL" =~ ^[a-f0-9]{40}$ && "$OLD_MOBY" =~ ^[a-f0-9]{40}$ ]] || die "SHA inválido."
git -C "$ROOT" fetch "$TARGET/umbrel.bundle" "$OLD_UMBREL"
git -C "$MOBY_ROOT" fetch "$TARGET/moby.bundle" "$OLD_MOBY"
git -C "$ROOT" cat-file -e "$OLD_UMBREL^{commit}" || die "Commit Umbrel ausente."
git -C "$MOBY_ROOT" cat-file -e "$OLD_MOBY^{commit}" || die "Commit Moby ausente."
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PARENT="$(dirname "$DATA_DIR")"
TMP="$(mktemp -d "$PARENT/.umbrel-rollback.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
tar -xpf "$TARGET/umbrel-data.tar" -C "$TMP"
BASE="$(basename "$DATA_DIR")"
[[ -d "$TMP/$BASE" ]] || die "Dados do backup não encontrados."
if [[ -e "$DATA_DIR" ]]; then mv "$DATA_DIR" "\${DATA_DIR}.before-rollback-$STAMP"; fi
mv "$TMP/$BASE" "$DATA_DIR"
git -C "$ROOT" reset --hard "$OLD_UMBREL"
git -C "$MOBY_ROOT" reset --hard "$OLD_MOBY"
ENGINE_STATE="$(sed -n 's/^engine_present=//p' "$TARGET/manifest.txt" | head -n1)"
mkdir -p "$MOBY_ROOT/dist"
if [[ "$ENGINE_STATE" == "true" ]]; then cp -p "$TARGET/termux-engine" "$MOBY_ROOT/dist/termux-engine"
elif [[ "$ENGINE_STATE" == "false" ]]; then rm -f "$MOBY_ROOT/dist/termux-engine"
else die "Manifesto não informa o estado do motor."; fi
if [[ -f "$TARGET/deps-state.env" ]]; then
  UMBREL_DEPS="$(sed -n 's/^umbreld_node_modules=//p' "$TARGET/deps-state.env" | head -n1)"
  UI_DEPS="$(sed -n 's/^ui_node_modules=//p' "$TARGET/deps-state.env" | head -n1)"
  rm -rf "$ROOT/packages/umbreld/node_modules" "$ROOT/packages/ui/node_modules"
  if [[ "$UMBREL_DEPS" == "present" ]]; then tar -xpf "$TARGET/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld"; fi
  if [[ "$UI_DEPS" == "present" ]]; then tar -xpf "$TARGET/ui-node-modules.tar" -C "$ROOT/packages/ui"; fi
fi
if [[ -f "$TARGET/termux-config.tar" ]]; then
  CONFIG_DIR="$HOME/.config/umbrel-termux"
  if [[ -e "$CONFIG_DIR" ]]; then mv "$CONFIG_DIR" "${CONFIG_DIR}.before-rollback-$STAMP"; fi
  mkdir -p "$HOME/.config"
  tar -xpf "$TARGET/termux-config.tar" -C "$HOME/.config"
fi
say "Rollback concluído para $TARGET."
say "Dados anteriores ao rollback preservados em \${DATA_DIR}.before-rollback-$STAMP (se existiam)."
say "Backup de segurança do estado anterior ao rollback também foi mantido."
