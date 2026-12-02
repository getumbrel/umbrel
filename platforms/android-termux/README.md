# Umbrel Mobile para Android / Termux (ARM64)

Umbrel Mobile é uma adaptação experimental do backend e da interface originais do Umbrel para execução local no Termux. **Não é o umbrelOS completo, não é um APK e ainda não oferece compatibilidade geral com o catálogo de apps.**

O Android não fornece o ambiente de host do umbrelOS: systemd, D-Bus de sistema, udev, NetworkManager, Docker Engine e os privilégios de montagem/rede esperados pelo upstream. Este projeto mantém essas limitações explícitas em vez de simular operações bem-sucedidas.

## Estado verificado

- CI do branch: validação TypeScript do Umbreld, testes do planejador/supervisor híbrido, teste Ed25519 com rejeição de assinatura adulterada, testes de backup/recuperação, sintaxe dos scripts e build de produção da UI original. Após a certificação do manifesto, o workflow de pacote também executa os testes e cross-compila o motor Android ARM64.
- O instalador inicia o console; o console chama `ui-dev.sh` com o backend original habilitado.
- O backend original roda em um perfil Android restrito. Módulos que exigem serviços do host, Docker ou hardware não suportado podem permanecer indisponíveis.
- O Vite serve a UI sob demanda em `127.0.0.1:3000`; o tRPC do Umbreld usa `127.0.0.1:3001`. O build de produção da UI é validado no CI, mas o fluxo de instalação no telefone ainda usa Vite para reduzir o pico de memória.
- O Termux Engine ARM64 é instalado a partir do pacote CI assinado, mas continua experimental. Ele **não** é Docker Engine e não oferece, por si só, isolamento OCI/container.
- A execução híbrida por componente (Termux nativo, PRoot ou QEMU) existe em caráter experimental. O painel mostra sondagem de executáveis disponíveis e controles por componente; isso não significa que os apps oficiais do catálogo estejam prontos para Android.
- A verificação Ed25519 fail-closed e o workflow de certificação manual já estão no branch. Ainda falta configurar o segredo privado no ambiente GitHub Actions e emitir o primeiro manifesto assinado; sem isso, novas instalações e atualizações são bloqueadas.
- Ainda faltam testes de instalação limpa e ciclo de vida no aparelho Android real, provisionamento completo de guests QEMU e validação da migração inicial de instalações antigas para o atualizador assinado.

CI verde comprova apenas os testes executados no runner Linux; não comprova compatibilidade física com todos os dispositivos Android.

## Requisitos

- Android 10+ recomendado.
- Termux atualizado, executado nativamente (não dentro do Ubuntu/PRoot).
- ARM64 / `aarch64`.
- Espaço livre para o pacote, dependências Node e dados persistentes.
- Conexão de internet durante a instalação inicial. O Node.js e o motor ARM64 são fornecidos pelo instalador/pacote CI. O instalador também inclui Git porque a verificação de atualização do Umbrel consulta o commit local.

## Instalação

No Termux nativo:

```sh
curl -fsSL https://raw.githubusercontent.com/brawlstarsarthurgg415-byte/umbrel-on-android/android-termux/platforms/android-termux/install-and-start.sh | bash
```

O instalador usa `UMBREL_BRANCH` (por padrão, `android-termux`; para testar este PR, defina `UMBREL_BRANCH=feature/android-termux-machines-safe-updater`) e `MOBY_BRANCH=android-termux`. Ele baixa um release compacto, verifica a assinatura Ed25519, o manifesto, os commits, os testes, os hashes e a arquitetura ARM64; extrai o código e instala o motor pré-compilado pelo GitHub Actions. Não clona repositórios nem baixa histórico Git. Depois instala as dependências da plataforma e cria o comando `umbrel`. As dependências Node do backend e da UI são instaladas no primeiro arranque.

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

Esse teste usa diretórios separados para o código e o motor. O motor ARM64 vem pré-compilado no release assinado; `UMBREL_SKIP_ENGINE_BUILD` não é necessário. A opção de pular QEMU só afeta os pacotes opcionais. Isso não apaga uma instalação anterior nem altera `~/umbrel-data`.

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

- O atualizador Android usa releases assinados do GitHub; não usa `git pull`, histórico Git ou o atualizador de imagens do umbrelOS.
- Cada pacote contém um manifesto Ed25519, commits exatos Umbrel/Moby, branch, atestação dos testes, hashes SHA-256, contador monotônico de release e artefato Android ARM64.
- Antes de instalar, o dispositivo valida assinatura com a chave pública fixada, identidade dos repositórios/branches, testes obrigatórios, hashes, ELF AArch64 e caminhos do arquivo. Links simbólicos/hardlinks no pacote são recusados.
- A atualização cria um backup, extrai em staging, troca os diretórios atomicamente, verifica dependências/TypeScript e restaura automaticamente a versão anterior se algo falhar ou o processo for interrompido.
- O workflow manual `Sign Android Termux protected update` testa e assina o manifesto do código, listando exatamente os arquivos protegidos alterados e a justificativa. Ele abre um PR de certificação separado.
- Depois que o PR de certificação é mesclado, `Publish signed Android Termux packages` executa novamente os testes, compila o Termux Engine para Android ARM64 e publica o release assinado. O ambiente GitHub `android-termux-release-signing` exige aprovação antes de acessar a chave.
- **Ativação pendente:** criar esse ambiente, adicionar o segredo `UPDATE_SIGNING_PRIVATE_KEY_PEM` e configurar revisores obrigatórios. Até existir um release assinado para a branch, instalação e atualização são bloqueadas.
- SHA-256 protege a integridade dos backups; a assinatura Ed25519 autentica os pacotes. A chave pública está fixada no instalador e sua troca é bloqueada nesta versão (rotação de chave ainda não é suportada).
- Nunca coloque tokens, senhas ou chaves privadas no repositório ou em mensagens. A chave privada deve existir somente no ambiente de assinatura do GitHub Actions e na cópia offline guardada pelo proprietário.

### Ativação da assinatura (uma única vez)

1. Em **Settings → Environments**, crie o ambiente `android-termux-release-signing`.
2. Adicione nesse ambiente o secret `UPDATE_SIGNING_PRIVATE_KEY_PEM` com o conteúdo do arquivo PEM privado entregue separadamente. Não crie esse valor como arquivo do repositório nem o envie em mensagens.
3. Configure revisores obrigatórios no ambiente. O workflow de assinatura deve exigir aprovação antes de acessar a chave. A impressão digital SHA-256 DER da chave pública fixada é `e7e998838e0e7678d305bbf241aeb348c03556aa7a5f0da4f89e4561c41f2539`.
4. Em **Actions → Sign Android Termux protected update → Run workflow**, escolha o branch que está usando (`feature/android-termux-machines-safe-updater` para este PR ou `android-termux` após o merge) e informe uma justificativa real com pelo menos 20 caracteres.
5. O workflow executa os testes e abre um PR separado contendo somente o manifesto e a assinatura. Revise o workflow e o PR de certificação antes de mesclá-lo.
6. Depois de mesclar o PR de certificação, aprove o job `Publish signed Android Termux packages`. Ele executa os testes, compila o binário ARM64 e publica o release assinado que o instalador/atualizador consome.

Até o primeiro release assinado ser publicado, novas instalações e atualizações ficam bloqueadas. Instalações antigas baseadas em clone Git precisam de migração única: faça um backup pelo console antigo, pare o Umbrel, renomeie as pastas antigas `~/umbrel-on-android` e `~/moby-for-umbrel-on-android` (não apague `~/umbrel-data` nem `~/.local/share/termux-engine`) e execute o instalador novo. Ele instala o pacote compacto e reutiliza os diretórios de dados preservados.

## Backups

Snapshots locais ficam em `~/.local/share/umbrel-termux/backups`; `LATEST` aponta para o mais recente. O fluxo inclui o código instalado (sem `.git`), binário ARM64, dados Umbrel, configurações Termux, dependências Node e dados persistentes do motor quando presentes. Os arquivos são verificados por SHA-256 antes da restauração.

Rollback preserva o estado anterior em uma pasta `.before-rollback-<data>`. Reset arquiva a instalação anterior e baixa novamente o pacote assinado, preservando o backup e os dados antigos. Nenhum backup local protege contra falha física do armazenamento ou remoção manual dos próprios snapshots; mantenha cópias externas dos dados importantes.

## Diagnóstico e desenvolvimento

Para verificar especificamente se o telefone tem o runtime necessário para iniciar máquinas ARM64 (QEMU, qemu-img, TCG, VNC, UEFI, memória e espaço), execute no Termux nativo:

```sh
bash platforms/android-termux/machines-doctor.sh
```

O script é somente leitura: não instala pacotes, não altera configurações e não inicia uma VM. Ele salva o relatório em `$TMPDIR` e tenta copiá-lo para a área de transferência com `termux-clipboard-set`. Envie o relatório completo para análise antes de tentar instalar um sistema convidado.

O diagnóstico geral continua disponível:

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
