# Umbrel no Android / Termux

Esta pasta inicia a adaptação do Umbrel para Android ARM64 usando o Termux.

> **Estado:** fase inicial de compatibilidade. Estes scripts preparam e diagnosticam o ambiente; ainda não executam o umbrelOS completo. O Umbrel original foi projetado como um sistema operacional próprio, com serviços de sistema e integração com containers. O Android/Termux não fornece automaticamente systemd, Docker Engine ou os mesmos recursos de um servidor Linux.

## Objetivo

- Preservar o repositório e a interface original sempre que forem compatíveis.
- Criar uma camada de execução própria para Android/Termux.
- Priorizar ARM64 (aarch64).
- Oferecer instalação simples, diagnóstico claro e inicialização controlada.
- Anunciar `umbrel.local` por mDNS experimental e sempre exibir o endereço IP local como alternativa.

## Requisitos

- Android 10 ou superior recomendado.
- Termux instalado de uma fonte atualizada.
- Arquitetura ARM64 (`aarch64`).
- Espaço livre suficiente para dependências e dados.
- Execute os comandos no **Termux nativo**, não dentro do Ubuntu/proot.

## Instalação e inicialização em um comando

No Termux nativo (ARM64), execute:

```sh
curl -fsSL https://raw.githubusercontent.com/brawlstarsarthurgg415-byte/umbrel-on-android/android-termux/platforms/android-termux/install-and-start.sh | bash
```

O script instala Node.js, Git, Go e utilitários; atualiza/clona este repositório
e o fork Moby/Termux; compila e inicia o Termux Engine; e inicia o backend
original do Umbrel com a interface web adaptada para celular. A instalação também cria o comando `umbrel` no Termux e inicia um console interativo. O console tenta abrir um proxy HTTP na porta padrão 80, para que o endereço seja simplesmente `http://umbrel.local` ou `http://IP-DO-APARELHO`, sem número de porta. Isso depende de o Android permitir que o Termux escute na porta 80. Em aparelhos sem essa permissão (comum sem root), o console avisa e mantém o fallback `:3000`; não é possível esconder essa porta apenas com DNS ou mDNS.

**Importante:** "Umbrel Mobile" nesta etapa é a interface web original servida
para o navegador do Android, não um APK nativo. O Termux Engine é iniciado como
serviço local, mas ainda não substitui o Docker Engine para apps Umbrel: faltam
execução de imagens OCI/rootfs, Compose, volumes e rede. Por segurança, o
instalador não configura `DOCKER_HOST` para uma API parcial e não afirma que
os apps Docker do catálogo já podem iniciar. Recursos sem suporte são mantidos
desativados em vez de simulados.

O console aceita `status`, `logs [n]`, `erros [n]`, `start`, `restart`, `stop`/`desligar`, `help` e `sair`. As mensagens de erro também aparecem no console enquanto o serviço executa. O comando `sair` encerra o serviço. Depois da instalação, basta executar `umbrel` para iniciar e abrir o console.

## Instalação inicial

Na raiz deste repositório, execute:

```bash
bash platforms/android-termux/install.sh
bash platforms/android-termux/doctor.sh
```

O instalador instala somente ferramentas de base pelo gerenciador oficial do Termux. Ele não instala Docker, não altera o Android e não solicita root.

## O que o diagnóstico verifica

- Se está rodando no Termux nativo.
- Arquitetura do processador.
- Node.js, npm, Git, curl e jq.
- Versão do Android, quando disponível.
- Espaço livre no diretório pessoal.

## Abrir a interface original do Umbrel

A interface web original pode ser iniciada separadamente do backend para validar
o build e a renderização no navegador do Android:

```sh
bash platforms/android-termux/ui-dev.sh
```

Na primeira execução o script instala as dependências da UI. No modo Termux ele
omite a transformação de miniaturas SVG que depende do módulo nativo `sharp/libvips`,
incompatível com o ambiente Android/Bionic. Essa otimização visual específica fica
indisponível na prévia; os builds normais em Linux continuam usando o plugin. Depois, abra
`http://127.0.0.1:3000` no navegador do próprio aparelho. O Vite encaminha
`/trpc` para `http://127.0.0.1:3001`; para outro endereço, defina
`UMBREL_API_ORIGIN` antes de iniciar.

**Estado esperado nesta etapa:** o frontend pode ser servido, mas sem um backend
tRPC compatível a tela não terá dados, login ou ações funcionais. Isso valida
somente a camada visual e não significa que o Umbrel completo esteja funcionando.

## Prévia da UI com API bootstrap (experimental)

O comando `ui-dev.sh` inicia também `backend/bootstrap.mjs` na porta 3001.
Essa API responde somente aos quatro pedidos públicos de inicialização
(`user.isLoggedIn`, `user.language`, `user.wallpaper` e `system.status`)
para a interface não receber `ECONNREFUSED` durante o primeiro carregamento.
Ela retorna estado de sessão não autenticado e dados cosméticos padrão.

**Isso não é o backend real do Umbrel.** Login, cadastro, armazenamento de
contas, apps, arquivos, WebSockets, métricas completas e ações de sistema não
estão implementados. Procedimentos desconhecidos retornam HTTP 501 em vez de
simular sucesso. O endpoint `/health` informa explicitamente esse modo limitado.
O serviço escuta somente em `127.0.0.1`; não o exponha à rede.

## Execução híbrida por componente (experimental)

O manifesto de um app pode declarar `runtimeComponents` para separar processos nativos Termux, processos Linux em rootfs via PRoot e processos QEMU. No Android, o ciclo de instalar/iniciar/parar/reiniciar de apps com esse manifesto usa o supervisor por componente e não tenta iniciar o Docker Compose global. O instalador inclui o pacote `proot`.

- `native-termux`: executa um binário/script ARM64 incluído no diretório do app.
- `linux-userspace`: executa o entrypoint dentro do rootfs declarado, usando PRoot; isso **não** fornece kernel Linux próprio nem isolamento de VM.
- `qemu-vm`: inicia uma VM QEMU ARM64 ou x86_64 com disco QCOW2 persistente, rede NAT básica e kernel/initrd ou firmware fornecido pelo pacote do app. A emulação x86_64 usa TCG no ARM64 e pode ser lenta. O supervisor gerencia o processo e registra logs; ainda não há download automático de imagens de sistema, console interativo integrado, snapshots, bridge de rede nem retomada de VMs após reinício do Umbreld.

Cada componente inicia separadamente; dependências são iniciadas antes dos componentes que dependem delas. Componentes com runtime indisponível são registrados como falha sem impedir que componentes independentes iniciem. No Android, apps do catálogo que não declaram `runtimeComponents` são recusados na revisão/instalação/atualização em vez de provocar chamadas Docker que não existem no Termux; portanto, o catálogo original ainda não é totalmente compatível. O manifesto QEMU exige uma fonte de boot e os caminhos de disco, kernel, initrd e firmware são limitados às pastas do app. Esta integração continua experimental: CI não substitui teste real em Android/ARM64.

## Limitações conhecidas nesta fase

- O umbrelOS completo ainda não inicia diretamente no Termux.
- Serviços que dependem de systemd, D-Bus do host, privilégios de kernel ou Docker precisam de substitutos ou adaptações específicas.
- Aplicativos do catálogo Umbrel não são automaticamente compatíveis com Android.
- O endereço `.local` é anunciado por um respondedor mDNS experimental; Android, roteadores e pontos de acesso podem bloquear multicast. A URL sem porta também depende de o Android permitir escutar na porta 80; sem isso, use o IP/hostname com a porta 3000 que o console mostrar.
- O painel original só será conectado depois de identificarmos e adaptarmos as dependências do `umbreld` e da UI.

## Próximas etapas

1. Validar o arranque do Umbreld, dependências nativas e ciclo de vida de apps em um Android ARM64 real.
2. Expor uma sondagem real de capacidades Termux/PRoot/QEMU e impedir tentativas em backends indisponíveis.
3. Completar o gestor de VMs QEMU com imagem de sistema, console, recuperação e testes de desempenho no aparelho.
4. Adicionar certificação criptográfica obrigatória aos pacotes de atualização protegidos; SHA-256 sozinho verifica integridade, não autenticidade.
5. Ampliar os testes de recuperação, portas, dependências e falhas de processo.

## Integração com o motor de execução

O produto principal continua sendo o Umbrel adaptado para Android. O projeto
auxiliar Moby/Termux fornece uma camada experimental para imagens OCI e processos
via PRoot; ele não é Docker Engine completo e não oferece isolamento de
containers. A integração e os limites técnicos estão documentados em
[MOBY_INTEGRATION.md](MOBY_INTEGRATION.md).

## Segurança

Não coloque tokens do GitHub, senhas ou chaves privadas nos scripts. Se futuramente forem necessários tokens para CI, use GitHub Actions Secrets com permissões mínimas.


## Backend original Umbreld em modo Android (experimental)

O modo abaixo inicia o **código original do Umbreld**, incluindo o servidor Express,
as rotas tRPC originais, autenticação e armazenamento de estado. Não é o
bootstrap HTTP simplificado. Para evitar operações no sistema Android, o perfil
inicial ignora migrações do UmbrelOS, D-Bus/systemd, LAN ingress/nftables,
Docker/apps, operações de energia e módulos de hardware.

Instale as dependências conforme o fluxo normal do monorepo e execute:

```sh
UMBREL_ANDROID_TERMUX=1 UMBREL_DATA_DIR="$HOME/umbrel-data" \
  npm --prefix packages/umbreld run start -- \
  --data-directory "$HOME/umbrel-data" --port 3001 --log-level verbose
```

O servidor original escuta em `127.0.0.1`. Este primeiro perfil é intencionalmente
limitado: rotas que dependam de módulos não iniciados ou Docker ainda podem falhar.
Não instale apps nem use operações de sistema até que cada capacidade tenha um
adaptador Android testado. O modo não fornece isolamento de containers.

## Atualizações do Umbrel Mobile

O atualizador de releases do UmbrelOS é bloqueado no Android: ele instala imagens
e scripts destinados ao sistema operacional UmbrelOS, podendo danificar uma
instalação Termux. O Android usa atualizações próprias, provenientes das branches
`android-termux` dos repositórios Umbrel e Moby/Termux.

No Android, a tela **Configurações → Atualização de software** apenas consulta os dois repositórios `android-termux` e mostra se há uma versão disponível. **O Umbrel Mobile não se atualiza sozinho**: a instalação só pode começar depois que a pessoa tocar em “Instalar agora”; o backend exige um sinal explícito dessa confirmação e rejeita chamadas sem ele. Ao confirmar, o console supervisor interrompe os serviços, aplica somente os commits mostrados na verificação, recompila o motor, reinstala dependências, executa TypeScript typecheck e inicia novamente o Umbrel Mobile. Se a validação falhar depois da troca de código, o script tenta restaurar os commits anteriores. Os dados ficam separados do código. Esse bloqueio vale somente para a atualização do próprio Umbrel Mobile; não altera o mecanismo de atualização dos aplicativos da loja nem o mecanismo independente do Moby.

O atualizador de releases do UmbrelOS continua bloqueado no Android. O fluxo Mobile é experimental e ainda precisa de testes reais no aparelho; não é uma atualização transacional de APK/serviço e não substitui backups dos dados.



## Backup, rollback e reset pelo console

No console interativo iniciado com `umbrel`, estão disponíveis:

| Comando | Ação |
|---|---|
| `backup` | Para os serviços, cria backup local verificado e inicia o Umbrel novamente |
| `rollback` | Faz um backup de segurança do estado atual e restaura o último backup |
| `rollback /caminho/do/backup` | Restaura um backup específico |
| `reset CONFIRMAR` | Faz backup, arquiva a instalação atual e prepara uma instalação limpa |

Os backups ficam em `~/.local/share/umbrel-termux/backups`; o arquivo `LATEST`
aponta para o backup mais recente. Cada snapshot inclui os dois repositórios
(inclusive alterações locais no diretório de trabalho), histórico Git, dados
`umbrel-data`, configurações Termux, dependências instaladas, binário do motor
e dados persistentes do Termux Engine. Os arquivos recebem SHA-256 e são
verificados antes de qualquer restauração.

O rollback mantém a instalação e os dados que estavam ativos antes da operação
com o sufixo `.before-rollback-<data>`. O reset preserva a instalação antiga
em `~/.local/share/umbrel-termux/reset-archives` e mantém a pasta de backups.
O reset pede a palavra de confirmação literal `CONFIRMAR`; sem ela não executa
a reinstalação. Nenhuma operação promete recuperação se o armazenamento físico
falhar ou se o Android encerrar o processo durante uma gravação; mantenha espaço
livre e não remova manualmente os backups.
