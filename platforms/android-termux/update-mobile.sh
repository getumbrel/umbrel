#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

OWNER="brawlstarsarthurgg415-byte"
REPO="umbrel-on-android"
ROOT="${UMBREL_ROOT:-$HOME/umbrel-on-android}"
MOBY_ROOT="${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}"
STATE="${UMBREL_UPDATE_STATE_DIR:-$HOME/.local/state/umbrel-mobile}"
BACKUP_ROOT="${UMBREL_BACKUP_DIR:-$HOME/.local/share/umbrel-termux/backups}"
ENGINE_OUT="$MOBY_ROOT/dist/termux-engine"
ENGINE_DATA_DIR="${UMBREL_ENGINE_DATA_DIR:-$HOME/.local/share/termux-engine}"
DATA_DIR="${UMBREL_DATA_DIR:-$HOME/umbrel-data}"
JOURNAL="$STATE/update-journal.env"
RECOVERY_HELPER="$STATE/recover-mobile-update.sh"
LOCK="$STATE/update.lock"
API_URL="https://api.github.com/repos/$OWNER/$REPO/releases?per_page=100"
UMBREL_BRANCH="${UMBREL_BRANCH:-$(cat "$ROOT/platforms/android-termux/installed-umbrel-branch.txt" 2>/dev/null || echo android-termux)}"
MOBY_BRANCH="${MOBY_BRANCH:-$(cat "$ROOT/platforms/android-termux/installed-moby-branch.txt" 2>/dev/null || echo android-termux)}"
CURRENT_COUNTER="$(cat "$ROOT/platforms/android-termux/installed-package-counter.txt" 2>/dev/null || echo 0)"
CURRENT_ATTEMPT="$(cat "$ROOT/platforms/android-termux/installed-package-attempt.txt" 2>/dev/null || echo 0)"
CURRENT_UMBREL_SHA="$(cat "$ROOT/platforms/android-termux/installed-umbrel-commit.txt" 2>/dev/null || true)"
CURRENT_MOBY_SHA="$(cat "$ROOT/platforms/android-termux/installed-moby-commit.txt" 2>/dev/null || true)"
UPDATED=0
BACKUP_PATH=""
STAGE_DIR=""
TMP=""

say(){ printf '\n[Umbrel Mobile Updater] %s\n' "$*"; }
fail(){ printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }
cleanup_tmp(){ [[ -z "$TMP" ]] || rm -rf "$TMP"; }
write_journal(){
  local phase="$1"
  umask 077
  {
    printf 'PHASE=%s\n' "$phase"
    printf 'BACKUP=%s\n' "$BACKUP_PATH"
    printf 'STAGE_DIR=%s\n' "$STAGE_DIR"
    printf 'OLD_UMBREL_SHA=%s\n' "$CURRENT_UMBREL_SHA"
    printf 'OLD_MOBY_SHA=%s\n' "$CURRENT_MOBY_SHA"
    printf 'OLD_COUNTER=%s\n' "$CURRENT_COUNTER"
    printf 'OLD_ATTEMPT=%s\n' "$CURRENT_ATTEMPT"
    printf 'UPDATED_AT=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } > "$JOURNAL.tmp"
  mv "$JOURNAL.tmp" "$JOURNAL"
}
on_exit(){
  local rc=$?
  if (( rc != 0 && UPDATED == 1 )); then
    say "Falha durante a troca. Restaurando o pacote anterior pelo snapshot..."
    set +e
    bash "$RECOVERY_HELPER"
    local recovery_rc=$?
    if (( recovery_rc != 0 )); then
      say "ATENÇÃO: recuperação automática incompleta. Journal e backup foram preservados."
      rc=1
    fi
    set -e
  fi
  cleanup_tmp
  rm -rf "$LOCK"
  exit "$rc"
}

[[ "${PREFIX:-}" == *com.termux* ]] || fail "Execute no Termux nativo."
for bin in curl jq openssl sha256sum tar base64 od install npm node; do
  command -v "$bin" >/dev/null 2>&1 || fail "Ferramenta ausente: $bin. Execute o instalador primeiro."
done
[[ -d "$ROOT" && -d "$MOBY_ROOT" ]] || fail "Instalação Umbrel/Engine não encontrada. Execute install-and-start.sh."
[[ -s "$ROOT/platforms/android-termux/update-signing-public.pem" ]] || fail "Chave pública de atualização ausente."
[[ "$UMBREL_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$UMBREL_BRANCH" != *".."* ]] || fail "Branch Umbrel inválida."
[[ "$MOBY_BRANCH" == "android-termux" ]] || fail "Branch Moby inesperada."
[[ "$CURRENT_COUNTER" =~ ^[0-9]+$ && "$CURRENT_ATTEMPT" =~ ^[0-9]+$ ]] || fail "Contador de versão local inválido."

mkdir -p "$STATE"
export UMBREL_ROOT="$ROOT" MOBY_ROOT="$MOBY_ROOT" UMBREL_DATA_DIR="$DATA_DIR" UMBREL_ENGINE_DATA_DIR="$ENGINE_DATA_DIR" UMBREL_BACKUP_DIR="$BACKUP_ROOT" UMBREL_UPDATE_STATE_DIR="$STATE"
if ! mkdir "$LOCK" 2>/dev/null; then
  LOCK_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [[ "$LOCK_PID" =~ ^[0-9]+$ ]] && kill -0 "$LOCK_PID" 2>/dev/null; then
    fail "Outra atualização já está em execução (PID $LOCK_PID)."
  fi
  rm -rf "$LOCK"
  mkdir "$LOCK" || fail "Não foi possível obter o bloqueio de atualização."
fi
printf '%s\n' "$$" > "$LOCK/pid"
trap on_exit EXIT

bash "$ROOT/platforms/android-termux/recover-mobile-update.sh" || fail "Recuperação pendente; atualização cancelada."
cp "$ROOT/platforms/android-termux/recover-mobile-update.sh" "$RECOVERY_HELPER"
chmod 700 "$RECOVERY_HELPER"
for port in 3000 3001; do
  if curl -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:$port/trpc/system.online" >/dev/null 2>&1; then
    fail "Umbrel parece estar rodando na porta $port. Encerre o Umbrel antes de atualizar."
  fi
done
if curl -fsS "http://127.0.0.1:2375/_ping" >/dev/null 2>&1; then
  fail "Termux Engine ainda está ativo. Encerre-o antes de atualizar."
fi

TMP="$(mktemp -d)"
say "Consultando releases assinados do GitHub..."
curl -fsSL --retry 2 -H 'Accept: application/vnd.github+json' "$API_URL" -o "$TMP/releases.json"
jq -e 'type == "array"' "$TMP/releases.json" >/dev/null || fail "Resposta inválida da API de releases."

asset_url(){
  local release_file="$1" name="$2" url
  url="$(jq -r --arg name "$name" '[.assets[] | select(.name == $name) | .browser_download_url][0] // empty' "$release_file")"
  [[ "$url" == "https://github.com/$OWNER/$REPO/releases/download/"* ]] || return 1
  printf '%s' "$url"
}
download_asset(){
  local release_file="$1" name="$2" output="$3" url
  url="$(asset_url "$release_file" "$name")" || return 1
  curl -fLsS --retry 2 "$url" -o "$output"
}

SELECTED=""
SELECTED_TAG=""
while IFS= read -r RELEASE_JSON; do
  [[ -n "$RELEASE_JSON" ]] || continue
  TAG="$(jq -r '.tag_name' <<<"$RELEASE_JSON")"
  [[ "$TAG" =~ ^android-termux-package-[A-Za-z0-9._-]+$ ]] || continue
  CANDIDATE="$TMP/$TAG"
  mkdir -p "$CANDIDATE"
  printf '%s\n' "$RELEASE_JSON" > "$CANDIDATE/release.json"
  if ! download_asset "$CANDIDATE/release.json" manifest.json "$CANDIDATE/manifest.json" ||
     ! download_asset "$CANDIDATE/release.json" manifest.sig "$CANDIDATE/manifest.sig"; then
    continue
  fi
  openssl pkeyutl -verify -pubin -inkey "$ROOT/platforms/android-termux/update-signing-public.pem" -rawin \
    -in "$CANDIDATE/manifest.json" -sigfile "$CANDIDATE/manifest.sig" >/dev/null 2>&1 || continue
  if ! jq -e \
      --arg branch "$UMBREL_BRANCH" \
      --arg mobyBranch "$MOBY_BRANCH" \
      --arg owner "$OWNER" \
      --arg repo "$REPO" \
      '(
        .schemaVersion == 1 and
        .signatureAlgorithm == "Ed25519" and
        .platform == "android-termux-aarch64" and
        .branches.umbrel == $branch and
        .branches.moby == $mobyBranch and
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
      )' "$CANDIDATE/manifest.json" >/dev/null; then
    continue
  fi
  NEW_COUNTER="$(jq -r '.releaseCounter' "$CANDIDATE/manifest.json")"
  NEW_ATTEMPT="$(jq -r '.releaseAttempt' "$CANDIDATE/manifest.json")"
  if (( NEW_COUNTER < CURRENT_COUNTER || (NEW_COUNTER == CURRENT_COUNTER && NEW_ATTEMPT <= CURRENT_ATTEMPT) )); then
    continue
  fi
  NEW_UMBREL_SHA="$(jq -r '.umbrelCommit' "$CANDIDATE/manifest.json")"
  NEW_MOBY_SHA="$(jq -r '.mobyCommit' "$CANDIDATE/manifest.json")"
  if [[ -n "${UMBREL_EXPECTED_UMBREL_SHA:-}" && "$NEW_UMBREL_SHA" != "$UMBREL_EXPECTED_UMBREL_SHA" ]]; then continue; fi
  if [[ -n "${UMBREL_EXPECTED_MOBY_SHA:-}" && "$NEW_MOBY_SHA" != "$UMBREL_EXPECTED_MOBY_SHA" ]]; then continue; fi
  SELECTED="$CANDIDATE"
  SELECTED_TAG="$TAG"
  break
done < <(jq -c '.[] | select(.draft == false and .prerelease == false and (.tag_name | startswith("android-termux-package-")))' "$TMP/releases.json")

if [[ -z "$SELECTED" ]]; then
  if [[ -n "${UMBREL_EXPECTED_UMBREL_SHA:-}" || -n "${UMBREL_EXPECTED_MOBY_SHA:-}" ]]; then
    fail "Nenhum pacote assinado corresponde aos commits solicitados pela verificação de atualização."
  fi
  say "Nenhuma versão assinada mais recente encontrada para $UMBREL_BRANCH. A instalação já está atualizada."
  exit 0
fi

say "Pacote assinado selecionado: $SELECTED_TAG"
download_asset "$SELECTED/release.json" umbrel-android-termux.tar.gz "$SELECTED/umbrel-android-termux.tar.gz" || fail "Arquivo Umbrel ausente no release."
download_asset "$SELECTED/release.json" termux-engine-android-arm64 "$SELECTED/termux-engine-android-arm64" || fail "Binário ARM64 ausente no release."
download_asset "$SELECTED/release.json" SHA256SUMS "$SELECTED/SHA256SUMS" || fail "Lista de checksums ausente no release."
(
  cd "$SELECTED"
  sha256sum -c SHA256SUMS >/dev/null
) || fail "Checksum SHA-256 dos assets não confere."
EXPECTED_UMBREL="$(jq -r '.files["umbrel-android-termux.tar.gz"]' "$SELECTED/manifest.json")"
EXPECTED_ENGINE="$(jq -r '.files["termux-engine-android-arm64"]' "$SELECTED/manifest.json")"
ACTUAL_UMBREL="$(sha256sum "$SELECTED/umbrel-android-termux.tar.gz" | awk '{print $1}')"
ACTUAL_ENGINE="$(sha256sum "$SELECTED/termux-engine-android-arm64" | awk '{print $1}')"
[[ "$ACTUAL_UMBREL" == "$EXPECTED_UMBREL" && "$ACTUAL_ENGINE" == "$EXPECTED_ENGINE" ]] || fail "Arquivos não correspondem ao manifesto assinado."

say "Validando caminhos do arquivo antes de extrair..."
while IFS= read -r ENTRY; do
  case "$ENTRY" in umbrel/*) ;; *) fail "Caminho inesperado no pacote: $ENTRY" ;; esac
  [[ "$ENTRY" != /* && "$ENTRY" != *"/../"* && "$ENTRY" != "../"* && "$ENTRY" != *"/.." ]] || fail "Caminho inseguro no pacote."
done < <(tar -tzf "$SELECTED/umbrel-android-termux.tar.gz")
if tar -tvzf "$SELECTED/umbrel-android-termux.tar.gz" | awk 'substr($0,1,1) ~ /^[lh]$/ {exit 1}'; then :; else fail "O pacote contém links simbólicos ou hardlinks não permitidos."; fi
ELF_MACHINE="$(od -An -t x1 -j18 -N2 "$SELECTED/termux-engine-android-arm64" | tr -d '[:space:]')"
[[ "$ELF_MACHINE" == "b700" ]] || fail "O motor publicado não é ELF AArch64."

say "Criando backup verificável antes da atualização..."
bash "$ROOT/platforms/android-termux/backup-mobile.sh" || fail "Backup não concluído; atualização cancelada."
BACKUP_PATH="$(cat "$BACKUP_ROOT/LATEST")"
(cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS >/dev/null) || fail "Checksum do backup não confere."
STAGE_DIR="$(mktemp -d "$STATE/stage.XXXXXX")"
write_journal "prepared"
tar -xzf "$SELECTED/umbrel-android-termux.tar.gz" -C "$STAGE_DIR" --no-same-owner --no-same-permissions
[[ -f "$STAGE_DIR/umbrel/platforms/android-termux/console.mjs" ]] || fail "Código Umbrel do pacote incompleto."
[[ -f "$STAGE_DIR/umbrel/platforms/android-termux/update-mobile.sh" ]] || fail "Atualizador ausente no pacote."
[[ -s "$STAGE_DIR/umbrel/platforms/android-termux/update-signing-public.pem" ]] || fail "Chave pública ausente no pacote."
cmp -s "$ROOT/platforms/android-termux/update-signing-public.pem" "$STAGE_DIR/umbrel/platforms/android-termux/update-signing-public.pem" || fail "Rotação da chave de assinatura não é suportada; atualização bloqueada."
[[ -f "$STAGE_DIR/umbrel/packages/umbreld/package.json" && -f "$STAGE_DIR/umbrel/packages/ui/package.json" ]] || fail "Manifestos de dependências ausentes."

OLD_ROOT="$ROOT.old.$(date -u +%Y%m%dT%H%M%SZ)"
OLD_MOBY="$MOBY_ROOT.old.$(date -u +%Y%m%dT%H%M%SZ)"
OLD_UMBRELD_LOCK="$(sha256sum "$ROOT/packages/umbreld/package-lock.json" 2>/dev/null | awk '{print $1}' || true)"
OLD_UI_LOCK="$(sha256sum "$ROOT/packages/ui/package-lock.json" 2>/dev/null | awk '{print $1}' || true)"
NEW_UMBRELD_LOCK="$(sha256sum "$STAGE_DIR/umbrel/packages/umbreld/package-lock.json" 2>/dev/null | awk '{print $1}' || true)"
NEW_UI_LOCK="$(sha256sum "$STAGE_DIR/umbrel/packages/ui/package-lock.json" 2>/dev/null | awk '{print $1}' || true)"

UPDATED=1
write_journal "applying"
mv "$ROOT" "$OLD_ROOT"
mv "$STAGE_DIR/umbrel" "$ROOT"
mv "$MOBY_ROOT" "$OLD_MOBY"
mkdir -p "$MOBY_ROOT/dist"
install -m 0755 "$SELECTED/termux-engine-android-arm64" "$ENGINE_OUT"
bash "$ROOT/platforms/android-termux/install.sh" || fail "Dependências da plataforma não foram instaladas."

# Reuse already-installed dependencies only when their lockfiles are identical.
if [[ -d "$OLD_ROOT/packages/umbreld/node_modules" && "$OLD_UMBRELD_LOCK" == "$NEW_UMBRELD_LOCK" ]]; then
  mv "$OLD_ROOT/packages/umbreld/node_modules" "$ROOT/packages/umbreld/node_modules"
fi
if [[ -d "$OLD_ROOT/packages/ui/node_modules" && "$OLD_UI_LOCK" == "$NEW_UI_LOCK" ]]; then
  mv "$OLD_ROOT/packages/ui/node_modules" "$ROOT/packages/ui/node_modules"
fi

write_journal "dependencies-changing"
if [[ ! -d "$ROOT/packages/umbreld/node_modules" ]]; then
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0='url.https://github.com/.insteadOf' GIT_CONFIG_VALUE_0='ssh://git@github.com/' \
    npm ci --prefix "$ROOT/packages/umbreld" --allow-git=root || fail "Dependências do Umbreld falharam."
fi
if [[ ! -d "$ROOT/packages/ui/node_modules" ]]; then
  npm ci --prefix "$ROOT/packages/ui" || fail "Dependências da UI falharam."
fi
if [[ ! -f "$ROOT/node_modules/@tsconfig/node22/tsconfig.json" ]]; then
  (cd "$ROOT" && npm install --no-save --package-lock=false --ignore-scripts @tsconfig/node22@^22.0.0) || fail "Configuração TypeScript do Umbreld falhou."
fi

write_journal "validating"
npm run typecheck --prefix "$ROOT/packages/umbreld" || fail "Typecheck do Umbreld falhou."
(
  cd "$ROOT/packages/ui"
  node --max-old-space-size="${UMBREL_TYPECHECK_HEAP_MB:-1536}" ./node_modules/typescript/bin/tsc --noEmit
) || fail "Typecheck da interface falhou."
bash -n "$ROOT/platforms/android-termux/install.sh"
bash -n "$ROOT/platforms/android-termux/install-and-start.sh"
bash -n "$ROOT/platforms/android-termux/update-mobile.sh"
bash -n "$ROOT/platforms/android-termux/recover-mobile-update.sh"

# Store the authenticated package identity only after all health checks pass.
printf '%s\n' "$SELECTED_TAG" > "$ROOT/platforms/android-termux/installed-package-release.txt"
printf '%s\n' "$NEW_UMBREL_SHA" > "$ROOT/platforms/android-termux/installed-umbrel-commit.txt"
printf '%s\n' "$NEW_MOBY_SHA" > "$ROOT/platforms/android-termux/installed-moby-commit.txt"
printf '%s\n' "$UMBREL_BRANCH" > "$ROOT/platforms/android-termux/installed-umbrel-branch.txt"
printf '%s\n' "$MOBY_BRANCH" > "$ROOT/platforms/android-termux/installed-moby-branch.txt"
printf '%s\n' "$NEW_COUNTER" > "$ROOT/platforms/android-termux/installed-package-counter.txt"
printf '%s\n' "$NEW_ATTEMPT" > "$ROOT/platforms/android-termux/installed-package-attempt.txt"
printf '%s\n' "$(jq -r '.branchManifestCommit' "$SELECTED/manifest.json")" > "$ROOT/platforms/android-termux/installed-branch-manifest-commit.txt"

write_journal "committed"
UPDATED=0
rm -f "$JOURNAL"
rm -rf "$OLD_ROOT" "$OLD_MOBY" "$STAGE_DIR"
STAGE_DIR=""
say "Atualização assinada, instalada e validada."
say "Umbrel: $NEW_UMBREL_SHA"
say "Moby: $NEW_MOBY_SHA"
say "Release: $SELECTED_TAG"
say "Backup integral mantido em: $BACKUP_PATH"
