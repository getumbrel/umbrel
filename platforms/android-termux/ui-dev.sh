#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

say() { printf '\n[Umbrel Android] %s\n' "$*"; }
fail() { printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }

[[ "${PREFIX:-}" == *com.termux* ]] || fail "Execute no Termux nativo, não dentro do Ubuntu/PRoot."
command -v node >/dev/null 2>&1 || fail "Node.js não instalado. Execute platforms/android-termux/install.sh."
command -v npm >/dev/null 2>&1 || fail "npm não encontrado."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22 || (a===22 && b>=13) ? 0 : 1)' || fail "A UI exige Node.js >= 22.13.0. Atualize o Node pelo pkg."

if [[ ! -d packages/ui/node_modules ]]; then
  say "Instalando dependências da interface..."
  npm ci --prefix packages/ui
fi

if [[ ! -f "$ROOT/node_modules/@tsconfig/node22/tsconfig.json" ]]; then
  say "Preparando configuração TypeScript (instalação necessária apenas na primeira execução)..."
  npm install --no-save --package-lock=false --ignore-scripts @tsconfig/node22@^22.0.0
fi

API_PORT="${UMBREL_API_PORT:-3001}"
if curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:${API_PORT}/trpc/system.online" >/dev/null 2>&1; then
  fail "A porta ${API_PORT} já está ocupada. Feche o outro processo antes de continuar."
fi

# Build the UI before starting Umbreld: Vite/Rollup can use several GB of
# memory, and compiling alongside the backend needlessly increases peak RAM.
# Build the UI once per source tree, then serve the optimized production bundle.
# This avoids Vite's development module transform/HMR overhead on every browser visit.
UI_TREE="$(git rev-parse HEAD:packages/ui)"
UI_BUILD_MARKER="$ROOT/.git/termux-ui-build-tree"
if [[ ! -f "$ROOT/packages/ui/dist/index.html" ]] || [[ "$(cat "$UI_BUILD_MARKER" 2>/dev/null || true)" != "$UI_TREE" ]]; then
  say "Gerando a interface otimizada para produção (somente quando o código mudar)..."
  # Android may expose a conservative default V8 heap (~1 GB). Give Vite a larger,
  # configurable heap for the one-time production build without changing runtime limits.
  UI_BUILD_HEAP_MB="${UMBREL_UI_BUILD_HEAP_MB:-4096}"
  say "Limite de memória JavaScript para o build: ${UI_BUILD_HEAP_MB} MB."
  NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${UI_BUILD_HEAP_MB}" \
    UMBREL_TERMUX_UI=1 UMBREL_API_ORIGIN="http://127.0.0.1:${API_PORT}" npm run build --prefix packages/ui || fail "A compilação da interface falhou. O painel não será iniciado em modo lento como alternativa."
  printf '%s\n' "$UI_TREE" > "$UI_BUILD_MARKER"
else
  say "Interface de produção já compilada; pulando compilação."
fi


if [[ "${UMBREL_USE_REAL_BACKEND:-0}" == "1" ]]; then
  [[ -f "$ROOT/packages/umbreld/source/cli.ts" ]] || fail "Código original do Umbreld não encontrado."

  # The repository root lockfile is intentionally empty; install the backend
  # package from its own package.json rather than mistaking the UI's root
  # node_modules for a complete umbreld installation.
  if ! (cd "$ROOT/packages/umbreld" && node --input-type=module -e "import.meta.resolve('arg')" >/dev/null 2>&1); then
    say "Dependências do Umbreld ausentes/incompletas. Instalando packages/umbreld/package.json..."
    # npm 12 blocks Git dependencies by default. Umbreld pins upstream forks
    # by commit, so allow only Git dependencies declared in its package.json.
    # Rewrite public GitHub SSH remotes to HTTPS; no SSH key is required.
    GIT_CONFIG_COUNT=1 \
    GIT_CONFIG_KEY_0='url.https://github.com/.insteadOf' \
    GIT_CONFIG_VALUE_0='ssh://git@github.com/' \
      npm install --prefix "$ROOT/packages/umbreld" --allow-git=root || fail "A instalação das dependências do Umbreld falhou. Veja o próximo erro: ele poderá indicar uma dependência nativa ainda sem suporte no Android."
  fi

  (cd "$ROOT/packages/umbreld" && node --input-type=module -e "import.meta.resolve('arg')" >/dev/null 2>&1) || fail "O pacote 'arg' continua indisponível após a instalação. Verifique packages/umbreld/node_modules."
  say "Iniciando o backend ORIGINAL do Umbreld em modo Android..."
  # The mobile frontend runs as Vite on port 3000. Tell Umbreld to proxy
  # dashboard requests to it instead of looking for a bundled UI under
  # packages/umbreld/ui (the source UI lives in packages/ui).
  UMBREL_ANDROID_TERMUX=1 UMBREL_UI_PROXY="http://127.0.0.1:3000" npm run start --prefix "$ROOT/packages/umbreld" -- \
    --data-directory "${UMBREL_DATA_DIR:-$HOME/umbrel-data}" --port "$API_PORT" --log-level verbose &
  API_PID=$!
  READY=0
  # Umbreld pode levar mais de 20 segundos para inicializar o app store
  # (incluindo a atualização do catálogo remoto) antes de abrir o servidor HTTP.
  # Não confundir inicialização lenta com falha: aguardar até 120 segundos.
  for _ in {1..600}; do
    if curl -fsS "http://127.0.0.1:${API_PORT}/trpc/system.online" >/dev/null 2>&1; then READY=1; break; fi
    kill -0 "$API_PID" 2>/dev/null || fail "O Umbreld original encerrou durante a inicialização. Veja o erro acima."
    sleep 0.2
  done
  [[ "$READY" == "1" ]] || fail "O Umbreld original não respondeu em 127.0.0.1:${API_PORT} após 120 segundos."
  API_READY_URL="http://127.0.0.1:${API_PORT}/trpc/system.online"
  say "Backend original e tRPC respondendo."
else
  [[ -f "$ROOT/platforms/android-termux/backend/bootstrap.mjs" ]] || fail "Backend bootstrap não encontrado."
  UMBREL_API_PORT="$API_PORT" node "$ROOT/platforms/android-termux/backend/bootstrap.mjs" &
  API_PID=$!
  for _ in {1..30}; do
    if curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then break; fi
    sleep 0.2
  done
  curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null || fail "Backend bootstrap não iniciou."
  API_READY_URL="http://127.0.0.1:${API_PORT}/health"
  say "API bootstrap limitada ativa."
fi

cleanup() {
  if [[ -n "${API_PID:-}" ]]; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

for _ in {1..30}; do
  if curl -fsS "$API_READY_URL" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS "$API_READY_URL" >/dev/null || fail "A API não respondeu no endpoint de prontidão esperado: $API_READY_URL"

say "API ativa em 127.0.0.1:${API_PORT}."
say "Iniciando a interface de produção. Abra http://127.0.0.1:3000"
if [[ "${UMBREL_USE_REAL_BACKEND:-0}" != "1" ]]; then say "ATENÇÃO: bootstrap limitado; não implementa login, instalação de apps nem controles reais."; fi
UMBREL_TERMUX_UI=1 UMBREL_API_ORIGIN="http://127.0.0.1:${API_PORT}" npm run preview --prefix packages/ui -- --host 0.0.0.0 --port 3000 --strictPort
