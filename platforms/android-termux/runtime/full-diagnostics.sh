#!/data/data/com.termux/files/usr/bin/bash
# One-command diagnostic suite for Umbrel Android/Termux.
# Read-only apart from a temporary isolated runtime test and the report file.
set +e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
REPORT_DIR="${TMPDIR:-$HOME/.cache}/umbrel-android-diagnostics"
ANDROID_VERSION="${ANDROID_VERSION:-$(getprop ro.build.version.release 2>/dev/null || true)}"
mkdir -p "$REPORT_DIR"
REPORT="$REPORT_DIR/report-$(date +%Y%m%d-%H%M%S).txt"
WORK="$(mktemp -d)"
PASS=0
WARN=0
FAIL=0

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

{
  echo "UMBREL ANDROID / TERMUX — RELATÓRIO COMPLETO"
  echo "Gerado em: $(date -Iseconds 2>/dev/null || date)"
  echo "Repositório: $ROOT"
  echo "============================================================"
  echo
} > "$REPORT"

record() {
  local label="$1" status="$2" output="$3"
  {
    echo "[$status] $label"
    if [ -n "$output" ]; then printf '%s\n' "$output" | sed 's/^/    /'; fi
    echo
  } >> "$REPORT"
  case "$status" in
    OK) PASS=$((PASS+1));;
    AVISO) WARN=$((WARN+1));;
    FALHA) FAIL=$((FAIL+1));;
  esac
}

run_check() {
  local label="$1"; shift
  local output rc
  output="$("$@" 2>&1)"
  rc=$?
  if [ "$rc" -eq 0 ]; then record "$label" OK "$output"
  else record "$label" FALHA "exit=$rc"$'\n'"$output"
  fi
  return 0
}

{
  echo "1. DISPOSITIVO E AMBIENTE"
  echo "Termux PREFIX: ${PREFIX:-indisponível}"
  echo "Android: ${ANDROID_VERSION:-indisponível}"
  echo "Arquitetura uname: $(uname -m 2>&1)"
  echo "Arquitetura Node: $(node -p 'process.arch' 2>&1)"
  echo "Kernel: $(uname -sr 2>&1)"
  echo "Node: $(node --version 2>&1)"
  echo "npm: $(npm --version 2>&1)"
  echo "Git: $(git --version 2>&1)"
  echo "Espaço em disco:"
  df -h "$HOME" 2>&1
  echo
  echo "Memória (quando disponível):"
  (grep -E 'MemTotal|MemAvailable|SwapTotal|SwapFree' /proc/meminfo 2>/dev/null || echo "não disponível")
  echo
  echo "2. REPOSITÓRIO"
  git -C "$ROOT" status --short --branch 2>&1
  echo "HEAD: $(git -C "$ROOT" rev-parse --short HEAD 2>&1)"
  echo "Branch: $(git -C "$ROOT" branch --show-current 2>&1)"
  echo
} >> "$REPORT"

if [ "$(git -C "$ROOT" branch --show-current 2>/dev/null)" = "android-termux" ]; then
  record "Branch android-termux" OK "Branch correta."
else
  record "Branch android-termux" AVISO "O teste está sendo executado fora da branch android-termux."
fi

run_check "Sintaxe do runtime.mjs" node --check "$ROOT/platforms/android-termux/runtime/runtime.mjs"
run_check "Sintaxe do detector platform.mjs" node --check "$ROOT/platforms/android-termux/runtime/platform.mjs"
run_check "Sintaxe do instalador" bash -n "$ROOT/platforms/android-termux/install.sh"
run_check "Sintaxe do doctor" bash -n "$ROOT/platforms/android-termux/doctor.sh"
run_check "Diagnóstico oficial do projeto" bash "$ROOT/platforms/android-termux/doctor.sh"
run_check "Sintaxe do diagnóstico completo" bash -n "$ROOT/platforms/android-termux/runtime/full-diagnostics.sh"
run_check "JSON de exemplo" node -e "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'))" "$ROOT/platforms/android-termux/runtime/examples/hello.json"

PLATFORM_JSON="$(node "$ROOT/platforms/android-termux/runtime/platform.mjs" --json 2>&1)"
if [ $? -eq 0 ] && printf '%s' "$PLATFORM_JSON" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{JSON.parse(s);})" >/dev/null 2>&1; then
  record "Relatório de capacidades (JSON)" OK "$PLATFORM_JSON"
else
  record "Relatório de capacidades (JSON)" FALHA "$PLATFORM_JSON"
fi

{
  echo "3. CAPACIDADES DETECTADAS"
  command -v proot-distro 2>&1 || echo "proot-distro: não encontrado"
  command -v docker 2>&1 || echo "docker: não encontrado"
  command -v systemctl 2>&1 || echo "systemctl: não encontrado"
  command -v dbus-daemon 2>&1 || echo "dbus-daemon: não encontrado"
  command -v termux-clipboard-set 2>&1 || echo "termux-clipboard-set: não encontrado"
  echo
  echo "4. TESTE FUNCIONAL ISOLADO DO RUNTIME"
} >> "$REPORT"

TEST_HOME="$WORK/runtime-home"
mkdir -p "$TEST_HOME/services"
node - "$TEST_HOME/services/diagnostic.json" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
const spec = {
  command: process.execPath,
  args: ["-e", "setInterval(() => console.log('diagnostic heartbeat'), 300)"]
};
fs.writeFileSync(file, JSON.stringify(spec, null, 2));
NODE

if UMBREL_ANDROID_HOME="$TEST_HOME" node "$ROOT/platforms/android-termux/runtime/runtime.mjs" init >"$WORK/init.log" 2>&1; then
  record "Inicialização isolada" OK "$(cat "$WORK/init.log")"
else
  record "Inicialização isolada" FALHA "$(cat "$WORK/init.log")"
fi

if UMBREL_ANDROID_HOME="$TEST_HOME" node "$ROOT/platforms/android-termux/runtime/runtime.mjs" start diagnostic >"$WORK/start.log" 2>&1; then
  record "Iniciar processo de teste" OK "$(cat "$WORK/start.log")"
  sleep 1
  if UMBREL_ANDROID_HOME="$TEST_HOME" node "$ROOT/platforms/android-termux/runtime/runtime.mjs" status >"$WORK/status.log" 2>&1 && grep -q RUNNING "$WORK/status.log"; then
    record "Estado RUNNING" OK "$(cat "$WORK/status.log")"
  else
    record "Estado RUNNING" FALHA "$(cat "$WORK/status.log" 2>/dev/null)"
  fi
  if UMBREL_ANDROID_HOME="$TEST_HOME" node "$ROOT/platforms/android-termux/runtime/runtime.mjs" logs diagnostic >"$WORK/logs.log" 2>&1; then
    record "Leitura dos logs" OK "$(cat "$WORK/logs.log")"
  else
    record "Leitura dos logs" FALHA "$(cat "$WORK/logs.log")"
  fi
  if UMBREL_ANDROID_HOME="$TEST_HOME" node "$ROOT/platforms/android-termux/runtime/runtime.mjs" stop diagnostic >"$WORK/stop.log" 2>&1; then
    record "Encerrar processo de teste" OK "$(cat "$WORK/stop.log")"
  else
    record "Encerrar processo de teste" FALHA "$(cat "$WORK/stop.log")"
  fi
else
  record "Iniciar processo de teste" FALHA "$(cat "$WORK/start.log")"
fi

{
  echo "5. RESUMO"
  echo "Aprovados: $PASS"
  echo "Avisos:    $WARN"
  echo "Falhas:    $FAIL"
  echo
  echo "Observação: testes executados em diretório temporário isolado."
  echo "Nenhum container Docker foi criado. Este teste não prova compatibilidade total do Umbrel."
  echo "============================================================"
} >> "$REPORT"

cp "$REPORT" "$REPORT_DIR/latest.txt" 2>/dev/null
echo "Relatório salvo em: $REPORT"
echo

if command -v termux-clipboard-set >/dev/null 2>&1; then
  if termux-clipboard-set < "$REPORT" 2>/dev/null; then
    echo "RELATÓRIO COPIADO PARA A ÁREA DE TRANSFERÊNCIA."
  else
    echo "AVISO: não foi possível copiar automaticamente. O relatório será exibido abaixo."
    cat "$REPORT"
  fi
else
  echo "AVISO: termux-clipboard-set não encontrado (o app Termux:API pode ser necessário)."
  echo "O relatório será exibido abaixo para você copiar:"
  cat "$REPORT"
fi

echo
echo "Resultado: $PASS OK | $WARN avisos | $FAIL falhas"
echo "Se houver falhas, envie o relatório completo acima."
