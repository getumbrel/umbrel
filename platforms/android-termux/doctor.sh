#!/data/data/com.termux/files/usr/bin/bash
set -u

PASS=0
WARN=0
FAIL=0

ok()   { printf '[OK]   %s\n' "$1"; PASS=$((PASS + 1)); }
warn() { printf '[AVISO] %s\n' "$1"; WARN=$((WARN + 1)); }
bad()  { printf '[FALHA] %s\n' "$1"; FAIL=$((FAIL + 1)); }

printf '\nUmbrelTermux - Diagnóstico do ambiente\n'
printf '%s\n' '======================================='

case "${PREFIX:-}" in
  /data/data/com.termux/files/usr|/data/user/0/com.termux/files/usr)
    ok "Termux nativo detectado"
    ;;
  *)
    bad "Não parece ser Termux nativo (PREFIX='${PREFIX:-não definido}'). Saia do proot/Ubuntu."
    ;;
esac

ARCH="$(uname -m 2>/dev/null || printf unknown)"
if [[ "$ARCH" == "aarch64" ]]; then
  ok "Arquitetura ARM64 (aarch64)"
else
  bad "Arquitetura '$ARCH'; esta versão inicial requer aarch64"
fi

for cmd in node npm git curl jq debugfs dd xorriso; do
  if command -v "$cmd" >/dev/null 2>&1; then
    VERSION="$("$cmd" --version 2>/dev/null | head -n 1 || true)"
    ok "$cmd encontrado ${VERSION:+($VERSION)}"
  else
    bad "$cmd não encontrado; execute install.sh"
  fi
done

if command -v getprop >/dev/null 2>&1; then
  ANDROID_VERSION="$(getprop ro.build.version.release 2>/dev/null || true)"
  [[ -n "$ANDROID_VERSION" ]] && ok "Android $ANDROID_VERSION" || warn "Não foi possível ler a versão do Android"
else
  warn "getprop não disponível; versão do Android não verificada"
fi

if command -v df >/dev/null 2>&1; then
  df -h "$HOME" 2>/dev/null | awk 'NR==1 || NR==2 {print "       " $0}'
else
  warn "df não disponível; espaço livre não verificado"
fi

printf '\nResumo: %s OK, %s avisos, %s falhas\n' "$PASS" "$WARN" "$FAIL"
if (( FAIL > 0 )); then
  printf 'O ambiente ainda não está pronto. Corrija as falhas acima.\n'
  exit 1
fi

printf 'Ambiente básico aprovado. Isso ainda não significa que o umbrelOS completo esteja funcional no Android.\n'
