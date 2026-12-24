#!/usr/bin/env bash
# One time, on a trusted device: creates the key that approves updates.
set -euo pipefail
out="${1:-$HOME/umbrel-signing-key}"
[[ -e "$out" ]] && { echo "já existe: $out"; exit 1; }
ssh-keygen -q -t ed25519 -N "" -C "umbrel-android-release" -f "$out"
echo "umbrel-android-release namespaces=\"umbrel-android-release\" $(cut -d' ' -f1,2 "$out.pub")" > "$out.allowed_signers"
cat <<MSG
Pronto. Dois passos:
1) CHAVE PÚBLICA (pode ser pública): cole o conteúdo de
     $out.allowed_signers
   no arquivo platforms/android-termux/safe-update/allowed_signers do repositório.
2) CHAVE PRIVADA (SECRETA): GitHub > repositório > Settings > Secrets and variables >
   Actions > New repository secret. Nome: UPDATE_SIGNING_KEY. Valor: o conteúdo de
     $out
   Depois apague a cópia local da privada ou guarde em cofre. Nunca poste no chat.
MSG
