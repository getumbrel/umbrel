#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

OWNER="brawlstarsarthurgg415-byte"
REPO="umbrel-on-android"
UMBREL_BRANCH="${UMBREL_BRANCH:-android-termux}"
MOBY_BRANCH="android-termux"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
ENGINE_ROOT="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
ENGINE_ADDR="127.0.0.1:2375"
ENGINE_PID=""
TMP=""

say(){ printf '\n[Umbrel Mobile] %s\n' "$*"; }
fail(){ printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }
cleanup(){
  if [[ -n "${ENGINE_PID:-}" ]]; then
    kill "$ENGINE_PID" 2>/dev/null || true
    wait "$ENGINE_PID" 2>/dev/null || true
  fi
  [[ -z "${TMP:-}" ]] || rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

case "${PREFIX:-}" in
  *com.termux*) ;;
  *) fail "Execute no Termux nativo do Android, não no Ubuntu/PRoot." ;;
esac
[[ "$(uname -m)" == "aarch64" ]] || fail "Esta versão requer Android ARM64 (aarch64)."
command -v pkg >/dev/null 2>&1 || fail "Gerenciador pkg do Termux não encontrado."
[[ "$ROOT" != "$HOME" && "$MOBY_ROOT" != "$HOME" && "$ROOT" != "$MOBY_ROOT" ]] || fail "Diretórios de instalação inválidos."
[[ ! -e "$ROOT" ]] || fail "A pasta $ROOT já existe. Não vou sobrescrever arquivos existentes."
[[ ! -e "$MOBY_ROOT" ]] || fail "A pasta $MOBY_ROOT já existe. Não vou sobrescrever dados existentes."

say "Instalando somente as ferramentas necessárias para baixar e verificar o pacote..."
pkg update -y
pkg install -y curl jq openssl-tool coreutils tar git

TMP="$(mktemp -d)"
API="https://api.github.com/repos/$OWNER/$REPO/releases?per_page=100"
say "Consultando o servidor de pacotes do GitHub (sem clonar repositórios)..."
curl -fsSL --retry 2 -H "Accept: application/vnd.github+json" "$API" -o "$TMP/releases.json"
jq -e 'type == "array"' "$TMP/releases.json" >/dev/null || fail "Resposta inválida do servidor de pacotes."

# Chave pública Ed25519 fixada no instalador bootstrap. Não confiamos em uma
# chave pública baixada junto do pacote que ela própria deveria autenticar.
cat > "$TMP/update-signing-public.pem" <<'PUBLIC_KEY'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2899b7n5ZbJfToYn6O5t34xSgXBveWNs9f6r5RjHiys=
-----END PUBLIC KEY-----
PUBLIC_KEY

asset_url(){
  local release_file="$1" asset_name="$2" url
  url="$(jq -r --arg name "$asset_name" '[.assets[] | select(.name == $name) | .browser_download_url][0] // empty' "$release_file")"
  [[ "$url" == "https://github.com/$OWNER/$REPO/releases/download/"* ]] || return 1
  printf '%s' "$url"
}
download_asset(){
  local release_file="$1" asset_name="$2" output="$3" url
  url="$(asset_url "$release_file" "$asset_name")"
  [[ -n "$url" ]] || return 1
  curl -fsSL --retry 2 "$url" -o "$output"
}
SELECTED=""
while IFS= read -r RELEASE_JSON; do
  [[ -n "$RELEASE_JSON" ]] || continue
  TAG="$(jq -r '.tag_name' <<<"$RELEASE_JSON")"
  [[ "$TAG" =~ ^android-termux-package-[A-Za-z0-9._-]+$ ]] || continue
  CANDIDATE="$TMP/$TAG"
  mkdir -p "$CANDIDATE"
  printf '%s\n' "$RELEASE_JSON" > "$CANDIDATE/release.json"
  say "Verificando pacote publicado: $TAG"
  if ! download_asset "$CANDIDATE/release.json" manifest.json "$CANDIDATE/manifest.json" ||
     ! download_asset "$CANDIDATE/release.json" manifest.sig "$CANDIDATE/manifest.sig"; then
    say "Pacote sem manifesto completo; procurando a publicação anterior."
    continue
  fi
  if ! openssl pkeyutl -verify -pubin -inkey "$TMP/update-signing-public.pem" -rawin \
      -in "$CANDIDATE/manifest.json" -sigfile "$CANDIDATE/manifest.sig" >/dev/null 2>&1; then
    say "Assinatura inválida; pacote ignorado."
    continue
  fi
  if jq -e \
      --arg branch "$UMBREL_BRANCH" \
      --arg owner "$OWNER" \
      --arg repo "$REPO" \
      '(
        .schemaVersion == 1 and
        .signatureAlgorithm == "Ed25519" and
        .platform == "android-termux-aarch64" and
        .branches.umbrel == $branch and
        .branches.moby == "android-termux" and
        .repositories.umbrel == ($owner + "/" + $repo) and
        .repositories.moby == ($owner + "/moby-for-umbrel-on-android") and
        (.umbrelCommit | type == "string" and test("^[a-f0-9]{40}$")) and
        (.mobyCommit | type == "string" and test("^[a-f0-9]{40}$")) and
        (.branchManifestCommit | type == "string" and test("^[a-f0-9]{40}$")) and
        (.releaseCounter | type == "number" and . > 0 and floor == . and . <= 2147483647) and
        (.releaseAttempt | type == "number" and . > 0 and floor == . and . <= 100) and
        (.justification | type == "string" and length >= 20) and
        (.issuedBy | type == "string" and length > 0) and
        (.issuedAt | type == "string" and length > 0) and
        (.workflowRun | type == "string" and startswith("https://github.com/")) and
        (.protectedPaths | type == "array") and
        (.files["umbrel-android-termux.tar.gz"] | type == "string" and test("^[a-f0-9]{64}$")) and
        (.files["termux-engine-android-arm64"] | type == "string" and test("^[a-f0-9]{64}$")) and
        (.tests | type == "array")
      ) and
      (
        (.tests | map(select(.status == "success") | .name)) as $passed |
        ["umbreld-typecheck", "runtime-tests", "backup-recovery", "signed-update-verification", "ui-typecheck", "ui-build", "moby-engine-tests", "moby-engine-android-build"] as $required |
        all($required[]; . as $name | $passed | index($name) != null)
      )' \
      "$CANDIDATE/manifest.json" >/dev/null; then
    SELECTED="$CANDIDATE"
    break
  fi
  say "Pacote assinado para outra branch ou plataforma; procurando o pacote correto."
done < <(jq -c '.[] | select(.draft == false and .prerelease == false and (.tag_name | startswith("android-termux-package-")))' "$TMP/releases.json")

[[ -n "$SELECTED" ]] || fail "Nenhum pacote assinado válido foi encontrado para a branch $UMBREL_BRANCH. Não vou instalar código sem assinatura."

say "Baixando o código-fonte completo da versão selecionada e o motor ARM64 já compilado..."
download_asset "$SELECTED/release.json" umbrel-android-termux.tar.gz "$SELECTED/umbrel-android-termux.tar.gz" || fail "Arquivo do Umbrel ausente na publicação."
download_asset "$SELECTED/release.json" termux-engine-android-arm64 "$SELECTED/termux-engine-android-arm64" || fail "Binário ARM64 ausente na publicação."
download_asset "$SELECTED/release.json" SHA256SUMS "$SELECTED/SHA256SUMS" || fail "Lista de checksums ausente na publicação."

(
  cd "$SELECTED"
  sha256sum -c SHA256SUMS
) || fail "O checksum SHA-256 do pacote não confere."
EXPECTED_UMBREL="$(jq -r '.files["umbrel-android-termux.tar.gz"]' "$SELECTED/manifest.json")"
EXPECTED_ENGINE="$(jq -r '.files["termux-engine-android-arm64"]' "$SELECTED/manifest.json")"
ACTUAL_UMBREL="$(sha256sum "$SELECTED/umbrel-android-termux.tar.gz" | awk '{print $1}')"
ACTUAL_ENGINE="$(sha256sum "$SELECTED/termux-engine-android-arm64" | awk '{print $1}')"
[[ "$ACTUAL_UMBREL" == "$EXPECTED_UMBREL" && "$ACTUAL_ENGINE" == "$EXPECTED_ENGINE" ]] || fail "Os arquivos não correspondem ao manifesto assinado."

say "Conferindo os caminhos do arquivo antes de extrair..."
while IFS= read -r ENTRY; do
  case "$ENTRY" in
    umbrel/*) ;;
    *) fail "O pacote contém um caminho inesperado: $ENTRY" ;;
  esac
  [[ "$ENTRY" != /* && "$ENTRY" != *"/../"* && "$ENTRY" != "../"* && "$ENTRY" != *"/.." ]] || fail "Caminho inseguro detectado no pacote."
done < <(tar -tzf "$SELECTED/umbrel-android-termux.tar.gz")
if tar -tvzf "$SELECTED/umbrel-android-termux.tar.gz" | awk 'substr($0,1,1) ~ /^[lh]$/ {exit 1}'; then :; else fail "O pacote contém links simbólicos ou hardlinks não permitidos."; fi

STAGE="$TMP/stage"
mkdir -p "$STAGE" "$(dirname "$ROOT")" "$(dirname "$MOBY_ROOT")"
tar -xzf "$SELECTED/umbrel-android-termux.tar.gz" -C "$STAGE" --no-same-owner --no-same-permissions
[[ -f "$STAGE/umbrel/platforms/android-termux/install.sh" ]] || fail "O pacote não contém o instalador da plataforma Android."
[[ -f "$STAGE/umbrel/platforms/android-termux/console.mjs" ]] || fail "O pacote Umbrel está incompleto."
[[ -s "$STAGE/umbrel/platforms/android-termux/update-signing-public.pem" ]] || fail "Chave pública ausente no pacote."
openssl pkey -pubin -in "$TMP/update-signing-public.pem" -outform DER -out "$TMP/bootstrap-key.der"
openssl pkey -pubin -in "$STAGE/umbrel/platforms/android-termux/update-signing-public.pem" -outform DER -out "$TMP/archive-key.der"
cmp -s "$TMP/bootstrap-key.der" "$TMP/archive-key.der" || fail "Rotação da chave de assinatura não é suportada por este instalador."
mv "$STAGE/umbrel" "$ROOT"
mkdir -p "$MOBY_ROOT/dist" "$ENGINE_ROOT"
ELF_MACHINE="$(od -An -t x1 -j18 -N2 "$SELECTED/termux-engine-android-arm64" | tr -d '[:space:]')"
[[ "$ELF_MACHINE" == "b700" ]] || fail "O motor publicado não é ELF AArch64."
install -m 0755 "$SELECTED/termux-engine-android-arm64" "$MOBY_ROOT/dist/termux-engine"
printf '%s\n' "$TAG" > "$ROOT/platforms/android-termux/installed-package-release.txt"
printf '%s\n' "$(jq -r '.umbrelCommit' "$SELECTED/manifest.json")" > "$ROOT/platforms/android-termux/installed-umbrel-commit.txt"
printf '%s\n' "$(jq -r '.mobyCommit' "$SELECTED/manifest.json")" > "$ROOT/platforms/android-termux/installed-moby-commit.txt"
printf '%s\n' "$UMBREL_BRANCH" > "$ROOT/platforms/android-termux/installed-umbrel-branch.txt"
printf '%s\n' "$MOBY_BRANCH" > "$ROOT/platforms/android-termux/installed-moby-branch.txt"
printf '%s\n' "$(jq -r '.releaseCounter' "$SELECTED/manifest.json")" > "$ROOT/platforms/android-termux/installed-package-counter.txt"
printf '%s\n' "$(jq -r '.releaseAttempt' "$SELECTED/manifest.json")" > "$ROOT/platforms/android-termux/installed-package-attempt.txt"
printf '%s\n' "$(jq -r '.branchManifestCommit' "$SELECTED/manifest.json")" > "$ROOT/platforms/android-termux/installed-branch-manifest-commit.txt"

say "Instalando as dependências completas da plataforma (Node.js, Proot, QEMU, OpenSSL e utilitários)..."
bash "$ROOT/platforms/android-termux/install.sh"

if curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then
  say "O Termux Engine já está ativo em $ENGINE_ADDR."
else
  "$MOBY_ROOT/dist/termux-engine" --root "$ENGINE_ROOT" --listen "$ENGINE_ADDR" &
  ENGINE_PID=$!
  READY=0
  for _ in {1..50}; do
    if curl -fsS "http://$ENGINE_ADDR/_ping" >/dev/null 2>&1; then READY=1; break; fi
    kill -0 "$ENGINE_PID" 2>/dev/null || fail "O motor ARM64 encerrou durante a inicialização."
    sleep 0.2
  done
  [[ "$READY" == "1" ]] || say "AVISO: o motor não respondeu; a interface seguirá sem ele."
fi

mkdir -p "$PREFIX/bin"
cat > "$PREFIX/bin/umbrel" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
export UMBREL_ROOT="$ROOT" MOBY_ROOT="$MOBY_ROOT" UMBREL_UPDATE_STATE_DIR="$STATE"
RECOVERY="$STATE/recover-mobile-update.sh"
if [[ -f "$STATE/update-journal.env" && -f "$RECOVERY" ]]; then
  bash "$RECOVERY" || exit 1
fi
[[ -f "$ROOT/platforms/android-termux/console.mjs" ]] || {
  echo "[ERRO] Umbrel não está instalado ou a recuperação precisa ser executada manualmente." >&2
  exit 1
}
exec node "$ROOT/platforms/android-termux/console.mjs" "$@"
EOF
chmod 700 "$PREFIX/bin/umbrel"

say "Pacote assinado instalado sem git clone e sem baixar o histórico dos repositórios."
say "Código Umbrel: $(cat "$ROOT/platforms/android-termux/installed-umbrel-commit.txt")"
say "Motor Moby:    $(cat "$ROOT/platforms/android-termux/installed-moby-commit.txt")"
say "Comando instalado: umbrel"
rm -rf "$TMP"
TMP=""
if [[ "${UMBREL_RESET_NO_CONSOLE:-0}" == "1" ]]; then
  say "Instalação concluída. Execute 'umbrel' para iniciar o console."
  trap - EXIT INT TERM
  exit 0
fi
say "Iniciando Umbrel Mobile no console interativo..."
trap - EXIT INT TERM
[[ -r /dev/tty ]] || fail "Terminal interativo não encontrado. Execute este instalador em uma sessão aberta do Termux."
exec "$PREFIX/bin/umbrel" </dev/tty
