# Integração Umbrel Android ↔ Moby Termux

Este documento define a integração entre o projeto principal `umbrel-on-android`
e o fork auxiliar `moby-for-umbrel-on-android`.

## Objetivo do produto

O produto final é uma experiência Umbrel utilizável no Android/Termux. O fork
Moby é uma dependência de execução experimental, não o produto final e não deve
ser apresentado como Docker Engine completo.

## Repositórios e branches

- Umbrel: https://github.com/brawlstarsarthurgg415-byte/umbrel-on-android/tree/android-termux
- Moby: https://github.com/brawlstarsarthurgg415-byte/moby-for-umbrel-on-android/tree/android-termux

## Arquitetura-alvo

1. **Umbrel UI**: preservar a interface original e servi-la localmente no Android.
2. **Umbrel Android platform provider**: substituir integrações de host indisponíveis
   (systemd, D-Bus do host, power control, lsblk/mount, cgroups e métricas Linux).
3. **Umbrel service/app adapter**: traduzir somente o subconjunto de operações de
   aplicativos que o backend consegue executar e reportar status reais.
4. **Moby Termux compatibility runtime**: baixar imagens OCI ARM64, preparar rootfs,
   expor volumes e iniciar processos Linux compatíveis por PRoot.
5. **Termux/Android**: kernel e sandbox reais do aparelho.

## Limite de segurança e compatibilidade

PRoot não cria namespaces, cgroups, rede bridge, mounts privilegiados ou uma
fronteira de isolamento. Um processo executado por PRoot continua sendo um
processo da aplicação Termux, com permissões do usuário do app. Nunca chamar
esses processos de containers isolados.

O dispositivo de referência confirmou falha na criação de user/mount/PID
namespaces sem root. O teste direto confirmou que PRoot consegue executar o
shell do Termux com `PROOT_NO_SECCOMP=1` e bind gravável; isso ainda não prova
que uma imagem OCI Linux completa ou um aplicativo Umbrel funcione.

## Contrato de integração

Até existir uma API Docker suficientemente compatível, Umbrel não deve apontar
`dockerode` nem o socket Docker original para um shim incompleto. A integração
deve usar um adapter explícito com operações e capacidades declaradas:

- `checkCapabilities()`: informa capacidades disponíveis e ausentes.
- `pullImage(image, platform)`: apenas OCI images suportadas, priorizando
  `linux/arm64`.
- `startService(spec)`: inicia processo via PRoot, sem alegar isolamento.
- `stopService(id)`: encerra o processo/grupo e confirma o encerramento.
- `getServiceStatus(id)`: retorna estado observado, nunca inferido.
- `getServiceLogs(id)`: entrega logs persistentes.
- `unsupportedFeatures`: lista recursos recusados, como privileged, devices,
  host mounts, Docker socket, network bridge, cgroups e dependências de systemd.

Cada operação deve retornar erro explícito quando não suportada. Não converter
falha de preparação em sucesso parcial.

## Ordem de implementação

1. Estabilizar o runner PRoot e o supervisor no Moby; testar no Android real.
2. Fazer o Compose validar todos os serviços antes de iniciar qualquer um.
3. Criar testes de integração com uma imagem OCI ARM64 mínima, volumes e logs.
4. Implementar o adapter no Umbrel sem alterar o comportamento upstream Linux.
5. Adaptar os módulos Umbrel de métricas, armazenamento, rede e ciclo de vida.
6. Iniciar backend Umbrel e UI local; testar instalação, reinício e persistência.
7. Só depois avaliar quais apps do catálogo podem ser habilitados individualmente.

## Estado atual

- A camada Android do Umbrel ainda é inicial; não inicia o umbrelOS completo.
- O Moby fork contém parser Compose, OCI pull/rootfs, runner PRoot e supervisor,
  mas não é Docker Engine completo nem oferece Docker API compatível.
- O teste PRoot feito no S23+ comprovou execução do shell Termux e escrita em
  bind com `PROOT_NO_SECCOMP=1`; o teste de imagem OCI real continua pendente.
- A integração Umbrel ↔ Moby descrita aqui é um contrato de trabalho, ainda não
  uma integração funcional concluída.

## Critério para declarar o primeiro marco funcional

O marco só será considerado concluído quando o aparelho conseguir, de forma
repetível: baixar uma imagem OCI ARM64 conhecida, montar um volume persistente,
executar um serviço de teste, consultar seu estado, ler logs, pará-lo e iniciá-lo
novamente; depois, o Umbrel backend deve usar o adapter e servir a UI local.
