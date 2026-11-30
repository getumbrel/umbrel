#!/usr/bin/env bash
set -Eeuo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"
mkdir -p "$HOME" "$TMP/umbrel" "$TMP/moby" "$HOME/umbrel-data" "$HOME/.config/umbrel-termux"
git_init(){
  local dir="$1"
  git -C "$dir" init -q
  git -C "$dir" config user.email test@example.invalid
  git -C "$dir" config user.name Test
  printf 'initial\n' > "$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -qm initial
}
git_init "$TMP/umbrel"
git_init "$TMP/moby"
printf 'persistent-state\n' > "$HOME/umbrel-data/state.txt"
printf 'mobile-config\n' > "$HOME/.config/umbrel-termux/config"
export UMBREL_ROOT="$TMP/umbrel"
export MOBY_ROOT="$TMP/moby"
export UMBREL_DATA_DIR="$HOME/umbrel-data"
export UMBREL_BACKUP_DIR="$HOME/backups"
bash "$ROOT_DIR/platforms/android-termux/backup-mobile.sh"
BACKUP="$(cat "$UMBREL_BACKUP_DIR/LATEST")"
(cd "$BACKUP" && sha256sum -c SHA256SUMS)
tar -xOf "$BACKUP/umbrel-data.tar" "umbrel-data/state.txt" | grep -qx 'persistent-state'
test -s "$BACKUP/umbrel.bundle"
test -s "$BACKUP/moby.bundle"
RESTORED="$HOME/umbrel-data-restored-test"
bash "$ROOT_DIR/platforms/android-termux/restore-mobile-backup.sh" "$BACKUP" "$RESTORED"
test "$(cat "$RESTORED/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'

# Simulate a process killed after moving both checkouts forward.
OLD_UMBREL="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
OLD_MOBY="$(git -C "$MOBY_ROOT" rev-parse HEAD)"
for dir in "$UMBREL_ROOT" "$MOBY_ROOT"; do
  printf 'changed\n' >> "$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -qm changed
done
STATE="$HOME/.local/state/umbrel-mobile"
mkdir -p "$STATE"
printf 'PHASE=building\nOLD_UMBREL=%s\nOLD_MOBY=%s\nBACKUP=%s\n' "$OLD_UMBREL" "$OLD_MOBY" "$BACKUP" > "$STATE/update-journal.env"
UMBREL_UPDATE_STATE_DIR="$STATE" bash "$ROOT_DIR/platforms/android-termux/recover-mobile-update.sh"
test "$(git -C "$UMBREL_ROOT" rev-parse HEAD)" = "$OLD_UMBREL"
test "$(git -C "$MOBY_ROOT" rev-parse HEAD)" = "$OLD_MOBY"
test ! -e "$STATE/update-journal.env"
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
echo "backup + checksum + interrupted-update recovery: PASS"
