# nfse-nacional-mcp

Servidor MCP local para trabalhar com a **NFS-e nacional** conversando com o seu assistente:
criar uma nota respondendo a perguntas, copiar a do mês passado, listar, emitir e cancelar. Usa o SDK
[`nfse-nacional`](https://github.com/andrejfg/gerador-nfse-nacional-bun).

O certificado fica na sua máquina e só é usado na conexão com o governo. Os dados das notas
passam pelo assistente que você usa. Ao criar uma nota do zero, o CNPJ ou o CEP do cliente
é consultado em serviços públicos (veja [Uso](#uso)).

> **Aviso:** nota fiscal tem efeito tributário. Confira a prévia e, na dúvida, fale com o seu
> contador. O software vem sem garantia (licença MIT) e não tem vínculo com o governo.

## Ferramentas

| Ferramenta | O que faz |
|---|---|
| `listar_notas` | Notas emitidas e recebidas, inclusive as feitas no portal, com total e canceladas |
| `baixar_nota` | XML, PDF e eventos de uma nota |
| `consultar_municipio` | Adesão, serviços, alíquotas, regimes, benefício e retenções do município |
| `preparar_nota` | Nota do zero, por perguntas e respostas, com prévia em PDF. Não emite |
| `preparar_copia` | Rascunho e prévia em PDF a partir de uma nota existente. Não emite |
| `emitir` | Emite um rascunho |
| `cancelar_nota` | Cancela uma nota |

## Segurança

- **Emitir e cancelar em produção exigem o seu aceite** numa caixa de confirmação do cliente
  MCP (_elicitation_). O assistente não consegue responder por você. Em cliente sem esse
  recurso, a operação é recusada.
- `NFSE_SEM_CONFIRMACAO=1` dispensa a confirmação. A partir daí, só a instrução dada ao
  assistente impede uma emissão indevida.
- Repetir `emitir` com o mesmo rascunho não duplica a nota, mesmo se a conexão caiu.
- As duas formas de preparar avisam se o tomador já tem nota no mês.

## Instalação

### 1. Baixe

Requer Node.js 20 ou mais novo, um certificado **A1** (`.pfx`) e município aderente ao Sistema
Nacional.

```bash
git clone https://github.com/andrejfg/nfse-nacional-mcp.git
cd nfse-nacional-mcp
npm ci
npx puppeteer browsers install chrome   # só para gerar os PDFs
```

No Linux ARM não há Chrome do Puppeteer: instale o Chromium do sistema e aponte
`PUPPETEER_EXECUTABLE_PATH` para ele. Sem navegador, tudo funciona menos o PDF.

### 2. Guarde a senha do certificado

Num arquivo que só você lê. No macOS e no Linux (a senha não aparece ao digitar):

```bash
read -rs S; (umask 077; printf %s "$S" > ~/.nfse-senha); unset S
```

No Windows, crie o arquivo com um editor de texto, só com a senha, dentro da sua pasta de
usuário. Não envie a senha pelo chat do assistente.

### 3. Registre no seu cliente

Rode os comandos dentro da pasta do projeto e troque o caminho do certificado.

**Claude Code**

```bash
claude mcp add -s user nfse \
  -e NFSE_CERTIFICADO=/caminho/certificado.pfx \
  -e NFSE_SENHA_ARQUIVO=$HOME/.nfse-senha \
  -- node "$PWD/server.mjs"
```

**Hermes**

```bash
hermes mcp add nfse --command node \
  --env NFSE_CERTIFICADO=/caminho/certificado.pfx NFSE_SENHA_ARQUIVO=$HOME/.nfse-senha \
  --args "$PWD/server.mjs"
hermes config set mcp_servers.nfse.timeout 600   # tempo para você responder à confirmação
```

No WhatsApp e no Telegram, a confirmação chega como mensagem: responda `/approve` em até 5
minutos.

**Claude Desktop, Cursor e outros que usam `mcpServers`**

No Claude Desktop: Configurações → Desenvolvedor → Editar configuração. No Cursor:
`~/.cursor/mcp.json`. Use caminhos completos (no Windows, com `\\`) e reinicie o aplicativo.

```json
{
  "mcpServers": {
    "nfse": {
      "command": "node",
      "args": ["/caminho/nfse-nacional-mcp/server.mjs"],
      "env": {
        "NFSE_CERTIFICADO": "/caminho/certificado.pfx",
        "NFSE_SENHA_ARQUIVO": "/caminho/.nfse-senha"
      }
    }
  }
}
```

**Codex**, em `~/.codex/config.toml`

```toml
[mcp_servers.nfse]
command = "node"
args = ["/caminho/nfse-nacional-mcp/server.mjs"]
env = { NFSE_CERTIFICADO = "/caminho/certificado.pfx", NFSE_SENHA_ARQUIVO = "/caminho/.nfse-senha" }
```

A instalação foi testada no Claude Code e no Hermes. Se o seu cliente não souber pedir a
confirmação, listar, preparar e emitir em homologação funcionam, mas emitir e cancelar em
produção são recusados (veja [Segurança](#segurança)).

### 4. Confira

Peça ao assistente: *"liste minhas notas deste ano"*. É só leitura. Se der erro, a mensagem diz
o que falta: caminho do certificado, senha ou validade.

### Variáveis

| Variável | Descrição |
|---|---|
| `NFSE_CERTIFICADO` | Caminho do `.pfx` |
| `NFSE_SENHA_ARQUIVO` | Arquivo com a senha |
| `NFSE_SENHA` | A senha, no lugar do arquivo |
| `NFSE_PASTA` | Onde gravar rascunhos, XML e PDF (padrão `~/nfse`) |
| `NFSE_SEM_CONFIRMACAO` | `1` dispensa a confirmação em produção |
| `PUPPETEER_EXECUTABLE_PATH` | Chrome a usar no PDF, se o baixado não servir (ex.: Linux ARM) |

## Uso

> Quero emitir uma nota.

O servidor devolve as perguntas em rodadas curtas: intenção, cliente, serviço, valor, cidade e
impostos. Quando já existem notas, sugere cliente, valor, descrição, código e alíquota do
Simples, e avisa sobre nota repetida, valor fora do habitual ou mês encerrado. Nada é
preenchido sem a sua resposta.

Para completar nome e endereço do cliente, o CNPJ é consultado na
[BrasilAPI](https://brasilapi.com.br) e o CEP no [ViaCEP](https://viacep.com.br). Se elas
falharem, o servidor pergunta.

> Copia a nota 12 para este mês e testa em homologação.

O assistente encontra a nota, mostra a prévia e emite em homologação, sem valor fiscal.
Aprovado o teste, peça a emissão em produção.

## Limitações

- Do zero, só para empresas do **Simples Nacional e MEI**, com cliente no Brasil e sem retenção
  federal. Obras e eventos também não. Nesses casos, copie uma nota existente ou use o portal.
- Código do serviço, alíquota e retenções são decisão sua: o servidor sugere, não garante.
- Não muda só o valor quando a nota tem retenções ou descontos em reais: recusa e explica.
- Deduções do layout 1.01 não existem no atual. `camposPerdidos` avisa; confira o imposto.

## Desenvolvimento

`npm test` roda sem certificado e sem rede. Use só dados fictícios em testes e exemplos.
