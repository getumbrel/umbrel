#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

say() { printf '\n[UmbrelTermux] %s\n' "$*"; }
fail() { printf '\n[ERRO] %s\n' "$*" >&2; exit 1; }

case "${PREFIX:-}" in
  /data/data/com.termux/files/usr|/data/user/0/com.termux/files/usr) ;;
  *) fail "Execute este script no Termux nativo. Não use Ubuntu/proot." ;;
esac

ARCH="$(uname -m)"
[[ "$ARCH" == "aarch64" ]] || fail "Arquitetura detectada: $ARCH. Esta versão inicial exige ARM64 (aarch64)."

command -v pkg >/dev/null 2>&1 || fail "Gerenciador 'pkg' não encontrado. Reinstale/atualize o Termux."

say "Atualizando os índices de pacotes..."
pkg update -y

say "Instalando ferramentas básicas..."
pkg install -y nodejs-lts git curl jq openssl-tool rsync coreutils tar gawk proot qemu-system-aarch64-headless qemu-system-x86-64-headless qemu-utils

mkdir -p "$HOME/.local/share/umbrel-termux"
mkdir -p "$HOME/.config/umbrel-termux"

say "Dependências básicas instaladas."
say "Node: $(node --version)"
say "npm:  $(npm --version)"
say "Agora execute: bash platforms/android-termux/doctor.sh"
