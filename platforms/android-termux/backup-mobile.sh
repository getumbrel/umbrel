#!/data/data/com.termux/files/usr/bin/bash
# Creates a recoverable snapshot before a mobile update. Never modifies source data.
set -Eeuo pipefail
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
DATA_DIR="${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
ENGINE_DATA_DIR="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
BACKUP_ROOT="${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_ROOT/$STAMP"
SUFFIX=0
while [[ -e "$DEST" ]]; do
  SUFFIX=$((SUFFIX + 1))
  DEST="$BACKUP_ROOT/${STAMP}-${SUFFIX}"
done
say(){ printf '[backup] %s\n' "$*"; }
die(){ printf '[backup][ERRO] %s\n' "$*" >&2; exit 1; }
command -v git >/dev/null || die "git não encontrado"
command -v tar >/dev/null || die "tar não encontrado"
command -v sha256sum >/dev/null || die "sha256sum não encontrado"
command -v curl >/dev/null || die "curl não encontrado"
for port in 3000 3001; do
  if curl -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:$port/trpc/system.online" >/dev/null 2>&1; then
    die "Umbrel ainda está ativo na porta $port. Use o comando backup no console para pausar os serviços."
  fi
done
if curl -fsS "http://127.0.0.1:2375/_ping" >/dev/null 2>&1; then
  die "Termux Engine ainda está ativo. Use o comando backup no console para pausar o motor com segurança."
fi
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || die "Repositórios do Umbrel/Moby não encontrados"
[[ -d "$DATA_DIR" ]] || die "Diretório de dados não encontrado: $DATA_DIR. Defina UMBREL_DATA_DIR corretamente; nenhum dado foi alterado."
mkdir -p "$BACKUP_ROOT"
mkdir "$DEST" 2>/dev/null || die "Já existe backup com este horário: $DEST"
# Reserve enough free space for an uncompressed data archive plus repository bundles.
DATA_BYTES="$(du -sk "$DATA_DIR" | awk '{print $1 * 1024}')"
ENGINE_DATA_BYTES=0
[[ -d "$ENGINE_DATA_DIR" ]] && ENGINE_DATA_BYTES="$(du -sk "$ENGINE_DATA_DIR" | awk '{print $1 * 1024}')"
AVAILABLE_BYTES="$(df -Pk "$BACKUP_ROOT" | awk 'NR==2 {print $4 * 1024}')"
DEPENDENCY_BYTES=0
for dep in "$ROOT/packages/umbreld/node_modules" "$ROOT/packages/ui/node_modules"; do
  [[ -d "$dep" ]] && DEPENDENCY_BYTES=$((DEPENDENCY_BYTES + $(du -sk "$dep" | awk '{print $1 * 1024}')))
done
REPOSITORY_BYTES=0
REPOSITORY_BYTES=$(( $(du -sk --exclude=node_modules "$ROOT" | awk '{print $1 * 1024}') + $(du -sk --exclude=node_modules --exclude=dist "$MOBY_ROOT" | awk '{print $1 * 1024}') ))
REQUIRED_BYTES=$((DATA_BYTES + ENGINE_DATA_BYTES + DEPENDENCY_BYTES + REPOSITORY_BYTES + 268435456))
(( AVAILABLE_BYTES > REQUIRED_BYTES )) || die "Espaço insuficiente. Dados estimados: $((DATA_BYTES/1024/1024)) MiB; livre: $((AVAILABLE_BYTES/1024/1024)) MiB."
cleanup(){ local rc=$?; if (( rc != 0 )); then say "Backup incompleto preservado para diagnóstico em $DEST (não use para restauração)."; fi; exit "$rc"; }
trap cleanup EXIT
say "Salvando referências Git e cópias exatas dos diretórios de código..."
git -C "$ROOT" bundle create "$DEST/umbrel.bundle" --all
git -C "$MOBY_ROOT" bundle create "$DEST/moby.bundle" --all
tar -cpf "$DEST/umbrel-repository.tar" --exclude=node_modules -C "$(dirname "$ROOT")" "$(basename "$ROOT")"
tar -cpf "$DEST/moby-repository.tar" --exclude=node_modules --exclude=dist -C "$(dirname "$MOBY_ROOT")" "$(basename "$MOBY_ROOT")"
tar -tf "$DEST/umbrel-repository.tar" >/dev/null
tar -tf "$DEST/moby-repository.tar" >/dev/null
git -C "$ROOT" rev-parse HEAD > "$DEST/umbrel.commit"
git -C "$MOBY_ROOT" rev-parse HEAD > "$DEST/moby.commit"
say "Salvando dependências instaladas para permitir rollback completo..."
if [[ -d "$ROOT/packages/umbreld/node_modules" ]]; then
  tar -cpf "$DEST/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld" node_modules
  tar -tf "$DEST/umbreld-node-modules.tar" >/dev/null
  UMBRELD_DEPS=present
else UMBRELD_DEPS=absent; fi
if [[ -d "$ROOT/packages/ui/node_modules" ]]; then
  tar -cpf "$DEST/ui-node-modules.tar" -C "$ROOT/packages/ui" node_modules
  tar -tf "$DEST/ui-node-modules.tar" >/dev/null
  UI_DEPS=present
else UI_DEPS=absent; fi
printf 'umbreld_node_modules=%s\nui_node_modules=%s\n' "$UMBRELD_DEPS" "$UI_DEPS" > "$DEST/deps-state.env"
say "Copiando dados do Umbrel sem interromper nem alterar a origem..."
tar -cpf "$DEST/umbrel-data.tar" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"
tar -tf "$DEST/umbrel-data.tar" >/dev/null
if [[ -d "$ENGINE_DATA_DIR" ]]; then
  tar -cpf "$DEST/termux-engine-data.tar" -C "$(dirname "$ENGINE_DATA_DIR")" "$(basename "$ENGINE_DATA_DIR")"
  tar -tf "$DEST/termux-engine-data.tar" >/dev/null
  ENGINE_DATA_PRESENT=true
else ENGINE_DATA_PRESENT=false; fi
if [[ -d "$HOME/.config/umbrel-termux" ]]; then
  tar -cpf "$DEST/termux-config.tar" -C "$HOME/.config" umbrel-termux
  tar -tf "$DEST/termux-config.tar" >/dev/null
fi
ENGINE_OUT="$MOBY_ROOT/dist/termux-engine"
if [[ -f "$ENGINE_OUT" ]]; then
  cp -p "$ENGINE_OUT" "$DEST/termux-engine"
  ENGINE_PRESENT=true
else
  ENGINE_PRESENT=false
fi
{
  printf 'created_utc=%s\n' "$STAMP"
  printf 'umbrel_root=%s\n' "$ROOT"
  printf 'moby_root=%s\n' "$MOBY_ROOT"
  printf 'data_dir=%s\n' "$DATA_DIR"
  printf 'engine_data_dir=%s\n' "$ENGINE_DATA_DIR"
  printf 'engine_data_present=%s\n' "$ENGINE_DATA_PRESENT"
  printf 'umbrel_commit=%s\n' "$(cat "$DEST/umbrel.commit")"
  printf 'moby_commit=%s\n' "$(cat "$DEST/moby.commit")"
  printf 'data_bytes_estimate=%s\n' "$DATA_BYTES"
  printf 'engine_present=%s\n' "$ENGINE_PRESENT"
  printf 'umbreld_node_modules=%s\n' "$UMBRELD_DEPS"
  printf 'ui_node_modules=%s\n' "$UI_DEPS"
} > "$DEST/manifest.txt"
(
  cd "$DEST"
  files=( *.bundle *.commit *.tar *.env manifest.txt )
  [[ -f termux-engine ]] && files+=(termux-engine)
  sha256sum "${files[@]}" > SHA256SUMS
)
(cd "$DEST" && sha256sum -c SHA256SUMS >/dev/null)
printf '%s\n' "$DEST" > "$BACKUP_ROOT/LATEST"
say "Backup completo e checksum verificado: $DEST"
say "Os dados originais permaneceram no lugar."
