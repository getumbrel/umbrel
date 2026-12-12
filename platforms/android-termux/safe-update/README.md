# Atualização assinada e pastas protegidas

Rode todos os comandos no prompt normal do Termux (`~ $`), **não** no console `umbrel>`.

## Como funciona
1. Você envia código para a branch `android-termux`.
2. O GitHub Actions roda a **política** (nenhum script pode ter comando que apague dados) e os **testes**.
3. Só se tudo passar, ele monta o pacote e **assina** com uma chave secreta guardada no GitHub. Sem a assinatura o celular recusa.
4. No celular, `umbrel-update install` confere a assinatura, o SHA-256 e o conteúdo do pacote, faz **backup dos dados**, instala numa pasta nova e troca de versão de uma vez. Se a versão nova não ficar saudável, volta sozinha para a anterior.

## Configurar (uma vez)
```
bash platforms/android-termux/safe-update/make-signing-key.sh
```
Siga os 2 passos que ele mostra (chave pública no repositório, chave privada no segredo `UPDATE_SIGNING_KEY` do GitHub). Nunca poste a chave privada no chat.

## Instalar o comando no celular (uma vez)
```
pkg install -y openssh curl tar coreutils
curl -fsSL https://raw.githubusercontent.com/brawlstarsarthurgg415-byte/umbrel-on-android/android-termux/platforms/android-termux/safe-update/bootstrap.sh | bash
```

## Usar
```
umbrel-update check
umbrel-update install
umbrel-update rollback
umbrel-update status
```
Para reverter automaticamente quando a versão nova não responder: `UA_RESTART_CMD='<comando que reinicia o Umbrel>' umbrel-update install`.

## Pastas protegidas
Protegidas: `~/umbrel-data`, `~/umbrel-android/backups`, `~/umbrel-android/keys`.
- Todo código de atualização apaga **só** pela função `ua_rm`, que recusa essas pastas, as pastas que as contêm, a casa (`$HOME`), `/` e atalhos que apontem para elas.
- A atualização nunca escreve nos dados; só lê para o backup (antes de cada troca; guarda os 3 últimos).
- A única forma de apagar é `umbrel-uninstall`: exige terminal real e duas frases digitadas. Os dados só somem com a segunda frase.

**O que isso NÃO garante:** sem root, o Android não tem como tornar uma pasta realmente imutável. Um programa malicioso rodando como o mesmo usuário ainda poderia apagá-la. A proteção cobre bugs e acidentes nos scripts de atualização e pacotes não aprovados (que são barrados pela assinatura).

## Testes
`bash platforms/android-termux/safe-update/tests/run.sh` (Linux/CI; assinaturas e tar reais). Cobrem: assinatura boa/adulterada/outra chave/ausente, pacotes com `..`, caminho absoluto e links perigosos, downgrade, proteção de pastas, falha de saúde com rollback, trava contra duas atualizações, dados idênticos byte a byte.

## Ainda não feito / precisa do aparelho
- **Não testado no Termux real** (S23+). Dependências: `openssh` (ssh-keygen), `curl`, `tar`, `coreutils`, `nodejs`.
- O `install-and-start.sh` ainda usa `git pull`; falta fazê-lo iniciar a partir de `~/umbrel-android/current`. Por isso este sistema ainda não substitui o fluxo atual.
- O pacote ainda não inclui a interface já compilada nem `node_modules`; o problema de memória do build da interface continua aberto.
- `UA_RESTART_CMD` e a verificação de saúde (portas 3000/3001) precisam ser ajustados ao jeito que o Umbrel é iniciado.
