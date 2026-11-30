#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

BRANCH="android-termux"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
ENGINE_OUT="$MOBY_ROOT/dist/termux-engine"
# Quando o atualizador atualiza o próprio arquivo, o Bash continua executando
# a cópia antiga já carregada na memória. Reexecutamos a cópia nova e
# carregamos os SHAs anteriores para que o rollback continue funcionando.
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
rollback(){
  local status=$?
  if [[ $status -ne 0 && $UPDATED -eq 1 ]]; then
    say "Falha detectada. Restaurando os commits anteriores..."
    [[ -n "$OLD_UMBREL" ]] && git -C "$ROOT" reset --hard "$OLD_UMBREL" || true
    [[ -n "$OLD_MOBY" ]] && git -C "$MOBY_ROOT" reset --hard "$OLD_MOBY" || true
    say "Código restaurado. Seus dados em UMBREL_DATA_DIR não foram alterados."
  fi
  exit "$status"
}
trap rollback EXIT

STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
JOURNAL="$STATE/update-journal.env"
LOCK="$STATE/update.lock"
mkdir -p "$STATE"
if ! mkdir "$LOCK" 2>/dev/null; then
  LOCK_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [[ "$LOCK_PID" =~ ^[0-9]+$ ]] && kill -0 "$LOCK_PID" 2>/dev/null; then
    fail "Outra atualização já está em execução (PID $LOCK_PID)."
  fi
  rm -rf "$LOCK"
  mkdir "$LOCK" || fail "Não foi possível obter o bloqueio de atualização."
fi
printf '%s\n' "$" > "$LOCK/pid"
release_lock(){ rm -rf "$LOCK"; }
on_exit(){
  local rc=$?
  release_lock
  if (( rc != 0 )); then
    (exit "$rc")
    rollback
  fi
}
trap on_exit EXIT

# Recupera uma execução interrompida (por exemplo, Android encerrou o processo).
bash "$ROOT/platforms/android-termux/recover-mobile-update.sh" || fail "Recuperação pendente; atualização cancelada."

write_journal(){
  local phase="$1"
  umask 077
  printf 'PHASE=%s\nOLD_UMBREL=%s\nOLD_MOBY=%s\nBACKUP=%s\nUPDATED_AT=%s\n' \
    "$phase" "$OLD_UMBREL" "$OLD_MOBY" "${BACKUP_PATH:-}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$JOURNAL.tmp"
  mv "$JOURNAL.tmp" "$JOURNAL"
}

[[ "${PREFIX:-}" == *com.termux* ]] || fail "Execute no Termux nativo."
for bin in git node npm go curl; do command -v "$bin" >/dev/null 2>&1 || fail "Ferramenta ausente: $bin. Execute o instalador primeiro."; done
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || fail "Umbrel ou motor não encontrado. Execute install-and-start.sh primeiro."
# The Termux Engine binary is generated locally by the installer, not source code.
# Ignore this build output locally too, including on installations predating .gitignore.
if ! grep -qxF '/dist/' "$MOBY_ROOT/.git/info/exclude" 2>/dev/null; then
  printf '\n/dist/\n' >> "$MOBY_ROOT/.git/info/exclude"
fi
for port in 3000 3001; do
  if curl -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:$port/trpc/system.online" >/dev/null 2>&1; then
    fail "Umbrel parece estar rodando na porta $port. Encerre o Umbrel com Ctrl+C antes de atualizar."
  fi
done
for dir in "$ROOT" "$MOBY_ROOT"; do
  [[ -z "$(git -C "$dir" status --porcelain)" ]] || fail "Há alterações locais em $dir. Faça backup/commit antes; o atualizador não vai sobrescrevê-las."
  [[ "$(git -C "$dir" branch --show-current)" == "$BRANCH" ]] || fail "$dir não está na branch $BRANCH."
done
if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  OLD_UMBREL="$(git -C "$ROOT" rev-parse HEAD)"
  OLD_MOBY="$(git -C "$MOBY_ROOT" rev-parse HEAD)"
fi

# O snapshot vem ANTES de fetch/merge/build. Se faltar espaço ou o backup falhar,
# a atualização aborta sem tocar nos repositórios nem nos dados.
if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  say "Criando backup verificável antes de atualizar..."
  bash "$ROOT/platforms/android-termux/backup-mobile.sh" || fail "Backup não concluído; atualização cancelada sem alterações."
  BACKUP_PATH="$(cat "${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}/LATEST")"
  say "Backup confirmado em: $BACKUP_PATH"
  (cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || fail "O checksum do backup não confere."
  write_journal "prepared"
fi

say "Buscando atualizações oficiais do Umbrel Mobile..."
git -C "$ROOT" fetch origin "$BRANCH"
git -C "$MOBY_ROOT" fetch origin "$BRANCH"
if [[ -n "${UMBREL_EXPECTED_UMBREL_SHA:-}" && "$(git -C "$ROOT" rev-parse "origin/$BRANCH")" != "$UMBREL_EXPECTED_UMBREL_SHA" ]]; then
  fail "A branch do Umbrel mudou depois da verificação. Verifique novamente."
fi
if [[ -n "${UMBREL_EXPECTED_MOBY_SHA:-}" && "$(git -C "$MOBY_ROOT" rev-parse "origin/$BRANCH")" != "$UMBREL_EXPECTED_MOBY_SHA" ]]; then
  fail "A branch do motor mudou depois da verificação. Verifique novamente."
fi
git -C "$ROOT" merge-base --is-ancestor "$OLD_UMBREL" "origin/$BRANCH" || fail "Atualização do Umbrel não é fast-forward; nenhuma alteração aplicada."
git -C "$MOBY_ROOT" merge-base --is-ancestor "$OLD_MOBY" "origin/$BRANCH" || fail "Atualização do motor não é fast-forward; nenhuma alteração aplicada."

UPDATED=1
write_journal "applying"
git -C "$ROOT" merge --ff-only "origin/$BRANCH"
git -C "$MOBY_ROOT" merge --ff-only "origin/$BRANCH"
write_journal "building"

# Recarrega o script atualizado antes de validar. Sem isso, esta execução
# ainda usa a versão antiga do atualizador (inclusive o typecheck antigo).
if [[ "${UMBREL_UPDATER_REEXEC:-0}" != "1" ]]; then
  say "Reiniciando com a versão atualizada do próprio atualizador..."
  UMBREL_UPDATER_REEXEC=1 \
  UMBREL_PREVIOUS_UMBREL_SHA="$OLD_UMBREL" \
  UMBREL_PREVIOUS_MOBY_SHA="$OLD_MOBY" \
    exec bash "$ROOT/platforms/android-termux/update-mobile.sh"
fi

say "Validando/compilando o motor Android..."
mkdir -p "$MOBY_ROOT/dist"
ENGINE_TMP="$ENGINE_OUT.tmp.$"
rm -f "$ENGINE_TMP"
(cd "$MOBY_ROOT/platforms/android-termux" && GOWORK=off GOTOOLCHAIN=local go build -trimpath -o "$ENGINE_TMP" ./cmd/termux-engine)
chmod 0755 "$ENGINE_TMP"
mv -f "$ENGINE_TMP" "$ENGINE_OUT"

# Só reinstalar dependências quando os manifestos/lockfiles realmente mudarem.
# Atualizações comuns de código não devem baixar/reinstalar centenas de pacotes.
if ! git -C "$ROOT" diff --quiet "$OLD_UMBREL" HEAD -- packages/umbreld/package.json packages/umbreld/package-lock.json; then
  say "Manifestos do backend mudaram; atualizando dependências..."
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0='url.https://github.com/.insteadOf' GIT_CONFIG_VALUE_0='ssh://git@github.com/' \
    npm ci --prefix "$ROOT/packages/umbreld" --allow-git=root || fail "Dependências do Umbreld falharam."
else
  say "Dependências do backend inalteradas; pulando instalação."
fi

if ! git -C "$ROOT" diff --quiet "$OLD_UMBREL" HEAD -- packages/ui/package.json packages/ui/package-lock.json; then
  say "Manifestos da interface mudaram; atualizando dependências..."
  npm ci --prefix "$ROOT/packages/ui" || fail "Dependências da interface falharam."
else
  say "Dependências da interface inalteradas; pulando instalação."
fi

say "Validando o código atualizado..."
npm run typecheck --prefix "$ROOT/packages/umbreld" || fail "A validação TypeScript do Umbreld falhou; rollback será aplicado."
# Chamar o tsc diretamente com a flag do Node: evita que npm/shell wrappers
# iniciem o compilador com o limite padrão de heap detectado no Android.
# 1536 MB por padrão; ajustável via UMBREL_TYPECHECK_HEAP_MB.
(
  cd "$ROOT/packages/ui"
  node --max-old-space-size="${UMBREL_TYPECHECK_HEAP_MB:-1536}" ./node_modules/typescript/bin/tsc --noEmit
) || fail "A validação TypeScript da interface falhou; rollback será aplicado."

write_journal "committed"
UPDATED=0
rm -f "$JOURNAL"
say "Atualização instalada e motor compilado."
say "Inicie novamente com: UMBREL_USE_REAL_BACKEND=1 bash \"$ROOT/platforms/android-termux/ui-dev.sh\""
say "Dados e configurações em UMBREL_DATA_DIR foram preservados."
