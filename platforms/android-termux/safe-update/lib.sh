#!/usr/bin/env bash
# Shared helpers for the signed-update system. Source it; do not run it.
# Layout:  $UA_ROOT/releases/<version>  $UA_ROOT/current -> release
#          $UA_ROOT/previous            $UA_ROOT/backups   (protected)
# Update code NEVER writes to $UA_DATA; it only reads it for backups.

UA_ROOT="${UMBREL_ANDROID_ROOT:-$HOME/umbrel-android}"
UA_DATA="${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
UA_RELEASES="$UA_ROOT/releases"
UA_CURRENT="$UA_ROOT/current"
UA_PREVIOUS="$UA_ROOT/previous"
UA_BACKUPS="$UA_ROOT/backups"
UA_REPO="${UA_REPO:-brawlstarsarthurgg415-byte/umbrel-on-android}"
UA_NAMESPACE="umbrel-android-release"
UA_SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UA_ALLOWED_SIGNERS="${UA_ALLOWED_SIGNERS:-$UA_SELF_DIR/allowed_signers}"

say() { printf '%s\n' "$*"; }
die() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- protection
ua_protected_paths() { printf '%s\n' "$UA_DATA" "$UA_BACKUPS" "$UA_ROOT/keys"; }
ua_resolve() { realpath -m -- "$1"; }

# 0 = the path is, contains, or lies inside a protected path (symlinks resolved)
ua_is_protected() {
  local t p
  t="$(ua_resolve "$1")" || return 0
  while IFS= read -r p; do
    p="$(ua_resolve "$p")"
    [[ "$t" == "$p" || "$t" == "$p"/* || "$p" == "$t"/* ]] && return 0
  done < <(ua_protected_paths)
  return 1
}

# The only way update code may delete things. "/" and $HOME are never deletable.
ua_rm() {
  local p t
  for p in "$@"; do
    t="$(ua_resolve "$p")"
    if [[ "$t" == "/" || "$t" == "$(ua_resolve "$HOME")" ]]; then
      echo "BLOQUEADO: nunca apago '$t'" >&2; return 1
    fi
    if ua_is_protected "$p" && [[ "${UA_ALLOW_PROTECTED_DELETE:-}" != "1" ]]; then
      echo "BLOQUEADO: caminho protegido: $p" >&2; return 1
    fi
    rm -rf -- "$p"
  done
}

# -------------------------------------------------------------- verification
ua_signers_ok() { [[ -s "$UA_ALLOWED_SIGNERS" ]] && grep -qvE '^[[:space:]]*(#|$)' "$UA_ALLOWED_SIGNERS"; }

ua_verify_signature() { # file signature
  ua_signers_ok || { echo "chave pública de atualização não configurada: $UA_ALLOWED_SIGNERS" >&2; return 1; }
  ssh-keygen -Y verify -f "$UA_ALLOWED_SIGNERS" -I "$UA_NAMESPACE" -n "$UA_NAMESPACE" -s "$2" < "$1" >/dev/null 2>&1
}

ua_meta() { # key file -> value (strict charset), fails when missing
  local v
  v="$(sed -n "s/^$1=\([A-Za-z0-9._-]*\)$/\1/p" "$2" | head -n1)"
  [[ -n "$v" ]] || return 1
  printf '%s' "$v"
}

# rejects absolute paths, "..", hard links and links that point outside
ua_check_tar() {
  local l
  while IFS= read -r l; do
    case "$l" in /*|..|../*|*/../*|*/..) return 1 ;; esac
  done < <(tar -tzf "$1") || return 1
  tar -tvzf "$1" | awk '
    substr($1,1,1)=="h" { bad=1 }
    substr($1,1,1)=="l" { i=index($0," -> "); t=substr($0,i+4)
      if (t ~ /^\// || t ~ /(^|\/)\.\.(\/|$)/) bad=1 }
    END { exit bad }'
}

ua_current_build() { [[ -f "$UA_CURRENT/BUILD" ]] && tr -cd '0-9' < "$UA_CURRENT/BUILD" || printf 0; }

# -------------------------------------------------------------------- backup
ua_backup_data() {
  [[ -d "$UA_DATA" ]] || { say "sem pasta de dados ainda: nada para salvar"; return 0; }
  mkdir -p "$UA_BACKUPS"
  local mb out rc=0
  mb="$(du -sm "$UA_DATA" | cut -f1)"
  out="$UA_BACKUPS/data-$(date +%Y%m%d-%H%M%S).tar.gz"
  if (( mb <= ${UA_BACKUP_MAX_MB:-300} )); then
    tar -czf "$out" -C "$(dirname "$UA_DATA")" "$(basename "$UA_DATA")" || rc=$?
  else
    say "AVISO: dados grandes (${mb} MB): backup parcial, só arquivos pequenos"
    ( cd "$(dirname "$UA_DATA")" && find "$(basename "$UA_DATA")" -type f -size -20M -print0 \
        | tar -czf "$out" --null -T - ) || rc=$?
  fi
  (( rc <= 1 )) || { rm -f -- "$out"; die "backup falhou; atualização cancelada"; }  # tar exit 1 = file changed while reading
  chmod a-w "$out"
  say "backup salvo: $out"
  ua_prune_backups
}

ua_prune_backups() { # keep the newest N of OUR backup files only
  local f n=0
  while IFS= read -r f; do
    n=$((n + 1))
    if (( n > ${UA_KEEP_BACKUPS:-3} )); then chmod u+w "$f"; rm -f -- "$f"; fi
  done < <(ls -1t "$UA_BACKUPS"/data-*.tar.gz 2>/dev/null)
}

# ------------------------------------------------------------------- switch
ua_switch() { # release_dir ; atomic, remembers the old one as "previous"
  local rel="$1" old=""
  [[ -L "$UA_CURRENT" ]] && old="$(readlink "$UA_CURRENT")"
  if [[ -n "$old" ]]; then
    ln -sfn "$old" "$UA_PREVIOUS.new" && mv -T "$UA_PREVIOUS.new" "$UA_PREVIOUS"
  fi
  ln -sfn "$rel" "$UA_CURRENT.new" && mv -T "$UA_CURRENT.new" "$UA_CURRENT"
}

ua_prune_releases() { # keep current, previous and the 2 newest others
  local keep d n=0
  keep="$(readlink "$UA_CURRENT" 2>/dev/null || true) $(readlink "$UA_PREVIOUS" 2>/dev/null || true)"
  while IFS= read -r d; do
    [[ " $keep " == *" $d "* ]] && continue
    n=$((n + 1))
    if (( n > 2 )); then ua_rm "$d"; fi
  done < <(ls -1dt "$UA_RELEASES"/*/ 2>/dev/null | sed 's#/$##')
}
