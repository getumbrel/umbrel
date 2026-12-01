#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

OWNER="brawlstarsarthurgg415-byte"
UMBREL_REPO="https://github.com/${OWNER}/umbrel-on-android.git"
MOBY_REPO="https://github.com/${OWNER}/moby-for-umbrel-on-android.git"
UMBREL_BRANCH="${UMBREL_BRANCH:-android-termux}"
MOBY_BRANCH="${MOBY_BRANCH:-android-termux}"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
ENGINE_ROOT="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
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

say "Instalando ferramentas-base (Node, Git e utilitários)..."
pkg update -y
pkg install -y nodejs-lts git curl jq rsync
if [[ "${UMBREL_SKIP_ENGINE_BUILD:-0}" != "1" ]]; then
  pkg install -y golang
fi

UMBREL_CLONED=0
MOBY_CLONED=0
# A pasta .git sozinha nao prova que existe um clone utilizavel: uma tentativa
# interrompida pode deixar HEAD inexistente. Preserve a pasta quebrada e clone
# novamente, em vez de tentar usa-la ou apagar dados do usuario.
prepare_repo_dir() {
  local dir="$1" label="$2"
  if [[ -e "$dir" ]] && ! git -C "$dir" rev-parse --verify HEAD >/dev/null 2>&1; then
    local backup="${dir}.invalid-git-backup-$(date +%Y%m%d-%H%M%S)"
    say "A pasta de $label existe, mas nao tem um HEAD Git valido. Preservando-a em: $backup"
    mv "$dir" "$backup"
  fi
}
prepare_repo_dir "$ROOT" "Umbrel Android"
prepare_repo_dir "$MOBY_ROOT" "Moby/Termux"

if [[ ! -d "$ROOT/.git" ]]; then
  say "Baixando Umbrel Android (branch: $UMBREL_BRANCH)..."
  git clone --branch "$UMBREL_BRANCH" --single-branch "$UMBREL_REPO" "$ROOT"
  UMBREL_CLONED=1
else
  ROOT_BRANCH="$(git -C "$ROOT" branch --show-current)"
  UMBREL_BRANCH="$ROOT_BRANCH"
  [[ -n "$ROOT_BRANCH" ]] || fail "O clone do Umbrel nao tem branch ativa; mova a pasta de teste e tente novamente."
  say "Mantendo a versão existente do Umbrel Android (branch: $ROOT_BRANCH). Nenhuma atualização será baixada automaticamente."
  [[ "$ROOT_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$ROOT_BRANCH" != *".."* ]] || fail "Branch do Umbrel inválida."
fi

if [[ ! -d "$MOBY_ROOT/.git" ]]; then
  say "Baixando o motor Moby/Termux (branch: $MOBY_BRANCH)..."
  git clone --branch "$MOBY_BRANCH" --single-branch "$MOBY_REPO" "$MOBY_ROOT"
  MOBY_CLONED=1
else
  CURRENT_MOBY_BRANCH="$(git -C "$MOBY_ROOT" branch --show-current)"
  MOBY_BRANCH="$CURRENT_MOBY_BRANCH"
  [[ -n "$CURRENT_MOBY_BRANCH" ]] || fail "O clone do Moby nao tem branch ativa; mova a pasta de teste e tente novamente."
  say "Mantendo a versão existente do motor Moby/Termux (branch: $CURRENT_MOBY_BRANCH). Nenhuma atualização será baixada automaticamente."
fi

say "Instalando dependências completas da plataforma (PRoot, QEMU, OpenSSL e utilitários)..."
bash "$ROOT/platforms/android-termux/install.sh"

if [[ "$UMBREL_CLONED" == "1" || "$MOBY_CLONED" == "1" ]]; then
  say "Verificando certificado do pacote Android Termux..."
  git -C "$ROOT" fetch --no-tags origin "$UMBREL_BRANCH"
  git -C "$MOBY_ROOT" fetch --no-tags origin "$MOBY_BRANCH"
  [[ -s "$ROOT/platforms/android-termux/verify-update-manifest.sh" ]] || fail "Verificador de assinatura ausente no pacote."
  bash "$ROOT/platforms/android-termux/verify-update-manifest.sh" \
    "$ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" \
    "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" || fail "Pacote sem assinatura válida. A instalação foi bloqueada."
fi

mkdir -p "$MOBY_ROOT/dist" "$ENGINE_ROOT"
if [[ "${UMBREL_SKIP_ENGINE_BUILD:-0}" == "1" ]]; then
  say "Compilação do Termux Engine ignorada para acelerar o primeiro teste da interface."
else
  say "Compilando o serviço Termux Engine (opcional nesta etapa)..."
  if (
    cd "$MOBY_ROOT/platforms/android-termux"
    GOWORK=off GOTOOLCHAIN=local go build -trimpath -o "$MOBY_ROOT/dist/termux-engine" ./cmd/termux-engine
  ); then
    say "Termux Engine compilado."
  else
    say "AVISO: não foi possível compilar o motor agora. A interface Umbrel Mobile ainda pode ser iniciada; o motor experimental ficará indisponível."
  fi
fi

if [[ -x "$MOBY_ROOT/dist/termux-engine" ]] && curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then
  say "O Termux Engine já está ativo em $ENGINE_ADDR."
elif [[ -x "$MOBY_ROOT/dist/termux-engine" ]]; then
  "$MOBY_ROOT/dist/termux-engine" --root "$ENGINE_ROOT" --listen "$ENGINE_ADDR" &
  ENGINE_PID=$!
  READY=0
  for _ in {1..50}; do
    if curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then READY=1; break; fi
    kill -0 "$ENGINE_PID" 2>/dev/null || fail "O motor Termux encerrou durante a inicialização."
    sleep 0.2
  done
  [[ "$READY" == "1" ]] || say "AVISO: o motor não respondeu em $ENGINE_ADDR; a interface seguirá sem ele."
else
  say "Motor experimental ignorado; seguindo com a instalação da interface."
fi

say "Verificando dependências do Umbrel..."
command -v node >/dev/null 2>&1 || fail "Node.js não foi instalado."
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' || fail "Node.js >=22.13.0 é necessário."
cd "$ROOT"

say "Instalando o comando global umbrel..."
mkdir -p "$PREFIX/bin"
cat > "$PREFIX/bin/umbrel" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
exec node "$ROOT/platforms/android-termux/console.mjs" "$@"
EOF
chmod 700 "$PREFIX/bin/umbrel"

# O console inicia o backend/UI em segundo plano, mantém um prompt interativo
# para status/logs/stop/restart e anuncia o endereço LAN. O motor fica ativo
# após sair do instalador.
say "Comando instalado: umbrel"
if [[ "${UMBREL_RESET_NO_CONSOLE:-0}" == "1" ]]; then
  say "Instalação limpa preparada. Execute 'umbrel' para iniciar o console."
  trap - EXIT INT TERM
  exit 0
fi
say "Iniciando Umbrel Mobile no console interativo..."
# Não mate o motor quando o instalador ceder o terminal ao console.
trap - EXIT INT TERM
# The installer is commonly launched as "curl ... | bash", so stdin belongs
# to curl and becomes EOF after the script is downloaded. Reopen the controlling
# Termux terminal for the interactive Umbrel console instead of letting it exit.
[[ -r /dev/tty ]] || fail "Terminal interativo não encontrado. Execute este instalador em uma sessão aberta do Termux."
exec "$PREFIX/bin/umbrel" </dev/tty
