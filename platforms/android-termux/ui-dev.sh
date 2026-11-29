#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

say() { printf '\n[Umbrel UI] %s\n' "$*"; }
fail() { printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }

[[ "${PREFIX:-}" == *com.termux* ]] || fail "Execute no Termux nativo, não dentro do Ubuntu/PRoot."
command -v node >/dev/null 2>&1 || fail "Node.js não instalado. Execute platforms/android-termux/install.sh."
command -v npm >/dev/null 2>&1 || fail "npm não encontrado."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22 || (a===22 && b>=13) ? 0 : 1)' || fail "A UI exige Node.js >= 22.13.0. Atualize o Node pelo pkg."

if [[ ! -d packages/ui/node_modules ]]; then
  say "Instalando dependências da interface (pode demorar e usar bastante armazenamento)..."
  npm ci --prefix packages/ui
fi

say "Preparando configuração TypeScript usada pelo código compartilhado do backend..."
npm install --no-save --package-lock=false --ignore-scripts @tsconfig/node22@^22.0.0

say "Iniciando a interface original do Umbrel."
say "Abra no próprio celular: http://127.0.0.1:3000"
say "Proxy tRPC: ${UMBREL_API_ORIGIN:-http://127.0.0.1:3001}"
say "IMPORTANTE: sem o backend compatível na porta 3001, a página pode abrir mas mostrará falha de conexão e não terá funções operacionais."
UMBREL_TERMUX_UI=1 exec npm run dev --prefix packages/ui -- --host 0.0.0.0
