#!/data/data/com.termux/files/usr/bin/bash
# Recover an interrupted Umbrel Mobile update before another start/update.
set -Eeuo pipefail
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
JOURNAL="$STATE/update-journal.env"
say(){ printf '[recovery] %s\n' "$*"; }
die(){ printf '[recovery][ERRO] %s\n' "$*" >&2; exit 1; }
[[ -f "$JOURNAL" ]] || { say "Nenhuma atualização interrompida."; exit 0; }
get(){ sed -n "s/^$1=//p" "$JOURNAL" | head -n1; }
PHASE="$(get PHASE)"
OLD_UMBREL="$(get OLD_UMBREL)"
OLD_MOBY="$(get OLD_MOBY)"
[[ "$OLD_UMBREL" =~ ^[a-f0-9]{40}$ && "$OLD_MOBY" =~ ^[a-f0-9]{40}$ ]] || die "Journal inválido; preservado para inspeção: $JOURNAL"
if [[ "$PHASE" == "committed" ]]; then
  say "Atualização já estava confirmada; limpando journal concluído."
  rm -f "$JOURNAL"
  exit 0
fi
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || die "Repositórios não encontrados; journal preservado."
git -C "$ROOT" cat-file -e "$OLD_UMBREL^{commit}" 2>/dev/null || die "Commit anterior do Umbrel ausente; não é seguro continuar."
git -C "$MOBY_ROOT" cat-file -e "$OLD_MOBY^{commit}" 2>/dev/null || die "Commit anterior do Moby ausente; não é seguro continuar."
say "Atualização interrompida na fase '$PHASE'. Restaurando os commits anteriores..."
git -C "$ROOT" reset --hard "$OLD_UMBREL"
git -C "$MOBY_ROOT" reset --hard "$OLD_MOBY"
say "Código anterior restaurado. Os dados persistentes não foram alterados."
rm -f "$JOURNAL"
