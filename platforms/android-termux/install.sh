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

say "Instalando ferramentas necessárias para iniciar a interface..."
pkg install -y nodejs-lts git curl jq openssl-tool rsync coreutils tar gawk proot x11-repo docker-cli docker-compose

# QEMU não é necessário para abrir o painel. Tente instalá-lo separadamente:
# se algum pacote não estiver disponível no mirror atual, a instalação base
# continua e o Umbrel pode ser testado sem máquinas virtuais.
if [[ "${UMBREL_SKIP_QEMU_INSTALL:-0}" != "1" ]]; then
  say "Tentando instalar suporte QEMU opcional..."
  if pkg install -y qemu-system-aarch64-headless qemu-utils ovmf; then
    say "Pacotes QEMU ARM64, qemu-img e firmware UEFI instalados."
  else
    say "AVISO: QEMU/OVMF não foram instalados neste mirror. O painel ainda abre, mas Máquinas ficará indisponível."
  fi
else
  say "QEMU ignorado por UMBREL_SKIP_QEMU_INSTALL=1."
fi

if [[ ! -d "$HOME/storage/shared" ]]; then
  say "Solicitando acesso às fotos e vídeos do armazenamento compartilhado do Android..."
  if command -v termux-setup-storage >/dev/null 2>&1; then
    termux-setup-storage || say "AVISO: conceda a permissão de armazenamento ao Termux para ativar o Fotos."
  else
    say "AVISO: execute termux-setup-storage e conceda a permissão de armazenamento ao Termux."
  fi
fi

mkdir -p "$HOME/.local/share/umbrel-termux"
mkdir -p "$HOME/.config/umbrel-termux"

say "Dependências básicas instaladas."
say "Docker CLI e Compose instalados como clientes; o daemon permanece dentro da VM Lab."
say "Node: $(node --version)"
say "npm:  $(npm --version)"
say "Agora execute: bash platforms/android-termux/doctor.sh"
