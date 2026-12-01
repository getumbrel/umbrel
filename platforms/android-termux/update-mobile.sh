#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

UMBREL_BRANCH="${UMBREL_BRANCH:-}"
MOBY_BRANCH="${MOBY_BRANCH:-}"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
ENGINE_OUT="$MOBY_ROOT/dist/termux-engine"
STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
JOURNAL="$STATE/update-journal.env"
LOCK="$STATE/update.lock"
BACKUP_PATH="${UMBREL_BACKUP_PATH:-}"
if [[ "${UMBREL_UPDATER_REEXEC:-0}" == "1" ]]; then
  OLD_UMBREL="${UMBREL_PREVIOUS_UMBREL_SHA:?SHA anterior do Umbrel ausente}"
  OLD_MOBY="${UMBREL_PREVIOUS_MOBY_SHA:?SHA anterior do motor ausente}"
  UPDATED=1
else
  OLD_UMBREL=""
  OLD_MOBY=""
  UPDATED=0
fi

say(){ printf '\n[Umbrel Mobile Updater] %s\n' "$*"; }
fail(){ printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }
restore_snapshot_payload(){
  [[ -n "$BACKUP_PATH" && -d "$BACKUP_PATH" ]] || return 0
  (cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || {
    say "Backup não passou na verificação; não vou extrair arquivos dele."
    return 1
  }
  if [[ -f "$BACKUP_PATH/deps-state.env" && -f "$JOURNAL" ]] && grep -qx 'PHASE=dependencies-changing' "$JOURNAL"; then
    local umbrel_state ui_state
    umbrel_state="$(sed -n 's/^umbreld_node_modules=//p' "$BACKUP_PATH/deps-state.env" | head -n1)"
    ui_state="$(sed -n 's/^ui_node_modules=//p' "$BACKUP_PATH/deps-state.env" | head -n1)"
    rm -rf "$ROOT/packages/umbreld/node_modules" "$ROOT/packages/ui/node_modules"
    if [[ "$umbrel_state" == "present" ]]; then
      tar -tf "$BACKUP_PATH/umbreld-node-modules.tar" >/dev/null
      tar -xpf "$BACKUP_PATH/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld"
    fi
    if [[ "$ui_state" == "present" ]]; then
      tar -tf "$BACKUP_PATH/ui-node-modules.tar" >/dev/null
      tar -xpf "$BACKUP_PATH/ui-node-modules.tar" -C "$ROOT/packages/ui"
    fi
    say "Dependências anteriores restauradas."
  fi
  local engine_state
  engine_state="$(sed -n 's/^engine_present=//p' "$BACKUP_PATH/manifest.txt" | head -n1)"
  mkdir -p "$MOBY_ROOT/dist"
  if [[ "$engine_state" == "true" ]]; then
    cp -p "$BACKUP_PATH/termux-engine" "$ENGINE_OUT"
  elif [[ "$engine_state" == "false" ]]; then
    rm -f "$ENGINE_OUT"
  fi
}
on_exit(){
  local rc=$?
  # Keep the lock while rollback is running. Releasing it first permits a
  # second updater to race with restoration of code and dependencies.
  if (( rc != 0 && UPDATED == 1 )); then
    say "Falha detectada. Restaurando código, dependências e motor anteriores..."
    set +e
    git -C "$ROOT" reset --hard "$OLD_UMBREL"
    local umbrel_rc=$?
    git -C "$MOBY_ROOT" reset --hard "$OLD_MOBY"
    local moby_rc=$?
    restore_snapshot_payload
    local payload_rc=$?
    if (( umbrel_rc == 0 && moby_rc == 0 && payload_rc == 0 )); then
      say "Rollback concluído. O journal será mantido para recuperação/verificação na próxima inicialização."
    else
      say "ATENÇÃO: rollback incompleto (Umbrel=$umbrel_rc, motor=$moby_rc, snapshot=$payload_rc). Journal preservado."
      rc=1
    fi
    set -e
  fi
  rm -rf "$LOCK"
  exit "$rc"
}
mkdir -p "$STATE"
if ! mkdir "$LOCK" 2>/dev/null; then
  LOCK_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [[ "$LOCK_PID" == "$$" ]]; then
    : # The updater re-exec replaced itself and owns this lock already.
  elif [[ "$LOCK_PID" =~ ^[0-9]+$ ]] && kill -0 "$LOCK_PID" 2>/dev/null; then
    fail "Outra atualização já está em execução (PID $LOCK_PID)."
  else
    rm -rf "$LOCK"
    mkdir "$LOCK" || fail "Não foi possível obter o bloqueio de atualização."
    printf '%s\n' "$$" > "$LOCK/pid"
  fi
else
  printf '%s\n' "$$" > "$LOCK/pid"
fi
trap on_exit EXIT

[[ "${PREFIX:-}" == *com.termux* ]] || fail "Execute no Termux nativo."
for bin in git node npm go curl tar sha256sum jq openssl base64; do command -v "$bin" >/dev/null 2>&1 || fail "Ferramenta ausente: $bin. Execute o instalador primeiro."; done
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || fail "Umbrel ou motor não encontrado. Execute install-and-start.sh primeiro."
UMBREL_BRANCH="${UMBREL_BRANCH:-$(git -C "$ROOT" branch --show-current)}"
MOBY_BRANCH="${MOBY_BRANCH:-$(git -C "$MOBY_ROOT" branch --show-current)}"
[[ "$UMBREL_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$UMBREL_BRANCH" != *".."* ]] || fail "Branch do Umbrel inválida."
[[ "$MOBY_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$MOBY_BRANCH" != *".."* ]] || fail "Branch do motor inválida."
export UMBREL_BRANCH MOBY_BRANCH

# Refuse to fetch from a substituted repository. HTTPS and SSH GitHub URLs are
# accepted, but the owner/repository identity is fixed for this distribution.
verify_origin(){
  local dir="$1" expected="$2" actual normalized
  actual="$(git -C "$dir" remote get-url origin 2>/dev/null)" || fail "Remote origin ausente em $dir."
  case "$actual" in
    https://github.com/*|git@github.com:*|ssh://git@github.com/*) ;;
    *) fail "Remote origin precisa usar HTTPS ou SSH do GitHub: $actual" ;;
  esac
  normalized="${actual#https://github.com/}"
  normalized="${normalized#git@github.com:}"
  normalized="${normalized#ssh://git@github.com/}"
  normalized="${normalized%.git}"
  [[ "$normalized" == "$expected" ]] || fail "Remote origin inesperado em $dir: $actual"
  git -C "$dir" fsck --full --no-reflogs --connectivity-only >/dev/null || fail "Repositório Git inconsistente em $dir."
}
verify_origin "$ROOT" "brawlstarsarthurgg415-byte/umbrel-on-android"
verify_origin "$MOBY_ROOT" "brawlstarsarthurgg415-byte/moby-for-umbrel-on-android"

# A process killed by Android leaves a journal. Recover it before any new update.
if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  bash "$ROOT/platforms/android-termux/recover-mobile-update.sh" || fail "Recuperação pendente; atualização cancelada."
fi

if ! grep -qxF '/dist/' "$MOBY_ROOT/.git/info/exclude" 2>/dev/null; then
  printf '\n/dist/\n' >> "$MOBY_ROOT/.git/info/exclude"
fi
for port in 3000 3001; do
  if curl -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:$port/trpc/system.online" >/dev/null 2>&1; then
    fail "Umbrel parece estar rodando na porta $port. Encerre o Umbrel antes de atualizar."
  fi
done
[[ -z "$(git -C "$ROOT" status --porcelain)" ]] || fail "Há alterações locais em $ROOT. O atualizador não vai sobrescrevê-las."
[[ -z "$(git -C "$MOBY_ROOT" status --porcelain)" ]] || fail "Há alterações locais em $MOBY_ROOT. O atualizador não vai sobrescrevê-las."
[[ "$(git -C "$ROOT" branch --show-current)" == "$UMBREL_BRANCH" ]] || fail "$ROOT não está na branch $UMBREL_BRANCH."
[[ "$(git -C "$MOBY_ROOT" branch --show-current)" == "$MOBY_BRANCH" ]] || fail "$MOBY_ROOT não está na branch $MOBY_BRANCH."
if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  OLD_UMBREL="$(git -C "$ROOT" rev-parse HEAD)"
  OLD_MOBY="$(git -C "$MOBY_ROOT" rev-parse HEAD)"
fi

write_journal(){
  local phase="$1"
  umask 077
  printf 'PHASE=%s\nOLD_UMBREL=%s\nOLD_MOBY=%s\nBACKUP=%s\nUPDATED_AT=%s\n' \
    "$phase" "$OLD_UMBREL" "$OLD_MOBY" "$BACKUP_PATH" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$JOURNAL.tmp"
  mv "$JOURNAL.tmp" "$JOURNAL"
}
refresh_backup_checksums(){
  (
    cd "$BACKUP_PATH"
    local files=( *.bundle *.commit *.tar manifest.txt )
    [[ -f termux-engine ]] && files+=(termux-engine)
    [[ -f deps-state.env ]] && files+=(deps-state.env)
    [[ -f umbreld-node-modules.tar ]] && files+=(umbreld-node-modules.tar)
    [[ -f ui-node-modules.tar ]] && files+=(ui-node-modules.tar)
    sha256sum "${files[@]}" > SHA256SUMS.tmp
    mv SHA256SUMS.tmp SHA256SUMS
  )
}
snapshot_dependencies(){
  local backend_changed=0 ui_changed=0 total_kb=0 available_kb=0
  if ! git -C "$ROOT" diff --quiet "$OLD_UMBREL" HEAD -- packages/umbreld/package.json packages/umbreld/package-lock.json; then backend_changed=1; fi
  if ! git -C "$ROOT" diff --quiet "$OLD_UMBREL" HEAD -- packages/ui/package.json packages/ui/package-lock.json; then ui_changed=1; fi
  if (( backend_changed == 0 && ui_changed == 0 )); then
    say "Manifestos de dependências inalterados; não é necessário substituir node_modules."
    return
  fi
  [[ -n "$BACKUP_PATH" && -d "$BACKUP_PATH" ]] || fail "Backup de atualização não localizado."
  for dir in "$ROOT/packages/umbreld/node_modules" "$ROOT/packages/ui/node_modules"; do
    [[ -d "$dir" ]] && total_kb=$((total_kb + $(du -sk "$dir" | awk '{print $1}')))
  done
  available_kb="$(df -Pk "$BACKUP_PATH" | awk 'NR==2 {print $4}')"
  (( available_kb > total_kb + 131072 )) || fail "Espaço insuficiente para proteger as dependências atuais; atualização cancelada."
  local backend_state=absent ui_state=absent
  if [[ -d "$ROOT/packages/umbreld/node_modules" ]]; then
    backend_state=present
    tar -cpf "$BACKUP_PATH/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld" node_modules
    tar -tf "$BACKUP_PATH/umbreld-node-modules.tar" >/dev/null
  fi
  if [[ -d "$ROOT/packages/ui/node_modules" ]]; then
    ui_state=present
    tar -cpf "$BACKUP_PATH/ui-node-modules.tar" -C "$ROOT/packages/ui" node_modules
    tar -tf "$BACKUP_PATH/ui-node-modules.tar" >/dev/null
  fi
  printf 'umbreld_node_modules=%s\nui_node_modules=%s\n' "$backend_state" "$ui_state" > "$BACKUP_PATH/deps-state.env"
  refresh_backup_checksums
  (cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || fail "Snapshot de dependências não passou na verificação."
  say "Dependências atuais protegidas no backup."
  write_journal "dependencies-changing"
}

if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  say "Criando backup verificável antes de atualizar..."
  bash "$ROOT/platforms/android-termux/backup-mobile.sh" || fail "Backup não concluído; atualização cancelada."
  BACKUP_PATH="$(cat "${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}/LATEST")"
  (cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || fail "O checksum do backup não confere."
  write_journal "prepared"
else
  [[ -n "$BACKUP_PATH" && -d "$BACKUP_PATH" ]] || fail "Caminho do backup ausente ao retomar a atualização."
  (cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || fail "O backup não passou na verificação."
fi

say "Buscando atualizações oficiais do Umbrel Mobile..."
git -C "$ROOT" fetch --no-tags origin "$UMBREL_BRANCH"
git -C "$MOBY_ROOT" fetch --no-tags origin "$MOBY_BRANCH"
git -C "$ROOT" fsck --full --no-reflogs --connectivity-only >/dev/null || fail "Objetos recebidos do Umbrel falharam na verificação Git."
git -C "$MOBY_ROOT" fsck --full --no-reflogs --connectivity-only >/dev/null || fail "Objetos recebidos do motor falharam na verificação Git."

# SHA-256 protects the local backup from accidental corruption; only the signed
# Ed25519 manifest authenticates code and protected updater/installer changes.
bash "$ROOT/platforms/android-termux/verify-update-manifest.sh" \
  "$ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" || fail "Pacote de atualização não certificado; nenhum código foi alterado."
SIGNED_UMBREL_SHA="$(git -C "$ROOT" rev-parse "origin/$UMBREL_BRANCH")"
SIGNED_MOBY_SHA="$(git -C "$MOBY_ROOT" rev-parse "origin/$MOBY_BRANCH")"
if [[ -n "${UMBREL_EXPECTED_UMBREL_SHA:-}" && "$SIGNED_UMBREL_SHA" != "$UMBREL_EXPECTED_UMBREL_SHA" ]]; then
  fail "A branch do Umbrel mudou depois da verificação. Verifique novamente."
fi
if [[ -n "${UMBREL_EXPECTED_MOBY_SHA:-}" && "$SIGNED_MOBY_SHA" != "$UMBREL_EXPECTED_MOBY_SHA" ]]; then
  fail "A branch do motor mudou depois da verificação. Verifique novamente."
fi
git -C "$ROOT" merge-base --is-ancestor "$OLD_UMBREL" "$SIGNED_UMBREL_SHA" || fail "Atualização do Umbrel não é fast-forward."
git -C "$MOBY_ROOT" merge-base --is-ancestor "$OLD_MOBY" "$SIGNED_MOBY_SHA" || fail "Atualização do motor não é fast-forward."

UPDATED=1
write_journal "applying"
git -C "$ROOT" merge --ff-only "$SIGNED_UMBREL_SHA"
git -C "$MOBY_ROOT" merge --ff-only "$SIGNED_MOBY_SHA"
write_journal "building"

# Re-exec the newly downloaded updater while preserving lock, backup and old commits.
if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  say "Reiniciando com a versão atualizada do atualizador..."
  exec env \
    UMBREL_UPDATER_REEXEC=1 \
    UMBREL_PREVIOUS_UMBREL_SHA="$OLD_UMBREL" \
    UMBREL_PREVIOUS_MOBY_SHA="$OLD_MOBY" \
    UMBREL_BACKUP_PATH="$BACKUP_PATH" \
    bash "$ROOT/platforms/android-termux/update-mobile.sh"
fi

say "Compilando o motor Android em arquivo temporário..."
mkdir -p "$MOBY_ROOT/dist"
ENGINE_TMP="$ENGINE_OUT.tmp.$$"
rm -f "$ENGINE_TMP"
(cd "$MOBY_ROOT/platforms/android-termux" && GOWORK=off GOTOOLCHAIN=local go build -trimpath -o "$ENGINE_TMP" ./cmd/termux-engine)
chmod 0755 "$ENGINE_TMP"
mv -f "$ENGINE_TMP" "$ENGINE_OUT"

snapshot_dependencies
if ! git -C "$ROOT" diff --quiet "$OLD_UMBREL" HEAD -- packages/umbreld/package.json packages/umbreld/package-lock.json; then
  say "Instalando dependências atualizadas do Umbreld..."
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0='url.https://github.com/.insteadOf' GIT_CONFIG_VALUE_0='ssh://git@github.com/' \
    npm ci --prefix "$ROOT/packages/umbreld" --allow-git=root || fail "Dependências do Umbreld falharam."
fi
if ! git -C "$ROOT" diff --quiet "$OLD_UMBREL" HEAD -- packages/ui/package.json packages/ui/package-lock.json; then
  say "Instalando dependências atualizadas da interface..."
  npm ci --prefix "$ROOT/packages/ui" || fail "Dependências da interface falharam."
fi

say "Validando o código atualizado..."
npm run typecheck --prefix "$ROOT/packages/umbreld" || fail "A validação TypeScript do Umbreld falhou."
(
  cd "$ROOT/packages/ui"
  node --max-old-space-size="${UMBREL_TYPECHECK_HEAP_MB:-1536}" ./node_modules/typescript/bin/tsc --noEmit
) || fail "A validação TypeScript da interface falhou."

write_journal "committed"
UPDATED=0
rm -f "$JOURNAL"
say "Atualização instalada, validada e motor compilado."
say "O backup integral foi mantido em: $BACKUP_PATH"
