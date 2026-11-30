#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
OWNER="brawlstarsarthurgg415-byte"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
DATA_DIR="${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
ENGINE_DATA_DIR="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
ARCHIVE_ROOT="${UMBREL_RESET_ARCHIVE_DIR:-$HOME/.local/share/umbrel-termux/reset-archives}"
STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
BRANCH="$(git -C "$ROOT" branch --show-current)"
MOBY_BRANCH="$(git -C "$MOBY_ROOT" branch --show-current)"
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$BRANCH" != *".."* ]] || { echo "[reset][ERRO] Branch Umbrel inválida." >&2; exit 1; }
[[ "$MOBY_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$MOBY_BRANCH" != *".."* ]] || { echo "[reset][ERRO] Branch Moby inválida." >&2; exit 1; }
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="$ARCHIVE_ROOT/$STAMP"
die(){ echo "[reset][ERRO] $*" >&2; exit 1; }
say(){ echo "[reset] $*"; }
[[ "${PREFIX:-}" == *com.termux* ]] || die "Execute no Termux nativo."
for p in "$ROOT" "$MOBY_ROOT" "$DATA_DIR"; do
  [[ "$p" != "$HOME" && "$p" != "/" && "$p" != "$PREFIX" ]] || die "Caminho perigoso recusado: $p"
done
mkdir -p "$ARCHIVE"
say "Criando backup completo antes do reset..."
bash "$ROOT/platforms/android-termux/backup-mobile.sh"
BACKUP_ROOT="${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
BACKUP="$(cat "$BACKUP_ROOT/LATEST")"
(cd "$BACKUP" && sha256sum -c SHA256SUMS >/dev/null) || die "Backup não validado; reset cancelado."
printf '%s\n' "$BACKUP" > "$ARCHIVE/BACKUP_PATH"
archive_path(){ local src="$1" name="$2"; if [[ -e "$src" ]]; then mv "$src" "$ARCHIVE/$name"; say "Preservado: $ARCHIVE/$name"; fi; }
archive_path "$ROOT" umbrel-repository
archive_path "$MOBY_ROOT" moby-repository
archive_path "$DATA_DIR" umbrel-data
archive_path "$ENGINE_DATA_DIR" termux-engine-data
archive_path "$HOME/.config/umbrel-termux" termux-config
archive_path "$STATE" updater-state
mkdir -p "$(dirname "$ROOT")" "$(dirname "$MOBY_ROOT")" "$(dirname "$DATA_DIR")" "$DATA_DIR"
say "Clonando uma instalação limpa: Umbrel=$BRANCH; Moby=$MOBY_BRANCH..."
git clone --branch "$BRANCH" --single-branch "https://github.com/$OWNER/umbrel-on-android.git" "$ROOT"
git clone --branch "$MOBY_BRANCH" --single-branch "https://github.com/$OWNER/moby-for-umbrel-on-android.git" "$MOBY_ROOT"
say "Repositórios reinstalados. Executando instalador do Umbrel Mobile..."
UMBREL_RESET_NO_CONSOLE=1 bash "$ROOT/platforms/android-termux/install-and-start.sh"
