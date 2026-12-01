#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"
export PREFIX="/data/data/com.termux/files/usr"
mkdir -p "$HOME"
export UMBREL_ROOT="$TMP/umbrel"
export MOBY_ROOT="$TMP/moby"
export UMBREL_DATA_DIR="$HOME/umbrel-data"
export UMBREL_ENGINE_DATA_DIR="$HOME/.local/share/termux-engine"
export UMBREL_BACKUP_DIR="$HOME/backups"
export UMBREL_UPDATE_STATE_DIR="$HOME/.local/state/umbrel-mobile"

mkdir -p "$UMBREL_ROOT/platforms/android-termux" \
  "$UMBREL_ROOT/packages/umbreld/node_modules/example" \
  "$UMBREL_ROOT/packages/ui/node_modules/example" \
  "$MOBY_ROOT/dist" "$UMBREL_DATA_DIR" \
  "$UMBREL_ENGINE_DATA_DIR" "$HOME/.config/umbrel-termux"
printf 'console entry\n' > "$UMBREL_ROOT/platforms/android-termux/console.mjs"
printf 'update script\n' > "$UMBREL_ROOT/platforms/android-termux/update-mobile.sh"
printf 'old-umbrel-code\n' > "$UMBREL_ROOT/packages/umbreld/source.txt"
printf 'old-ui-code\n' > "$UMBREL_ROOT/packages/ui/source.txt"
printf 'lockfile\n' > "$UMBREL_ROOT/packages/umbreld/package-lock.json"
printf 'ui-lockfile\n' > "$UMBREL_ROOT/packages/ui/package-lock.json"
printf 'old-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'old-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'old-engine\n' > "$MOBY_ROOT/dist/termux-engine"
printf 'old-umbrel-commit\n' > "$UMBREL_ROOT/platforms/android-termux/installed-umbrel-commit.txt"
printf 'old-moby-commit\n' > "$UMBREL_ROOT/platforms/android-termux/installed-moby-commit.txt"
printf 'old-release\n' > "$UMBREL_ROOT/platforms/android-termux/installed-package-release.txt"
printf '7\n' > "$UMBREL_ROOT/platforms/android-termux/installed-package-counter.txt"
printf '1\n' > "$UMBREL_ROOT/platforms/android-termux/installed-package-attempt.txt"
printf 'persistent-state\n' > "$UMBREL_DATA_DIR/state.txt"
printf 'mobile-config\n' > "$HOME/.config/umbrel-termux/config"
printf 'engine-state\n' > "$UMBREL_ENGINE_DATA_DIR/state.txt"

bash "$ROOT_DIR/platforms/android-termux/backup-mobile.sh"
BACKUP="$(cat "$UMBREL_BACKUP_DIR/LATEST")"
(cd "$BACKUP" && sha256sum -c SHA256SUMS)
DATA_MEMBER="$(tar -tf "$BACKUP/umbrel-data.tar" | grep -E '(^|/)state\\.txt
test -s "$BACKUP/umbrel-repository.tar"
test -s "$BACKUP/moby-repository.tar"
test -s "$BACKUP/termux-engine"
test -s "$BACKUP/umbreld-node-modules.tar"
test -s "$BACKUP/ui-node-modules.tar"
test -s "$BACKUP/termux-config.tar"
test -s "$BACKUP/termux-engine-data.tar"
test ! -e "$BACKUP/umbrel.bundle"
test ! -e "$BACKUP/moby.bundle"

RESTORED="$HOME/umbrel-data-restored-test"
bash "$ROOT_DIR/platforms/android-termux/restore-mobile-backup.sh" "$BACKUP" "$RESTORED"
test "$(cat "$RESTORED/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'

# Simulate a crash after code and engine replacement. Recovery restores code
# and dependencies, but deliberately leaves persistent data untouched.
printf 'new-umbrel-code\n' > "$UMBREL_ROOT/packages/umbreld/source.txt"
printf 'new-ui-code\n' > "$UMBREL_ROOT/packages/ui/source.txt"
printf 'new-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'new-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'new-engine\n' > "$MOBY_ROOT/dist/termux-engine"
printf 'changed-engine-state\n' > "$UMBREL_ENGINE_DATA_DIR/state.txt"
mkdir -p "$UMBREL_UPDATE_STATE_DIR"
cat > "$UMBREL_UPDATE_STATE_DIR/update-journal.env" <<EOF
PHASE=dependencies-changing
BACKUP=$BACKUP
STAGE_DIR=$UMBREL_UPDATE_STATE_DIR/stage-test
OLD_UMBREL_SHA=old-umbrel-commit
OLD_MOBY_SHA=old-moby-commit
OLD_COUNTER=7
OLD_ATTEMPT=1
EOF
mkdir -p "$UMBREL_UPDATE_STATE_DIR/stage-test"
UMBREL_UPDATE_STATE_DIR="$UMBREL_UPDATE_STATE_DIR" bash "$ROOT_DIR/platforms/android-termux/recover-mobile-update.sh"
test ! -e "$UMBREL_UPDATE_STATE_DIR/update-journal.env"
test ! -e "$UMBREL_UPDATE_STATE_DIR/stage-test"
test "$(cat "$UMBREL_ROOT/packages/umbreld/source.txt")" = 'old-umbrel-code'
test "$(cat "$UMBREL_ROOT/packages/ui/source.txt")" = 'old-ui-code'
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_ENGINE_DATA_DIR/state.txt")" = 'changed-engine-state'
test "$(cat "$UMBREL_ROOT/packages/umbreld/node_modules/example/state")" = 'old-backend-deps'
test "$(cat "$UMBREL_ROOT/packages/ui/node_modules/example/state")" = 'old-ui-deps'
test "$(cat "$MOBY_ROOT/dist/termux-engine")" = 'old-engine'

# Full manual rollback also restores persistent data, engine data and config.
printf 'new-persistent-state\n' > "$UMBREL_DATA_DIR/state.txt"
printf 'changed-config\n' > "$HOME/.config/umbrel-termux/config"
printf 'new-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'new-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'new-engine\n' > "$MOBY_ROOT/dist/termux-engine"
printf 'new-engine-state\n' > "$UMBREL_ENGINE_DATA_DIR/state.txt"
bash "$ROOT_DIR/platforms/android-termux/rollback-mobile-backup.sh" "$BACKUP"
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
test "$(cat "$HOME/.config/umbrel-termux/config")" = 'mobile-config'
test "$(cat "$UMBREL_ROOT/packages/umbreld/source.txt")" = 'old-umbrel-code'
test "$(cat "$UMBREL_ROOT/packages/umbreld/node_modules/example/state")" = 'old-backend-deps'
test "$(cat "$UMBREL_ROOT/packages/ui/node_modules/example/state")" = 'old-ui-deps'
test "$(cat "$MOBY_ROOT/dist/termux-engine")" = 'old-engine'
test "$(cat "$UMBREL_ENGINE_DATA_DIR/state.txt")" = 'engine-state'
test "$(cat "$UMBREL_ROOT/platforms/android-termux/installed-package-counter.txt")" = '7'
echo "package backup + checksums + data restore + crash recovery + full rollback: PASS"
 | head -n 1)"
test -n "$DATA_MEMBER" || { echo "[test][ERRO] state.txt não encontrado no arquivo de backup:" >&2; tar -tf "$BACKUP/umbrel-data.tar" >&2; exit 1; }
tar -xOf "$BACKUP/umbrel-data.tar" "$DATA_MEMBER" | grep -qx 'persistent-state'
test -s "$BACKUP/umbrel-repository.tar"
test -s "$BACKUP/moby-repository.tar"
test -s "$BACKUP/termux-engine"
test -s "$BACKUP/umbreld-node-modules.tar"
test -s "$BACKUP/ui-node-modules.tar"
test -s "$BACKUP/termux-config.tar"
test -s "$BACKUP/termux-engine-data.tar"
test ! -e "$BACKUP/umbrel.bundle"
test ! -e "$BACKUP/moby.bundle"

RESTORED="$HOME/umbrel-data-restored-test"
bash "$ROOT_DIR/platforms/android-termux/restore-mobile-backup.sh" "$BACKUP" "$RESTORED"
test "$(cat "$RESTORED/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'

# Simulate a crash after code and engine replacement. Recovery restores code
# and dependencies, but deliberately leaves persistent data untouched.
printf 'new-umbrel-code\n' > "$UMBREL_ROOT/packages/umbreld/source.txt"
printf 'new-ui-code\n' > "$UMBREL_ROOT/packages/ui/source.txt"
printf 'new-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'new-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'new-engine\n' > "$MOBY_ROOT/dist/termux-engine"
printf 'changed-engine-state\n' > "$UMBREL_ENGINE_DATA_DIR/state.txt"
mkdir -p "$UMBREL_UPDATE_STATE_DIR"
cat > "$UMBREL_UPDATE_STATE_DIR/update-journal.env" <<EOF
PHASE=dependencies-changing
BACKUP=$BACKUP
STAGE_DIR=$UMBREL_UPDATE_STATE_DIR/stage-test
OLD_UMBREL_SHA=old-umbrel-commit
OLD_MOBY_SHA=old-moby-commit
OLD_COUNTER=7
OLD_ATTEMPT=1
EOF
mkdir -p "$UMBREL_UPDATE_STATE_DIR/stage-test"
UMBREL_UPDATE_STATE_DIR="$UMBREL_UPDATE_STATE_DIR" bash "$ROOT_DIR/platforms/android-termux/recover-mobile-update.sh"
test ! -e "$UMBREL_UPDATE_STATE_DIR/update-journal.env"
test ! -e "$UMBREL_UPDATE_STATE_DIR/stage-test"
test "$(cat "$UMBREL_ROOT/packages/umbreld/source.txt")" = 'old-umbrel-code'
test "$(cat "$UMBREL_ROOT/packages/ui/source.txt")" = 'old-ui-code'
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
test "$(cat "$UMBREL_ENGINE_DATA_DIR/state.txt")" = 'changed-engine-state'
test "$(cat "$UMBREL_ROOT/packages/umbreld/node_modules/example/state")" = 'old-backend-deps'
test "$(cat "$UMBREL_ROOT/packages/ui/node_modules/example/state")" = 'old-ui-deps'
test "$(cat "$MOBY_ROOT/dist/termux-engine")" = 'old-engine'

# Full manual rollback also restores persistent data, engine data and config.
printf 'new-persistent-state\n' > "$UMBREL_DATA_DIR/state.txt"
printf 'changed-config\n' > "$HOME/.config/umbrel-termux/config"
printf 'new-backend-deps\n' > "$UMBREL_ROOT/packages/umbreld/node_modules/example/state"
printf 'new-ui-deps\n' > "$UMBREL_ROOT/packages/ui/node_modules/example/state"
printf 'new-engine\n' > "$MOBY_ROOT/dist/termux-engine"
printf 'new-engine-state\n' > "$UMBREL_ENGINE_DATA_DIR/state.txt"
bash "$ROOT_DIR/platforms/android-termux/rollback-mobile-backup.sh" "$BACKUP"
test "$(cat "$UMBREL_DATA_DIR/state.txt")" = 'persistent-state'
test "$(cat "$HOME/.config/umbrel-termux/config")" = 'mobile-config'
test "$(cat "$UMBREL_ROOT/packages/umbreld/source.txt")" = 'old-umbrel-code'
test "$(cat "$UMBREL_ROOT/packages/umbreld/node_modules/example/state")" = 'old-backend-deps'
test "$(cat "$UMBREL_ROOT/packages/ui/node_modules/example/state")" = 'old-ui-deps'
test "$(cat "$MOBY_ROOT/dist/termux-engine")" = 'old-engine'
test "$(cat "$UMBREL_ENGINE_DATA_DIR/state.txt")" = 'engine-state'
test "$(cat "$UMBREL_ROOT/platforms/android-termux/installed-package-counter.txt")" = '7'
echo "package backup + checksums + data restore + crash recovery + full rollback: PASS"
