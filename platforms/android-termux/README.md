# Umbrel Mobile para Android / Termux (ARM64)

Umbrel Mobile é uma adaptação experimental do backend e da interface originais do Umbrel para execução local no Termux. **Não é o umbrelOS completo, não é um APK e ainda não oferece compatibilidade geral com o catálogo de apps.**

O Android não fornece o ambiente de host do umbrelOS: systemd, D-Bus de sistema, udev, NetworkManager, Docker Engine e os privilégios de montagem/rede esperados pelo upstream. Este projeto mantém essas limitações explícitas em vez de simular operações bem-sucedidas.

## Estado verificado

- CI do branch: validação TypeScript do Umbreld, testes do planejador/supervisor híbrido, teste Ed25519 com rejeição de assinatura adulterada e commit Moby divergente, testes de backup/recuperação, sintaxe dos scripts e build de produção da UI original.
- O instalador inicia o console; o console chama `ui-dev.sh` com o backend original habilitado.
- O backend original roda em um perfil Android restrito. Módulos que exigem serviços do host, Docker ou hardware não suportado podem permanecer indisponíveis.
- O Vite serve a UI sob demanda em `127.0.0.1:3000`; o tRPC do Umbreld usa `127.0.0.1:3001`. O build de produção da UI é validado no CI, mas o fluxo de instalação no telefone ainda usa Vite para reduzir o pico de memória.
- O Termux Engine é experimental e opcional. Ele **não** é Docker Engine e não oferece, por si só, isolamento OCI/container.
- A execução híbrida por componente (Termux nativo, PRoot ou QEMU) existe em caráter experimental. O painel mostra sondagem de executáveis disponíveis e controles por componente; isso não significa que os apps oficiais do catálogo estejam prontos para Android.
- A verificação Ed25519 fail-closed e o workflow de certificação manual já estão no branch. Ainda falta configurar o segredo privado no ambiente GitHub Actions e emitir o primeiro manifesto assinado; sem isso, novas instalações e atualizações são bloqueadas.
- Ainda faltam testes de instalação limpa e ciclo de vida no aparelho Android real, provisionamento completo de guests QEMU e validação da migração inicial de instalações antigas para o atualizador assinado.

CI verde comprova apenas os testes executados no runner Linux; não comprova compatibilidade física com todos os dispositivos Android.

## Requisitos

- Android 10+ recomendado.
- Termux atualizado, executado nativamente (não dentro do Ubuntu/PRoot).
- ARM64 / `aarch64`.
- Node.js 22.13.0 ou superior, Git, Go e espaço livre para dependências e dados.
- Conexão de internet durante a instalação inicial.

## Instalação

No Termux nativo:

```sh
curl -fsSL https://raw.githubusercontent.com/brawlstarsarthurgg415-byte/umbrel-on-android/android-termux/platforms/android-termux/install-and-start.sh | bash
```

O instalador usa `UMBREL_BRANCH` (por padrão, `android-termux`; para testar este PR, defina `UMBREL_BRANCH=feature/android-termux-machines-safe-updater`) e `MOBY_BRANCH` (por padrão, `android-termux`), clona os repositórios se ainda não existirem, instala PRoot/QEMU/OpenSSL, verifica o manifesto assinado em instalações novas, tenta compilar o Termux Engine e cria o comando `umbrel`. Dependências Node do backend e da UI são instaladas no primeiro arranque quando necessário.

### Primeiro teste da versão em desenvolvimento (sem mexer na instalação anterior)

Para testar o branch de desenvolvimento em pastas separadas, sem sobrescrever uma instalação anterior, cole no Termux nativo:

```sh
export UMBREL_ROOT="$HOME/umbrel-on-android-test"
export MOBY_ROOT="$HOME/moby-for-umbrel-on-android-test"
export UMBREL_ENGINE_DATA_DIR="$HOME/.local/share/termux-engine-test"
export UMBREL_BRANCH="feature/android-termux-machines-safe-updater"
export MOBY_BRANCH="android-termux"
export UMBREL_SKIP_QEMU_INSTALL=1
export UMBREL_SKIP_ENGINE_BUILD=1
curl -fsSL "https://raw.githubusercontent.com/brawlstarsarthurgg415-byte/umbrel-on-android/feature/android-termux-machines-safe-updater/platforms/android-termux/install-and-start.sh" | bash
```

Esse primeiro teste instala a interface e tenta iniciar o backend original, sem gastar tempo instalando QEMU ou compilando o motor experimental. Isso não apaga a instalação anterior. Depois de validar o painel, o suporte QEMU e o motor podem ser instalados/testados separadamente.

Comandos do console:

| Comando | Ação |
|---|---|
| `status` | Estado do supervisor, UI e API |
| `logs [n]` | Últimas linhas do log |
| `erros [n]` | Linhas que parecem conter erros |
| `start` | Inicia o Umbrel Mobile |
| `restart` | Reinicia os serviços |
| `stop` / `desligar` | Encerra os serviços |
| `backup` | Cria snapshot verificado |
| `rollback` | Restaura o backup mais recente |
| `rollback /caminho` | Restaura um snapshot indicado |
| `reset CONFIRMAR` | Arquiva a instalação e prepara uma instalação limpa |
| `help` | Ajuda |
| `sair` | Fecha o console |

A interface local fica em `http://127.0.0.1:3000`. O console tenta disponibilizar também `http://umbrel.local` e endereços LAN; mDNS/multicast e a porta 80 dependem das permissões do Android e da rede. Use o IP e a porta exibidos pelo console se o nome local não funcionar.

## Backend e interface

O console inicia `ui-dev.sh` com `UMBREL_USE_REAL_BACKEND=1`. Nesse modo, o projeto tenta instalar as dependências originais de `packages/umbreld`, inicia o servidor Express/tRPC original em modo Android restrito e serve a interface original por Vite. Não confunda isso com o backend bootstrap simplificado, que existe apenas para pré-visualização e implementa quatro consultas de inicialização.

O perfil Android evita iniciar módulos de sistema incompatíveis, como integrações com systemd/D-Bus, Docker/apps e controles de hardware/energia do host. Rotas que dependam desses módulos podem falhar ou não estar disponíveis. Login e recursos que funcionem no backend upstream precisam ser validados no aparelho; a existência de uma rota tRPC não garante que sua dependência esteja ativa.

## Execução híbrida por componente

Apps que declaram explicitamente `runtimeComponents` podem separar processos independentes:

- `native-termux`: executa um entrypoint ARM64 no ambiente Termux.
- `linux-userspace`: executa um processo em rootfs Linux via PRoot. PRoot não cria outro kernel nem fornece isolamento de containers.
- `qemu-vm`: inicia um processo QEMU com disco QCOW2 persistente e configuração de boot declarada pelo app.

O supervisor valida caminhos relativos, dependências e ciclos, e controla processos por componente. Um componente indisponível não deve impedir componentes independentes. Apps sem manifesto Android explícito são recusados em vez de encaminhados silenciosamente ao Docker.

**Limites atuais do QEMU:** não há ainda provisionamento automático e completo de imagens de sistemas, console interativo integrado, snapshots gerenciados, bridge de rede ou recuperação garantida da VM após reinício do Umbreld. Emulação x86_64 por TCG em ARM64 pode ser lenta. Não trate PRoot como VM nem como sandbox de segurança.

## Termux Engine / Moby

O projeto Moby/Termux fornece um serviço experimental local. Ele não substitui Docker Engine upstream e não implica suporte a imagens OCI, Docker Compose, namespaces/cgroups, volumes ou redes de containers com isolamento. Apps Docker do catálogo continuam indisponíveis até que exista um backend compatível e testado.

## Atualizações e segurança

- O atualizador Android é separado do atualizador de releases do umbrelOS; o fluxo upstream de instalação de imagens do umbrelOS não deve ser usado no Termux.
- O atualizador valida os repositórios de origem, consistência Git, avanço fast-forward, checksums do backup e tenta rollback de código/dependências/motor.
- Antes de qualquer merge, `verify-update-manifest.sh` exige assinatura Ed25519 válida, commits Umbrel/Moby exatos, lista coerente de arquivos protegidos, justificativa e registro de todos os testes obrigatórios. Instalações novas também falham fechadas sem o manifesto.
- O workflow manual `Sign Android Termux protected update` executa os testes, cria o pacote `platforms/android-termux/protected-updates/current/`, registra alterações protegidas/justificativa e assina o manifesto. O job usa o ambiente GitHub `android-termux-release-signing`.
- **Ativação pendente:** criar esse ambiente, adicionar nele o segredo `UPDATE_SIGNING_PRIVATE_KEY_PEM` e configurar revisores/aprovação. Até o primeiro manifesto ser emitido, instalações novas e atualizações ficam bloqueadas.
- SHA-256 protege a integridade dos backups; não substitui a assinatura que autentica atualizações. Instalações antigas que ainda não possuem o verificador precisam de uma migração inicial confiável, pois o atualizador antigo não consegue validar retroativamente o primeiro salto.
- Nunca coloque tokens, senhas ou chaves privadas no repositório ou em mensagens. A chave privada deve existir somente no ambiente de assinatura do GitHub Actions e na cópia offline guardada pelo proprietário.

### Ativação da assinatura (uma única vez)

1. Em **Settings → Environments**, crie o ambiente `android-termux-release-signing`.
2. Adicione nesse ambiente o secret `UPDATE_SIGNING_PRIVATE_KEY_PEM` com o conteúdo do arquivo PEM privado entregue separadamente. Não crie esse valor como arquivo do repositório nem o envie em mensagens.
3. Configure revisores obrigatórios no ambiente. O workflow de assinatura deve exigir aprovação antes de acessar a chave.
4. Em **Actions → Sign Android Termux protected update → Run workflow**, escolha o branch que está usando (`feature/android-termux-machines-safe-updater` para este PR ou `android-termux` após o merge) e informe uma justificativa real com pelo menos 20 caracteres.
5. O workflow executa os testes e abre um PR separado contendo somente o manifesto e a assinatura. Revise o workflow e o PR de certificação antes de mesclá-lo.

Até o PR de certificação ser mesclado, o verificador bloqueia novas instalações e atualizações. Instalações antigas, cujo atualizador não contém o verificador, precisam de uma migração inicial confiável antes de usar atualizações assinadas.

## Backups

Snapshots locais ficam em `~/.local/share/umbrel-termux/backups`; `LATEST` aponta para o mais recente. O fluxo inclui os repositórios, histórico Git, dados Umbrel, configurações Termux, dependências e dados persistentes do motor quando presentes. Os arquivos são verificados por SHA-256 antes da restauração.

Rollback preserva o estado anterior em uma pasta `.before-rollback-<data>`. Reset arquiva a instalação anterior e exige a confirmação literal `CONFIRMAR`. Nenhum backup local protege contra falha física do armazenamento ou remoção manual dos próprios snapshots; mantenha cópias externas dos dados importantes.

## Diagnóstico e desenvolvimento

```sh
bash platforms/android-termux/doctor.sh
node platforms/android-termux/runtime/platform.mjs
bash platforms/android-termux/runtime/full-diagnostics.sh
```

Para pré-visualizar a UI com a API bootstrap limitada (não é o backend completo):

```sh
bash platforms/android-termux/ui-dev.sh
```

Para o servidor original, use o comando `umbrel` do instalador. Não inicie duas instâncias nas mesmas portas.

## Critérios ainda necessários para declarar estável

1. Instalação limpa, arranque e encerramento repetidos em Android ARM64 real.
2. Auditoria das dependências nativas Node/Bionic e testes de autenticação/rotas no perfil restrito.
3. Sondagem de capacidades reais antes de oferecer runtimes a cada app.
4. Ciclo de vida persistente e recuperação de QEMU, provisionamento de imagens e console.
5. Configurar o segredo de assinatura, emitir o primeiro manifesto Ed25519 e validar a instalação/atualização fail-closed em um Android real.
6. Testes de falha/rollback no próprio Termux, incluindo pouco espaço, processo morto e interrupção durante atualização.

Veja [COMPATIBILITY.md](COMPATIBILITY.md) e [MOBY_INTEGRATION.md](MOBY_INTEGRATION.md) para os detalhes técnicos.
