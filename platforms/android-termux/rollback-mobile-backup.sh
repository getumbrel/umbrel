#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
DATA_DIR="${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
ENGINE_DATA_DIR="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
BACKUP_ROOT="${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
TARGET="${1:-$(cat "$BACKUP_ROOT/LATEST" 2>/dev/null || true)}"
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
EXPECTED_ENGINE_DATA="$(sed -n 's/^engine_data_dir=//p' "$TARGET/manifest.txt" | head -n1)"
[[ "$EXPECTED_ROOT" == "$ROOT" && "$EXPECTED_MOBY" == "$MOBY_ROOT" && "$EXPECTED_DATA" == "$DATA_DIR" && "$EXPECTED_ENGINE_DATA" == "$ENGINE_DATA_DIR" ]] || die "Backup pertence a outra instalação."
for archive in umbrel-repository.tar moby-repository.tar umbrel-data.tar; do [[ -s "$TARGET/$archive" ]] || die "Arquivo obrigatório ausente: $archive"; done
safe_archive(){
  local archive="$1" expected="$2"
  tar -tf "$archive" | awk -v root="$expected" '
    $0 == root || index($0, root "/") == 1 {
      if ($0 ~ /(^|\/)\.\.(\/|$)/ || $0 ~ /^\//) exit 1
      next
    }
    { exit 1 }
  ' || die "Caminhos inesperados no arquivo $archive"
}
safe_archive "$TARGET/umbrel-repository.tar" "$(basename "$ROOT")"
safe_archive "$TARGET/moby-repository.tar" "$(basename "$MOBY_ROOT")"
safe_archive "$TARGET/umbrel-data.tar" "$(basename "$DATA_DIR")"
ENGINE_DATA_PRESENT="$(sed -n 's/^engine_data_present=//p' "$TARGET/manifest.txt" | head -n1)"
if [[ "$ENGINE_DATA_PRESENT" == "true" ]]; then
  [[ -s "$TARGET/termux-engine-data.tar" ]] || die "Dados do motor ausentes no backup."
  safe_archive "$TARGET/termux-engine-data.tar" "$(basename "$ENGINE_DATA_DIR")"
elif [[ "$ENGINE_DATA_PRESENT" != "false" ]]; then die "Estado dos dados do motor inválido."; fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_ROOT="$(mktemp -d "$(dirname "$ROOT")/.umbrel-code-restore.XXXXXX")"
TMP_MOBY="$(mktemp -d "$(dirname "$MOBY_ROOT")/.moby-code-restore.XXXXXX")"
TMP_DATA="$(mktemp -d "$(dirname "$DATA_DIR")/.umbrel-data-restore.XXXXXX")"
TMP_ENGINE="$(mktemp -d "$(dirname "$ENGINE_DATA_DIR")/.engine-data-restore.XXXXXX")"
cleanup(){ rm -rf "$TMP_ROOT" "$TMP_MOBY" "$TMP_DATA" "$TMP_ENGINE"; }
trap cleanup EXIT
tar -xpf "$TARGET/umbrel-repository.tar" -C "$TMP_ROOT"
tar -xpf "$TARGET/moby-repository.tar" -C "$TMP_MOBY"
tar -xpf "$TARGET/umbrel-data.tar" -C "$TMP_DATA"
if [[ "$ENGINE_DATA_PRESENT" == "true" ]]; then tar -xpf "$TARGET/termux-engine-data.tar" -C "$TMP_ENGINE"; fi
[[ -f "$TMP_ROOT/$(basename "$ROOT")/platforms/android-termux/console.mjs" ]] || die "Pacote Umbrel no backup inválido."
[[ -d "$TMP_MOBY/$(basename "$MOBY_ROOT")" ]] || die "Diretório do motor no backup inválido."
[[ -d "$TMP_DATA/$(basename "$DATA_DIR")" ]] || die "Dados do Umbrel no backup inválidos."
[[ ! -e "${ROOT}.before-rollback-$STAMP" && ! -e "${MOBY_ROOT}.before-rollback-$STAMP" && ! -e "${DATA_DIR}.before-rollback-$STAMP" && ! -e "${ENGINE_DATA_DIR}.before-rollback-$STAMP" ]] || die "Colisão no nome do arquivo de segurança."
if [[ -e "$ROOT" ]]; then mv "$ROOT" "${ROOT}.before-rollback-$STAMP"; fi
mv "$TMP_ROOT/$(basename "$ROOT")" "$ROOT"
if [[ -e "$MOBY_ROOT" ]]; then mv "$MOBY_ROOT" "${MOBY_ROOT}.before-rollback-$STAMP"; fi
mv "$TMP_MOBY/$(basename "$MOBY_ROOT")" "$MOBY_ROOT"
if [[ -e "$DATA_DIR" ]]; then mv "$DATA_DIR" "${DATA_DIR}.before-rollback-$STAMP"; fi
mv "$TMP_DATA/$(basename "$DATA_DIR")" "$DATA_DIR"
if [[ "$ENGINE_DATA_PRESENT" == "true" ]]; then
  if [[ -e "$ENGINE_DATA_DIR" ]]; then mv "$ENGINE_DATA_DIR" "${ENGINE_DATA_DIR}.before-rollback-$STAMP"; fi
  mv "$TMP_ENGINE/$(basename "$ENGINE_DATA_DIR")" "$ENGINE_DATA_DIR"
elif [[ -e "$ENGINE_DATA_DIR" ]]; then
  mv "$ENGINE_DATA_DIR" "${ENGINE_DATA_DIR}.before-rollback-$STAMP"
fi
ENGINE_STATE="$(sed -n 's/^engine_present=//p' "$TARGET/manifest.txt" | head -n1)"
mkdir -p "$MOBY_ROOT/dist"
if [[ "$ENGINE_STATE" == "true" ]]; then cp -p "$TARGET/termux-engine" "$MOBY_ROOT/dist/termux-engine"
elif [[ "$ENGINE_STATE" == "false" ]]; then rm -f "$MOBY_ROOT/dist/termux-engine"
else die "Manifesto não informa o estado do motor."; fi
if [[ -f "$TARGET/deps-state.env" ]]; then
  UMBREL_DEPS="$(sed -n 's/^umbreld_node_modules=//p' "$TARGET/deps-state.env" | head -n1)"
  UI_DEPS="$(sed -n 's/^ui_node_modules=//p' "$TARGET/deps-state.env" | head -n1)"
  if [[ "$UMBREL_DEPS" == "present" ]]; then tar -xpf "$TARGET/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld"
  elif [[ "$UMBREL_DEPS" != "absent" ]]; then die "Estado das dependências Umbrel inválido."; fi
  if [[ "$UI_DEPS" == "present" ]]; then tar -xpf "$TARGET/ui-node-modules.tar" -C "$ROOT/packages/ui"
  elif [[ "$UI_DEPS" != "absent" ]]; then die "Estado das dependências UI inválido."; fi
fi
if [[ -f "$TARGET/termux-config.tar" ]]; then
  mkdir -p "$HOME/.config"
  if [[ -e "$HOME/.config/umbrel-termux" ]]; then mv "$HOME/.config/umbrel-termux" "$HOME/.config/umbrel-termux.before-rollback-$STAMP"; fi
  tar -xpf "$TARGET/termux-config.tar" -C "$HOME/.config"
fi
say "Rollback completo concluído para $TARGET."
say "Instalações e dados anteriores foram preservados com o sufixo .before-rollback-$STAMP."
say "O backup de segurança do estado anterior ao rollback também foi mantido."
