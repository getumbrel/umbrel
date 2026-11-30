#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ROOT="\${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="\${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
STATE="\${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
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
OLD_UMBREL="$(get OLD_UMBREL)"
OLD_MOBY="$(get OLD_MOBY)"
BACKUP="$(get BACKUP)"
[[ "$OLD_UMBREL" =~ ^[a-f0-9]{40}$ && "$OLD_MOBY" =~ ^[a-f0-9]{40}$ ]] || die "Journal inválido; preservado para inspeção: $JOURNAL"
if [[ "$PHASE" == "committed" ]]; then
  say "Atualização já confirmada; limpando journal concluído."
  rm -f "$JOURNAL"
  exit 0
fi
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || die "Repositórios não encontrados; journal preservado."
[[ -n "$BACKUP" && -d "$BACKUP" && -f "$BACKUP/SHA256SUMS" ]] || die "Backup não encontrado; journal preservado."
(cd "$BACKUP" && sha256sum -c SHA256SUMS >/dev/null) || die "Backup não passou na verificação; nenhum arquivo será restaurado."
git -C "$ROOT" cat-file -e "$OLD_UMBREL^{commit}" 2>/dev/null || git -C "$ROOT" fetch "$BACKUP/umbrel.bundle" "$OLD_UMBREL"
git -C "$MOBY_ROOT" cat-file -e "$OLD_MOBY^{commit}" 2>/dev/null || git -C "$MOBY_ROOT" fetch "$BACKUP/moby.bundle" "$OLD_MOBY"
git -C "$ROOT" cat-file -e "$OLD_UMBREL^{commit}" 2>/dev/null || die "Commit anterior do Umbrel ausente no backup."
git -C "$MOBY_ROOT" cat-file -e "$OLD_MOBY^{commit}" 2>/dev/null || die "Commit anterior do Moby ausente no backup."
say "Atualização interrompida na fase '$PHASE'. Restaurando código anterior..."
git -C "$ROOT" reset --hard "$OLD_UMBREL"
git -C "$MOBY_ROOT" reset --hard "$OLD_MOBY"

if [[ "$PHASE" == "dependencies-changing" ]]; then
  [[ -f "$BACKUP/deps-state.env" ]] || die "Snapshot de dependências ausente; journal preservado."
  UMBREL_DEPS="$(sed -n 's/^umbreld_node_modules=//p' "$BACKUP/deps-state.env" | head -n1)"
  UI_DEPS="$(sed -n 's/^ui_node_modules=//p' "$BACKUP/deps-state.env" | head -n1)"
  rm -rf "$ROOT/packages/umbreld/node_modules" "$ROOT/packages/ui/node_modules"
  if [[ "$UMBREL_DEPS" == "present" ]]; then
    tar -tf "$BACKUP/umbreld-node-modules.tar" >/dev/null
    tar -xpf "$BACKUP/umbreld-node-modules.tar" -C "$ROOT/packages/umbreld"
  elif [[ "$UMBREL_DEPS" != "absent" ]]; then die "Estado node_modules do Umbreld inválido."; fi
  if [[ "$UI_DEPS" == "present" ]]; then
    tar -tf "$BACKUP/ui-node-modules.tar" >/dev/null
    tar -xpf "$BACKUP/ui-node-modules.tar" -C "$ROOT/packages/ui"
  elif [[ "$UI_DEPS" != "absent" ]]; then die "Estado node_modules da UI inválido."; fi
  say "Dependências anteriores restauradas."
fi
ENGINE_STATE="$(sed -n 's/^engine_present=//p' "$BACKUP/manifest.txt" | head -n1)"
mkdir -p "$MOBY_ROOT/dist"
if [[ "$ENGINE_STATE" == "true" ]]; then
  cp -p "$BACKUP/termux-engine" "$MOBY_ROOT/dist/termux-engine"
elif [[ "$ENGINE_STATE" == "false" ]]; then
  rm -f "$MOBY_ROOT/dist/termux-engine"
else
  die "Estado do motor no backup inválido."
fi
say "Código, dependências aplicáveis e motor anterior restaurados."
say "Os dados persistentes do Umbrel não foram alterados."
rm -f "$JOURNAL"
