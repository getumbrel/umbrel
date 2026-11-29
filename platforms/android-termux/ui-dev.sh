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

say "Preparando configuração TypeScript usada pelo código compartilhado..."
npm install --no-save --package-lock=false --ignore-scripts @tsconfig/node22@^22.0.0

API_PORT="${UMBREL_API_PORT:-3001}"
if [[ -f "$ROOT/platforms/android-termux/backend/bootstrap.mjs" ]]; then
  if curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then
    fail "A porta ${API_PORT} já está ocupada. Feche o outro processo antes de continuar."
  fi
  UMBREL_API_PORT="$API_PORT" node "$ROOT/platforms/android-termux/backend/bootstrap.mjs" &
  API_PID=$!
else
  fail "Backend bootstrap não encontrado."
fi

cleanup() {
  if [[ -n "${API_PID:-}" ]]; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

for _ in {1..30}; do
  if curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null || fail "Backend bootstrap não iniciou."

say "API bootstrap ativa em 127.0.0.1:${API_PORT}."
say "Iniciando a interface original. Abra http://127.0.0.1:3000"
say "ATENÇÃO: esta etapa remove os ECONNREFUSED dos quatro pedidos iniciais, mas NÃO implementa login, instalação de apps nem controles reais do sistema."
UMBREL_TERMUX_UI=1 UMBREL_API_ORIGIN="http://127.0.0.1:${API_PORT}" npm run dev --prefix packages/ui -- --host 0.0.0.0
