#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

OWNER="brawlstarsarthurgg415-byte"
UMBREL_REPO="https://github.com/${OWNER}/umbrel-on-android.git"
MOBY_REPO="https://github.com/${OWNER}/moby-for-umbrel-on-android.git"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
# If this is an update of an existing checkout, follow its current feature
# branch unless the caller explicitly selected another one. This avoids the
# old android-termux-vs-feature/termux-qemu-machines-mvp mismatch.
if [[ -z "${UMBREL_BRANCH:-}" && -d "$ROOT/.git" ]]; then
  detected_branch="$(git -C "$ROOT" branch --show-current 2>/dev/null || true)"
  if [[ "$detected_branch" == "feature/termux-qemu-machines-mvp" ]]; then
    UMBREL_BRANCH="$detected_branch"
  fi
fi
if [[ -z "${MOBY_BRANCH:-}" && -d "$MOBY_ROOT/.git" ]]; then
  detected_moby_branch="$(git -C "$MOBY_ROOT" branch --show-current 2>/dev/null || true)"
  if [[ "$detected_moby_branch" == "feature/android-vm-lab-compose-integration" ]]; then
    MOBY_BRANCH="$detected_moby_branch"
  fi
fi
UMBREL_BRANCH="${UMBREL_BRANCH:-feature/termux-qemu-machines-mvp}"
MOBY_BRANCH="${MOBY_BRANCH:-feature/android-vm-lab-compose-integration}"
ENGINE_ROOT="${HOME}/.local/share/termux-engine"
ENGINE_ADDR="127.0.0.1:2375"
ENGINE_PID=""
say(){ printf '\n[Umbrel Mobile] %s\n' "$*"; }
fail(){ printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }
cleanup(){
  if [[ -n "${ENGINE_PID:-}" ]]; then
    kill "$ENGINE_PID" 2>/dev/null || true
    wait "$ENGINE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

case "${PREFIX:-}" in
  *com.termux*) ;;
  *) fail "Execute no Termux nativo do Android, não no Ubuntu/PRoot." ;;
esac
[[ "$(uname -m)" == "aarch64" ]] || fail "Esta versão requer Android ARM64 (aarch64)."
command -v pkg >/dev/null 2>&1 || fail "Gerenciador pkg do Termux não encontrado."

say "Instalando ferramentas necessárias..."
pkg update -y
pkg install -y nodejs-lts git curl jq golang rsync

sync_repo(){
  local dir="$1" url="$2" branch="$3" label="$4" stash_needed=0
  if [[ ! -d "$dir/.git" ]]; then
    [[ ! -e "$dir" ]] || fail "$dir existe mas não é um repositório Git. Não vou sobrescrever."
    say "Baixando o repositório COMPLETO: $label ($branch)..."
    git clone --branch "$branch" "$url" "$dir"
    return
  fi
  [[ "$(git -C "$dir" remote get-url origin)" == "$url" ]] || fail "O remoto de $label é diferente do esperado. Nenhum arquivo foi substituído."
  if [[ "$(git -C "$dir" config --get core.sparseCheckout 2>/dev/null || true)" == "true" ]]; then
    say "Convertendo o checkout parcial de $label em repositório completo..."
    git -C "$dir" sparse-checkout disable
  fi
  if [[ -n "$(git -C "$dir" status --porcelain)" ]]; then
    say "Guardando temporariamente alterações locais de $label..."
    git -C "$dir" stash push -m "umbrel-mobile-installer-backup-$(date +%Y%m%d-%H%M%S)" -- .
    stash_needed=1
  fi
  say "Baixando atualizações do repositório inteiro: $label ($branch)..."
  git -C "$dir" fetch origin "$branch:refs/remotes/origin/$branch"
  if git -C "$dir" show-ref --verify --quiet "refs/heads/$branch"; then
    git -C "$dir" switch "$branch"
  else
    git -C "$dir" switch --track -c "$branch" "origin/$branch"
  fi
  git -C "$dir" pull --ff-only origin "$branch"
  if [[ "$stash_needed" == "1" ]]; then
    git -C "$dir" stash pop || fail "O código foi atualizado, mas houve conflito ao restaurar alterações locais. Elas continuam guardadas no stash; não foram descartadas."
  fi
}

sync_repo "$ROOT" "$UMBREL_REPO" "$UMBREL_BRANCH" "Umbrel Android"
sync_repo "$MOBY_ROOT" "$MOBY_REPO" "$MOBY_BRANCH" "Moby VM Lab"

say "Instalando dependências Android e suporte QEMU/UEFI da VM Lab..."
bash "$ROOT/platforms/android-termux/install.sh"

say "Executando os testes do VM Lab e do Compose..."
(
  cd "$MOBY_ROOT/platforms/android-termux"
  GOWORK=off GOTOOLCHAIN=local go test ./compose ./vmlab ./cmd/termux-engine ./cmd/termux-compose
)

say "Compilando Moby para Android ARM64 (Termux)..."
mkdir -p "$MOBY_ROOT/dist" "$ENGINE_ROOT"
(
  cd "$MOBY_ROOT/platforms/android-termux"
  GOOS=android GOARCH=arm64 CGO_ENABLED=0 GOWORK=off GOTOOLCHAIN=local go build -trimpath -o "$MOBY_ROOT/dist/termux-engine" ./cmd/termux-engine
  GOOS=android GOARCH=arm64 CGO_ENABLED=0 GOWORK=off GOTOOLCHAIN=local go build -trimpath -o "$MOBY_ROOT/dist/termux-compose" ./cmd/termux-compose
)
chmod 755 "$MOBY_ROOT/dist/termux-engine" "$MOBY_ROOT/dist/termux-compose"
install -m 0755 "$MOBY_ROOT/dist/termux-compose" "$PREFIX/bin/termux-compose"
say "Moby ARM64 compilado: termux-engine e termux-compose."

# A supervisor already running keeps the old executable mapped in memory even
# after Go replaces dist/termux-engine. Stop that exact process gracefully so
# the next console start launches the binary just built above. VM disks/data
# remain untouched; the engine handles SIGTERM and shuts the guest down.
stop_previous_engine() {
  local pid cmd i
  for proc in /proc/[0-9]*; do
    pid="${proc##*/}"
    cmd="$(tr '\\0' ' ' < "$proc/cmdline" 2>/dev/null || true)"
    [[ "$cmd" == *"$MOBY_ROOT/dist/termux-engine"* && "$cmd" == *"$ENGINE_ROOT"* ]] || continue
    say "Encerrando o Termux Engine antigo (PID $pid) para carregar o binário recém-compilado..."
    kill -TERM "$pid" 2>/dev/null || true
    for i in {1..400}; do
      [[ -r "/proc/$pid/cmdline" ]] || break
      sleep 0.1
    done
    if [[ -r "/proc/$pid/cmdline" ]]; then
      fail "O Termux Engine antigo (PID $pid) não encerrou de forma segura em 40 segundos. A VM e os dados foram preservados."
    fi
    rm -f "$ENGINE_ROOT/engine.pid"
  done
  if curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then
    fail "A porta $ENGINE_ADDR ainda responde, mas não consegui identificar o processo antigo com segurança. Não vou iniciar outra instância."
  fi
}
stop_previous_engine

say "Verificando dependências do Umbrel..."
command -v node >/dev/null 2>&1 || fail "Node.js não foi instalado."
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' || fail "Node.js >=22.13.0 é necessário."
[[ -f "$ROOT/platforms/android-termux/console.mjs" ]] || fail "console.mjs não foi encontrado no repositório atualizado."

if curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then
  say "Termux Engine já está ativo em $ENGINE_ADDR."
else
  "$MOBY_ROOT/dist/termux-engine" --root "$ENGINE_ROOT" --listen "$ENGINE_ADDR" &
  ENGINE_PID=$!
  READY=0
  for _ in {1..50}; do
    if curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then READY=1; break; fi
    kill -0 "$ENGINE_PID" 2>/dev/null || fail "O Termux Engine encerrou durante a inicialização."
    sleep 0.2
  done
  [[ "$READY" == "1" ]] || say "AVISO: o motor não respondeu em $ENGINE_ADDR; a interface seguirá sem ele."
fi

mkdir -p "$PREFIX/bin"
cat > "$PREFIX/bin/umbrel" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
exec node "$ROOT/platforms/android-termux/console.mjs" "$@"
EOF
chmod 700 "$PREFIX/bin/umbrel"

say "Umbrel atualizado na branch $UMBREL_BRANCH."
say "Moby atualizado na branch $MOBY_BRANCH e compilado para Android ARM64."
say "Dados em ~/umbrel-data não foram apagados nem movidos."
say "Comando instalado: umbrel"
say "Iniciando Umbrel Mobile..."
trap - EXIT INT TERM
[[ -r /dev/tty ]] || fail "Terminal interativo não encontrado. Execute em uma sessão aberta do Termux."
exec "$PREFIX/bin/umbrel" </dev/tty
