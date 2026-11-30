#!/data/data/com.termux/files/usr/bin/bash
# Recover an interrupted Umbrel Mobile update before another start/update.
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
OLD_UMBREL="$(get OLD_UMBREL)"
OLD_MOBY="$(get OLD_MOBY)"
BACKUP="$(get BACKUP)"
[[ "$OLD_UMBREL" =~ ^[a-f0-9]{40}$ && "$OLD_MOBY" =~ ^[a-f0-9]{40}$ ]] || die "Journal inválido; preservado para inspeção: $JOURNAL"
if [[ "$PHASE" == "committed" ]]; then
  say "Atualização já estava confirmada; limpando journal concluído."
  rm -f "$JOURNAL"
  exit 0
fi
[[ -d "$ROOT/.git" && -d "$MOBY_ROOT/.git" ]] || die "Repositórios não encontrados; journal preservado."
if [[ -n "$BACKUP" && -d "$BACKUP" && -f "$BACKUP/SHA256SUMS" ]]; then
  (cd "$BACKUP" && sha256sum -c SHA256SUMS >/dev/null) || die "Backup não passou na verificação; journal preservado."
  git -C "$ROOT" cat-file -e "$OLD_UMBREL^{commit}" 2>/dev/null || git -C "$ROOT" fetch "$BACKUP/umbrel.bundle" "$OLD_UMBREL"
  git -C "$MOBY_ROOT" cat-file -e "$OLD_MOBY^{commit}" 2>/dev/null || git -C "$MOBY_ROOT" fetch "$BACKUP/moby.bundle" "$OLD_MOBY"
fi
git -C "$ROOT" cat-file -e "$OLD_UMBREL^{commit}" 2>/dev/null || die "Commit anterior do Umbrel ausente; backup indisponível."
git -C "$MOBY_ROOT" cat-file -e "$OLD_MOBY^{commit}" 2>/dev/null || die "Commit anterior do Moby ausente; backup indisponível."
say "Atualização interrompida na fase '$PHASE'. Restaurando os commits anteriores..."
git -C "$ROOT" reset --hard "$OLD_UMBREL"
git -C "$MOBY_ROOT" reset --hard "$OLD_MOBY"
say "Código anterior restaurado. Os dados persistentes não foram alterados."
rm -f "$JOURNAL"
