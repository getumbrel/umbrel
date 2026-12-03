#!/data/data/com.termux/files/usr/bin/bash
# Restores Umbrel data into a NEW directory; never overwrites the live data.
set -Eeuo pipefail
BACKUP_ROOT="${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
BACKUP="${1:-$(cat "$BACKUP_ROOT/LATEST" 2>/dev/null || true)}"
[[ -n "$BACKUP" && -d "$BACKUP" ]] || { echo "[restore][ERRO] Informe um diretório de backup válido." >&2; exit 1; }
[[ -f "$BACKUP/SHA256SUMS" && -f "$BACKUP/manifest.txt" && -f "$BACKUP/umbrel-data.tar" ]] || { echo "[restore][ERRO] Backup incompleto." >&2; exit 1; }
(cd "$BACKUP" && sha256sum -c SHA256SUMS)
DATA_DIR="$(sed -n 's/^data_dir=//p' "$BACKUP/manifest.txt" | head -n1)"
[[ -n "$DATA_DIR" ]] || { echo "[restore][ERRO] manifest sem data_dir." >&2; exit 1; }
BASE="$(basename "$DATA_DIR")"
# Reject absolute paths and parent traversal before extraction.
tar -tf "$BACKUP/umbrel-data.tar" | awk -v root="$BASE" '
  $0 == root || index($0, root "/") == 1 {
    if ($0 ~ /(^|\/)\.\.(\/|$)/ || $0 ~ /^\//) exit 1
    next
  }
  { exit 1 }
' || { echo "[restore][ERRO] Arquivo contém caminhos inesperados." >&2; exit 1; }
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="${2:-${DATA_DIR}.restored-$STAMP}"
[[ ! -e "$DEST" ]] || { echo "[restore][ERRO] Destino já existe: $DEST" >&2; exit 1; }
PARENT="$(dirname "$DEST")"
mkdir -p "$PARENT"
TMP="$(mktemp -d "$PARENT/.umbrel-restore.XXXXXX")"
cleanup(){ rm -rf "$TMP"; }
trap cleanup EXIT
tar -xpf "$BACKUP/umbrel-data.tar" -C "$TMP"
[[ -d "$TMP/$BASE" ]] || { echo "[restore][ERRO] Diretório de dados não encontrado no arquivo." >&2; exit 1; }
mv "$TMP/$BASE" "$DEST"
if [[ -f "$BACKUP/termux-config.tar" ]]; then
  CONFIG_DEST="$HOME/.config/umbrel-termux-restored-$STAMP"
  mkdir -p "$TMP/config" "$HOME/.config"
  tar -xpf "$BACKUP/termux-config.tar" -C "$TMP/config"
  [[ -d "$TMP/config/umbrel-termux" ]] || { echo "[restore][ERRO] Configuração não encontrada no arquivo." >&2; exit 1; }
  mv "$TMP/config/umbrel-termux" "$CONFIG_DEST"
fi
printf '[restore] Dados restaurados em uma pasta separada: %s\n' "$DEST"
printf '[restore] A pasta original permaneceu intacta. Revise a cópia antes de qualquer substituição manual.\n'
