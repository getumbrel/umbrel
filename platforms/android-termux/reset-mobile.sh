#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
DATA_DIR="${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
ENGINE_DATA_DIR="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
ARCHIVE_ROOT="${UMBREL_RESET_ARCHIVE_DIR:-$HOME/.local/share/umbrel-termux/resets}"
BACKUP_ROOT="${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="$ARCHIVE_ROOT/$STAMP"
UMBREL_BRANCH="$(cat "$ROOT/platforms/android-termux/installed-umbrel-branch.txt" 2>/dev/null || echo android-termux)"
MOBY_BRANCH="$(cat "$ROOT/platforms/android-termux/installed-moby-branch.txt" 2>/dev/null || echo android-termux)"

say(){ printf '[reset] %s\n' "$*"; }
die(){ printf '[reset][ERRO] %s\n' "$*" >&2; exit 1; }
[[ "${PREFIX:-}" == *com.termux* ]] || die "Execute no Termux nativo."
[[ -d "$ROOT" && -d "$MOBY_ROOT" ]] || die "Instalação não encontrada."
for port in 3000 3001; do
  if curl -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:$port/trpc/system.online" >/dev/null 2>&1; then
    die "Umbrel ainda está ativo na porta $port. Use o comando reset no console."
  fi
done
if curl -fsS "http://127.0.0.1:2375/_ping" >/dev/null 2>&1; then
  die "Termux Engine ainda está ativo. Use o comando reset no console."
fi
[[ -f "$ROOT/platforms/android-termux/install-and-start.sh" ]] || die "Instalador assinado ausente."

say "Criando backup verificável antes do reset..."
bash "$ROOT/platforms/android-termux/backup-mobile.sh" || die "Backup não concluído; reset cancelado."
BACKUP_PATH="$(cat "$BACKUP_ROOT/LATEST")"
(cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || die "Backup não passou na verificação."

mkdir -p "$ARCHIVE_ROOT"
mkdir "$ARCHIVE" || die "Diretório de arquivo já existe."
cp "$ROOT/platforms/android-termux/install-and-start.sh" "$ARCHIVE/install-and-start.sh"
printf '%s\n' "$ROOT" > "$ARCHIVE/umbrel-root-path.txt"
printf '%s\n' "$MOBY_ROOT" > "$ARCHIVE/moby-root-path.txt"
printf '%s\n' "$DATA_DIR" > "$ARCHIVE/data-dir-path.txt"
printf '%s\n' "$ENGINE_DATA_DIR" > "$ARCHIVE/engine-data-dir-path.txt"
printf '%s\n' "$BACKUP_PATH" > "$ARCHIVE/backup-path.txt"

say "Arquivando a instalação atual e preservando os dados antigos..."
restore_old_install(){
  local rc=$?
  if (( rc != 0 )); then
    say "A reinstalação falhou; restaurando a instalação anterior..."
    if [[ -d "$ARCHIVE/umbrel-root" ]]; then rm -rf "$ROOT"; mv "$ARCHIVE/umbrel-root" "$ROOT"; fi
    if [[ -d "$ARCHIVE/moby-root" ]]; then rm -rf "$MOBY_ROOT"; mv "$ARCHIVE/moby-root" "$MOBY_ROOT"; fi
    if [[ -d "$ARCHIVE/umbrel-data" ]]; then rm -rf "$DATA_DIR"; mv "$ARCHIVE/umbrel-data" "$DATA_DIR"; fi
    if [[ -d "$ARCHIVE/engine-data" ]]; then rm -rf "$ENGINE_DATA_DIR"; mv "$ARCHIVE/engine-data" "$ENGINE_DATA_DIR"; fi
    if [[ -d "$ARCHIVE/termux-config" ]]; then rm -rf "$HOME/.config/umbrel-termux"; mkdir -p "$HOME/.config"; mv "$ARCHIVE/termux-config" "$HOME/.config/umbrel-termux"; fi
  fi
  exit "$rc"
}
trap restore_old_install EXIT INT TERM
trap restore_old_install EXIT INT TERM
mv "$ROOT" "$ARCHIVE/umbrel-root"
mv "$MOBY_ROOT" "$ARCHIVE/moby-root"
[[ ! -d "$DATA_DIR" ]] || mv "$DATA_DIR" "$ARCHIVE/umbrel-data"
[[ ! -d "$ENGINE_DATA_DIR" ]] || mv "$ENGINE_DATA_DIR" "$ARCHIVE/engine-data"
[[ ! -d "$HOME/.config/umbrel-termux" ]] || mv "$HOME/.config/umbrel-termux" "$ARCHIVE/termux-config"
mkdir -p "$DATA_DIR" "$ENGINE_DATA_DIR"

export UMBREL_ROOT="$ROOT"
export MOBY_ROOT="$MOBY_ROOT"
export UMBREL_DATA_DIR="$DATA_DIR"
export UMBREL_ENGINE_DATA_DIR="$ENGINE_DATA_DIR"
export UMBREL_BRANCH MOBY_BRANCH
say "Baixando e verificando o pacote Ed25519 mais recente..."
UMBREL_RESET_NO_CONSOLE=1 bash "$ARCHIVE/install-and-start.sh" || die "O instalador não conseguiu aplicar um pacote assinado."

trap - EXIT INT TERM
say "Reset concluído. A instalação anterior e seus dados foram preservados em $ARCHIVE"
say "Backup verificável: $BACKUP_PATH"
say "Execute 'umbrel' para iniciar a nova instalação."
