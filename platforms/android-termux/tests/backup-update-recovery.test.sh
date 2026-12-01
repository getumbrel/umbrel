#!/usr/bin/env bash
set -Eeuo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"
export UMBREL_BACKUP_TEST_MODE=1
mkdir -p "$HOME" "$TMP/umbrel" "$TMP/moby" "$HOME/umbrel-data" "$HOME/.config/umbrel-termux" "$HOME/.local/share/termux-engine" "$TMP/umbrel/platforms/android-termux"
mkdir -p "$TMP/umbrel/packages/umbreld/node_modules/example" "$TMP/umbrel/packages/ui/node_modules/example" "$TMP/moby/dist"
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
cp "$ROOT_DIR/platforms/android-termux/backup-mobile.sh" "$TMP/umbrel/platforms/android-termux/backup-mobile.sh"
printf 'old-backend-deps\n' > "$TMP/umbrel/packages/umbreld/node_modules/example/state"
printf 'old-ui-deps\n' > "$TMP/umbrel/packages/ui/node_modules/example/state"
printf 'old-engine\n' > "$TMP/moby/dist/termux-engine"
printf 'persistent-state\n' > "$HOME/umbrel-data/state.txt"
printf 'mobile-config\n' > "$HOME/.config/umbrel-termux/config"
printf 'engine-state\n' > "$HOME/.local/share/termux-engine/state.txt"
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
test -s "$BACKUP/umbrel-repository.tar"
test -s "$BACKUP/moby-repository.tar"
test -s "$BACKUP/termux-engine"
test -s "$BACKUP/umbreld-node-modules.tar"
test -s "$BACKUP/ui-node-modules.tar"
test -s "$BACKUP/termux-config.tar"
test -s "$BACKUP/termux-engine-data.tar"
RESTORED="$HOME/umbrel-data-restored-test"
bash "$ROOT_DIR/platforms/android-termux/restore-mobile-backup.sh" "$BACKUP" "$RESTORED"
test "$(cat "$RESTORED/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'

# Simulate the updater's dependency snapshot before npm ci.
tar -cpf "$BACKUP/umbreld-node-modules.tar" -C "$TMP/umbrel/packages/umbreld" node_modules
tar -cpf "$BACKUP/ui-node-modules.tar" -C "$TMP/umbrel/packages/ui" node_modules
printf 'umbreld_node_modules=present\nui_node_modules=present\n' > "$BACKUP/deps-state.env"
(cd "$BACKUP" && sha256sum *.bundle *.commit *.tar manifest.txt termux-engine deps-state.env > SHA256SUMS)

OLD_UMBREL="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
OLD_MOBY="$(git -C "$MOBY_ROOT" rev-parse HEAD)"
printf 'new-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'new-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'new-engine\n' > "$MOBY_ROOT/dist/termux-engine"
printf 'changed-engine-state\n' > "$HOME/.local/share/termux-engine/state.txt"
for dir in "$UMBREL_ROOT" "$MOBY_ROOT"; do
  printf 'changed\n' >> "$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -qm changed
done
STATE="$HOME/.local/state/umbrel-mobile"
mkdir -p "$STATE"
printf 'PHASE=dependencies-changing\nOLD_UMBREL=%s\nOLD_MOBY=%s\nBACKUP=%s\n' "$OLD_UMBREL" "$OLD_MOBY" "$BACKUP" > "$STATE/update-journal.env"
UMBREL_UPDATE_STATE_DIR="$STATE" bash "$ROOT_DIR/platforms/android-termux/recover-mobile-update.sh"
test "$(git -C "$UMBREL_ROOT" rev-parse HEAD)" = "$OLD_UMBREL"
test "$(git -C "$MOBY_ROOT" rev-parse HEAD)" = "$OLD_MOBY"
test ! -e "$STATE/update-journal.env"
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_ROOT/packages/umbreld/node_modules/example/state")" = 'old-backend-deps'
test "$(cat "$UMBREL_ROOT/packages/ui/node_modules/example/state")" = 'old-ui-deps'
test "$(cat "$MOBY_ROOT/dist/termux-engine")" = 'old-engine'

# Verify rollback restores the complete snapshot.
printf 'new-persistent-state\n' > "$UMBREL_DATA_DIR/state.txt"
printf 'changed-config\n' > "$HOME/.config/umbrel-termux/config"
printf 'new-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'new-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'new-engine\n' > "$MOBY_ROOT/dist/termux-engine"
for dir in "$UMBREL_ROOT" "$MOBY_ROOT"; do
  printf 'rollback-test\n' >> "$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -qm rollback-test
done
bash "$ROOT_DIR/platforms/android-termux/rollback-mobile-backup.sh" "$BACKUP"
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
test "$(cat "$HOME/.config/umbrel-termux/config")" = 'mobile-config'
test "$(cat "$UMBREL_ROOT/packages/umbreld/node_modules/example/state")" = 'old-backend-deps'
test "$(cat "$UMBREL_ROOT/packages/ui/node_modules/example/state")" = 'old-ui-deps'
test "$(cat "$MOBY_ROOT/dist/termux-engine")" = 'old-engine'
test "$(cat "$HOME/.local/share/termux-engine/state.txt")" = 'engine-state'
echo "backup + checksum + non-destructive restore + crash recovery + full rollback: PASS"
