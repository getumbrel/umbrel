#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
JOURNAL="$STATE/update-journal.env"
LOCK="$STATE/update.lock"

say(){ printf '[recovery] %s\n' "$*"; }
die(){ printf '[recovery][ERRO] %s\n' "$*" >&2; exit 1; }
if [[ -d "$LOCK" ]]; then
  LOCK_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [[ "$LOCK_PID" =~ ^[0-9]+$ ]] && kill -0 "$LOCK_PID" 2>/dev/null && [[ "$LOCK_PID" != "$PPID" ]]; then
    die "Há uma atualização ativa (PID $LOCK_PID); recuperação simultânea bloqueada."
  fi
fi
[[ -f "$JOURNAL" ]] || { say "Nenhuma atualização interrompida."; exit 0; }
get(){ sed -n "s/^$1=//p" "$JOURNAL" | head -n1; }
PHASE="$(get PHASE)"
BACKUP="$(get BACKUP)"
STAGE_DIR="$(get STAGE_DIR)"
if [[ "$PHASE" == "committed" ]]; then
  say "Atualização já confirmada; limpando journal concluído."
  rm -f "$JOURNAL"
  exit 0
fi
[[ -n "$BACKUP" && -d "$BACKUP" && -f "$BACKUP/SHA256SUMS" && -f "$BACKUP/manifest.txt" ]] || die "Backup não encontrado; journal preservado."
(cd "$BACKUP" && sha256sum -c SHA256SUMS >/dev/null) || die "Backup não passou na verificação; nenhum arquivo será restaurado."
EXPECTED_ROOT="$(sed -n 's/^umbrel_root=//p' "$BACKUP/manifest.txt" | head -n1)"
EXPECTED_MOBY="$(sed -n 's/^moby_root=//p' "$BACKUP/manifest.txt" | head -n1)"
[[ "$EXPECTED_ROOT" == "$ROOT" && "$EXPECTED_MOBY" == "$MOBY_ROOT" ]] || die "Backup pertence a outra instalação."
for archive in umbrel-repository.tar moby-repository.tar; do
  [[ -s "$BACKUP/$archive" ]] || die "Arquivo de código ausente: $archive"
done

safe_archive(){
  local archive="$1" expected="$2"
  tar -tf "$archive" | awk -v root="$expected" '
    $0 == root || index($0, root "/") == 1 {
      if ($0 ~ /(^|\/)\.\.(\/|$)/ || $0 ~ /^\//) exit 1
      next
    }
    { exit 1 }
  ' || die "Caminhos inesperados no arquivo $archive"
}
safe_archive "$BACKUP/umbrel-repository.tar" "$(basename "$ROOT")"
safe_archive "$BACKUP/moby-repository.tar" "$(basename "$MOBY_ROOT")"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_ROOT="$(mktemp -d "$(dirname "$ROOT")/.umbrel-recovery.XXXXXX")"
TMP_MOBY="$(mktemp -d "$(dirname "$MOBY_ROOT")/.moby-recovery.XXXXXX")"
cleanup(){ rm -rf "$TMP_ROOT" "$TMP_MOBY"; }
trap cleanup EXIT
tar -xpf "$BACKUP/umbrel-repository.tar" -C "$TMP_ROOT"
tar -xpf "$BACKUP/moby-repository.tar" -C "$TMP_MOBY"
[[ -f "$TMP_ROOT/$(basename "$ROOT")/platforms/android-termux/console.mjs" ]] || die "Código Umbrel do backup inválido."
[[ -d "$TMP_MOBY/$(basename "$MOBY_ROOT")" ]] || die "Diretório do motor no backup inválido."

say "Atualização interrompida na fase '$PHASE'. Restaurando o código anterior..."
if [[ -e "$ROOT" ]]; then mv "$ROOT" "${ROOT}.failed-$STAMP"; fi
mv "$TMP_ROOT/$(basename "$ROOT")" "$ROOT"
if [[ -e "$MOBY_ROOT" ]]; then mv "$MOBY_ROOT" "${MOBY_ROOT}.failed-$STAMP"; fi
mv "$TMP_MOBY/$(basename "$MOBY_ROOT")" "$MOBY_ROOT"

ENGINE_STATE="$(sed -n 's/^engine_present=//p' "$BACKUP/manifest.txt" | head -n1)"
mkdir -p "$MOBY_ROOT/dist"
if [[ "$ENGINE_STATE" == "true" ]]; then
  [[ -s "$BACKUP/termux-engine" ]] || die "Binário anterior do motor ausente."
  install -m 0755 "$BACKUP/termux-engine" "$MOBY_ROOT/dist/termux-engine"
elif [[ "$ENGINE_STATE" == "false" ]]; then
  rm -f "$MOBY_ROOT/dist/termux-engine"
else
  die "Estado do motor no backup inválido."
fi

if [[ -f "$BACKUP/deps-state.env" ]]; then
  UMBREL_DEPS="$(sed -n 's/^umbreld_node_modules=//p' "$BACKUP/deps-state.env" | head -n1)"
  UI_DEPS="$(sed -n 's/^ui_node_modules=//p' "$BACKUP/deps-state.env" | head -n1)"
  rm -rf "$ROOT/packages/umbreld/node_modules" "$ROOT/packages/ui/node_modules"
  if [[ "$UMBREL_DEPS" == "present" ]]; then
    [[ -s "$BACKUP/umbreld-node-modules.tar" ]] || die "Snapshot node_modules do Umbreld ausente."
    tar -xpf "$BACKUP/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld"
  elif [[ "$UMBREL_DEPS" != "absent" ]]; then die "Estado node_modules do Umbreld inválido."; fi
  if [[ "$UI_DEPS" == "present" ]]; then
    [[ -s "$BACKUP/ui-node-modules.tar" ]] || die "Snapshot node_modules da UI ausente."
    tar -xpf "$BACKUP/ui-node-modules.tar" -C "$ROOT/packages/ui"
  elif [[ "$UI_DEPS" != "absent" ]]; then die "Estado node_modules da UI inválido."; fi
fi

if [[ -n "$STAGE_DIR" && "$STAGE_DIR" == "$STATE/"* ]]; then rm -rf "$STAGE_DIR"; fi
say "Código, dependências aplicáveis e binário anteriores restaurados."
say "Dados persistentes e dados do motor não foram alterados."
rm -f "$JOURNAL"
