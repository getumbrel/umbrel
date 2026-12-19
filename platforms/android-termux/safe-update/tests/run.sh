#!/usr/bin/env bash
# Offline tests (Linux host, no phone, no network). Real ssh-keygen signatures, real tar, real symlinks.
set -u
SU="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME"
export UMBREL_ANDROID_ROOT="$HOME/umbrel-android" UMBREL_DATA_DIR="$HOME/umbrel-data"
export UA_ALLOWED_SIGNERS="$T/key.allowed_signers"
KEY="$T/key"; ROOT="$UMBREL_ANDROID_ROOT"; DATA="$UMBREL_DATA_DIR"
pass=0; failn=0
ok()   { pass=$((pass+1)); echo "PASSOU   $1"; }
bad()  { failn=$((failn+1)); echo "FALHOU   $1"; }
expect_ok()   { local n="$1"; shift; if "$@" >"$T/out" 2>&1; then ok "$n"; else bad "$n"; sed 's/^/    /' "$T/out" | head -5; fi; }
expect_fail() { local n="$1"; shift; if "$@" >"$T/out" 2>&1; then bad "$n (deveria falhar)"; else ok "$n"; fi; }
expect_fail_msg() { # name regex cmd... : must fail AND say the right thing
  local n="$1" re="$2"; shift 2
  if "$@" >"$T/out" 2>&1; then bad "$n (deveria falhar)"
  elif grep -qE "$re" "$T/out"; then ok "$n"
  else bad "$n (falhou por outro motivo)"; sed 's/^/    /' "$T/out" | head -4; fi
}
sumdata() { (cd "$DATA" && find . -type f -exec sha256sum {} + | sort | sha256sum); }

bash "$SU/make-signing-key.sh" "$KEY" >/dev/null
bash "$SU/make-signing-key.sh" "$T/otherkey" >/dev/null
mkdir -p "$DATA/apps/x"; echo "banco-do-usuario" > "$DATA/apps/x/db"; echo cfg > "$DATA/umbrel.yaml"
BEFORE="$(sumdata)"

mkrel() { # build dir [content] [key]
  local src="$T/src-$1"; mkdir -p "$src"; echo "${3:-v$1}" > "$src/payload"
  bash "$SU/sign-release.sh" "${4:-$KEY}" "$1" "$2" "$src" >/dev/null
}
U() { local d="$1"; shift; UA_LOCAL_RELEASE_DIR="$d" bash "$SU/umbrel-update" "$@"; }
cur() { cat "$ROOT/current/payload" 2>/dev/null; }

echo "== assinatura e instalação"
mkrel 1 "$T/r1"; mkrel 2 "$T/r2"
expect_ok   "check: versão assinada aparece como aprovada" U "$T/r1" check
expect_ok   "install build 1" U "$T/r1" install
[[ "$(cur)" == "v1" ]] && ok "current aponta para a versão 1" || bad "current aponta para a versão 1"
[[ "$(sumdata)" == "$BEFORE" ]] && ok "dados idênticos após instalar" || bad "dados idênticos após instalar"
ls "$ROOT"/backups/data-*.tar.gz >/dev/null 2>&1 && ok "backup criado antes de trocar" || bad "backup criado antes de trocar"
expect_ok   "install build 2" U "$T/r2" install
[[ "$(cur)" == "v2" && "$(cat "$ROOT/previous/payload")" == "v1" ]] && ok "previous guarda a versão anterior" || bad "previous guarda a versão anterior"
expect_ok   "downgrade (build 1) é recusado sem erro e sem trocar" U "$T/r1" install
[[ "$(cur)" == "v2" ]] && ok "continua na versão 2" || bad "continua na versão 2"

echo "== adulteração"
mkrel 3 "$T/r3"; cp -r "$T/r3" "$T/r3t"; printf 'x' >> "$T/r3t"/umbrel-android-*.tar.gz
expect_fail_msg "tarball adulterado é recusado (SHA-256)" "SHA-256" U "$T/r3t" install
cp -r "$T/r3" "$T/r3m"; sed -i 's/^build=3$/build=99/' "$T/r3m/release.txt"
expect_fail_msg "release.txt adulterado é recusado (assinatura)" "ASSINATURA INV" U "$T/r3m" install
mkrel 4 "$T/r4x" v4 "$T/otherkey"
expect_fail_msg "assinatura de OUTRA chave é recusada" "ASSINATURA INV" U "$T/r4x" install
cp -r "$T/r3" "$T/r3s"; rm "$T/r3s/release.txt.sig"
expect_fail_msg "release sem assinatura é recusado" "release.txt.sig" U "$T/r3s" install
cp "$UA_ALLOWED_SIGNERS" "$T/good_signers"; : > "$UA_ALLOWED_SIGNERS"
expect_fail_msg "sem chave pública configurada: tudo recusado" "ASSINATURA INV" U "$T/r3" install
cp "$T/good_signers" "$UA_ALLOWED_SIGNERS"
[[ "$(cur)" == "v2" ]] && ok "nada mudou depois das tentativas ruins" || bad "nada mudou depois das tentativas ruins"
[[ "$(sumdata)" == "$BEFORE" ]] && ok "dados idênticos depois das tentativas ruins" || bad "dados idênticos depois das tentativas ruins"

echo "== pacote malicioso (assinado, mas com caminhos perigosos)"
evil() { # name python-snippet
  local d="$T/$1"; mkdir -p "$d"
  python3 - "$d" "$2" <<'PY'
import sys, tarfile, io, os
d, mode = sys.argv[1], sys.argv[2]
with tarfile.open(os.path.join(d, "umbrel-android-evil.tar.gz"), "w:gz") as t:
    def add(name, data=b"x"):
        i = tarfile.TarInfo(name); i.size = len(data); t.addfile(i, io.BytesIO(data))
    add("BUILD", b"5\n")
    if mode == "traversal": add("../evil", b"pwned")
    if mode == "absolute":  add("/tmp/evil-abs", b"pwned")
    if mode == "symlink":
        i = tarfile.TarInfo("lnk"); i.type = tarfile.SYMTYPE; i.linkname = "/etc/passwd"; t.addfile(i)
    if mode == "symlink-dotdot":
        i = tarfile.TarInfo("lnk"); i.type = tarfile.SYMTYPE; i.linkname = "../../x"; t.addfile(i)
PY
  local sha; sha="$(sha256sum "$d"/umbrel-android-evil.tar.gz | cut -d' ' -f1)"
  printf 'build=5\nversion=2026.01.01.5\ncommit=none\nfile=umbrel-android-evil.tar.gz\nsha256=%s\n' "$sha" > "$d/release.txt"
  ssh-keygen -Y sign -f "$KEY" -n umbrel-android-release "$d/release.txt" >/dev/null
}
for m in traversal absolute symlink symlink-dotdot; do
  evil "ev-$m" "$m"
  expect_fail_msg "recusa pacote com $m" "perigosos" U "$T/ev-$m" install
done
[[ ! -e "$ROOT/evil" && ! -e "$HOME/evil" && ! -e /tmp/evil-abs ]] && ok "nada foi escrito fora da pasta da versão" || bad "nada foi escrito fora da pasta da versão"

echo "== pastas protegidas"
G() { bash -c 'source "$1"; shift; ua_rm "$@"' _ "$SU/lib.sh" "$@"; }
mkdir -p "$ROOT/releases/lixo"; ln -s "$DATA" "$ROOT/releases/atalho"
expect_fail "ua_rm recusa a pasta de dados" G "$DATA"
expect_fail "ua_rm recusa arquivo dentro dos dados" G "$DATA/apps/x/db"
expect_fail "ua_rm recusa a pasta de backups" G "$ROOT/backups"
expect_fail "ua_rm recusa a pasta pai (a casa)" G "$HOME"
expect_fail "ua_rm recusa a raiz do Umbrel (contém protegidos)" G "$ROOT"
expect_fail "ua_rm recusa atalho (symlink) que aponta para os dados" G "$ROOT/releases/atalho"
expect_fail "ua_rm recusa /" G /
expect_fail "ua_rm recusa casa mesmo com override" env UA_ALLOW_PROTECTED_DELETE=1 bash -c 'source "$1"; ua_rm "$HOME"' _ "$SU/lib.sh"
expect_ok   "ua_rm apaga pasta comum de release" G "$ROOT/releases/lixo"
[[ "$(sumdata)" == "$BEFORE" && -d "$ROOT/backups" ]] && ok "dados e backups continuam intactos" || bad "dados e backups continuam intactos"
rm -f "$ROOT/releases/atalho"
expect_fail_msg "desinstalar exige terminal interativo" "terminal" bash "$SU/umbrel-uninstall"
[[ "$(sumdata)" == "$BEFORE" ]] && ok "dados intactos após tentativa de desinstalar" || bad "dados intactos após tentativa de desinstalar"

echo "== atualização com falha volta sozinha"
mkrel 6 "$T/r6"
expect_fail_msg "versão que não fica saudável é revertida" "revertida automaticamente" env UA_RESTART_CMD=true UA_HEALTH_CMD=false bash -c 'UA_LOCAL_RELEASE_DIR="$1" bash "$2/umbrel-update" install' _ "$T/r6" "$SU"
[[ "$(cur)" == "v2" ]] && ok "voltou para a versão 2 sozinho" || bad "voltou para a versão 2 sozinho (atual: $(cur))"
[[ "$(sumdata)" == "$BEFORE" ]] && ok "dados idênticos após rollback automático" || bad "dados idênticos após rollback automático"
mkdir -p "$ROOT/releases/.staging-7"; echo lixo > "$ROOT/releases/.staging-7/x"; mkrel 7 "$T/r7"
expect_ok   "instala mesmo com sobra de atualização interrompida" env UA_RESTART_CMD=true UA_HEALTH_CMD=true bash -c 'UA_LOCAL_RELEASE_DIR="$1" bash "$2/umbrel-update" install' _ "$T/r7" "$SU"
[[ "$(cur)" == "v7" ]] && ok "versão 7 saudável ficou ativa" || bad "versão 7 saudável ficou ativa"
expect_ok   "rollback manual" bash "$SU/umbrel-update" rollback
[[ "$(sumdata)" == "$BEFORE" ]] && ok "dados idênticos no final de tudo" || bad "dados idênticos no final de tudo"

echo "== trava contra duas atualizações ao mesmo tempo"
sleep 30 & SP=$!
mkdir -p "$ROOT/.update.lock.d"; echo "$SP" > "$ROOT/.update.lock.d/pid"
expect_fail_msg "recusa segunda atualização simultânea" "em andamento" bash "$SU/umbrel-update" status
kill "$SP" 2>/dev/null; wait "$SP" 2>/dev/null
expect_ok "trava velha (processo morto) é limpa sozinha" bash "$SU/umbrel-update" status
[[ ! -e "$ROOT/.update.lock.d" ]] && ok "trava removida ao terminar" || bad "trava removida ao terminar"

echo; echo "resultado: $pass passaram, $failn falharam"; exit $(( failn > 0 ))
