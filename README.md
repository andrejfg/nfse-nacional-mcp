# NFS-e Nacional MCP

[![CI](https://github.com/andrejfg/nfse-nacional-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/andrejfg/nfse-nacional-mcp/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-339933)](https://nodejs.org)
[![Licença: MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-yellow)](LICENSE)

Emita nota fiscal de serviço conversando com o seu assistente de IA. Um servidor
[MCP](https://modelcontextprotocol.io) que roda na sua máquina, fala direto com o Sistema Nacional
NFS-e e usa o seu certificado A1.

```txt
Quero emitir uma nota.
```

```txt
Copia a nota do mês passado para a Empresa Exemplo e testa em homologação.
```

```txt
Quanto eu faturei em 2026? Tem alguma nota cancelada?
```

> [!WARNING]
> Nota fiscal tem efeito tributário. Confira a prévia e, na dúvida, fale com o seu contador. O
> software vem sem garantia e não tem vínculo com o governo.

## Destaques

- **Pergunta em vez de exigir formulário.** Conduz a nota do zero em rodadas curtas e sugere cliente,
  valor, descrição e código do serviço a partir das suas notas.
- **Você confirma, não a IA.** Em produção, emitir e cancelar dependem do seu aceite.
- **Não duplica.** Repetir uma emissão que caiu recupera a mesma nota, e você é avisado se o cliente
  já tem nota no mês.
- **Prévia em PDF** antes de emitir, e teste em homologação, sem valor fiscal.
- **Certificado local.** Só é usado na conexão com o governo.

## Requisitos

- Node.js 20 ou mais novo
- Certificado digital **A1** (`.pfx` ou `.p12`). O A3, de cartão ou token, não funciona
- Município aderente ao Sistema Nacional NFS-e
- Claude Code, Claude Desktop, Cursor, VS Code, Codex, Hermes ou outro cliente MCP

## Instalação

**1. Baixe o servidor**

```bash
git clone https://github.com/andrejfg/nfse-nacional-mcp.git
cd nfse-nacional-mcp
npm ci
npx puppeteer browsers install chrome   # só para gerar os PDFs
```

**2. Guarde a senha do certificado** num arquivo que só você lê. Ela não aparece ao digitar:

```bash
read -rs S; (umask 077; printf %s "$S" > ~/.nfse-senha); unset S
```

No Windows, crie o arquivo num editor de texto, só com a senha, na sua pasta de usuário. Não envie a
senha pelo chat do assistente.

**3. Registre no seu cliente.** A **configuração padrão** serve para a maioria:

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

Use caminhos completos. No Windows, escreva as barras em dobro (`C:\\pasta`).

<details>
<summary><b>Claude Code</b></summary>

Dentro da pasta do projeto:

```bash
claude mcp add -s user nfse \
  -e NFSE_CERTIFICADO=/caminho/certificado.pfx \
  -e NFSE_SENHA_ARQUIVO=$HOME/.nfse-senha \
  -- node "$PWD/server.mjs"
```

</details>

<details>
<summary><b>Claude Desktop</b></summary>

Em Configurações → Desenvolvedor → Editar configuração, cole a configuração padrão e reinicie o
aplicativo.

</details>

<details>
<summary><b>Codex</b></summary>

Em `~/.codex/config.toml`:

```toml
[mcp_servers.nfse]
command = "node"
args = ["/caminho/nfse-nacional-mcp/server.mjs"]
env = { NFSE_CERTIFICADO = "/caminho/certificado.pfx", NFSE_SENHA_ARQUIVO = "/caminho/.nfse-senha" }
```

</details>

<details>
<summary><b>Cursor</b></summary>

Cole a configuração padrão em `~/.cursor/mcp.json`.

</details>

<details>
<summary><b>Hermes</b></summary>

Dentro da pasta do projeto:

```bash
hermes mcp add nfse --command node \
  --env NFSE_CERTIFICADO=/caminho/certificado.pfx NFSE_SENHA_ARQUIVO=$HOME/.nfse-senha \
  --args "$PWD/server.mjs"
hermes config set mcp_servers.nfse.timeout 600   # tempo para você responder à confirmação
```

No WhatsApp e no Telegram, a confirmação chega como mensagem: responda `/approve` em até 5 minutos.

</details>

<details>
<summary><b>VS Code</b></summary>

Em `.vscode/mcp.json`, use a configuração padrão trocando `mcpServers` por `servers`.

</details>

**4. Confira.** Peça *"liste minhas notas deste ano"*, que é só leitura. Se faltar algo, o erro diz o
quê.

> [!NOTE]
> A instalação foi testada no Claude Code e no Hermes. Em cliente que não sabe pedir confirmação ao
> usuário, tudo funciona, menos emitir e cancelar em produção.

## Como é a conversa

```txt
Você        Quero emitir uma nota.

Assistente  Qual é a intenção: cobrança mensal, serviço avulso, corrigir uma nota ou cliente no
            exterior? E para quem é? Sua última nota foi para a Empresa Exemplo.

Você        Mensal, para a Empresa Exemplo.

Assistente  Ela já tem a nota nº 7 em dezembro, de R$ 1.000,00. É outra cobrança? Se for igual,
            posso copiar. Senão, me diga o que foi feito, o valor, a data e a cidade.

Você        É outra. Treinamento da equipe, R$ 500, ontem, em Belo Horizonte.

Assistente  Qual serviço descreve melhor? Sugiro "Instrução e treinamento". O cliente vai reter ISS
            ou imposto federal? A alíquota do Simples continua 6%?

Você        Pode usar as sugestões. Sem retenção.

Assistente  Aqui está a prévia em PDF, em homologação. Posso emitir o teste?
```

Nada é preenchido sem a sua resposta. A nota real só sai depois de aprovada a prévia e aceita a
confirmação.

## Ferramentas

<details>
<summary><b>Consultar</b></summary>

- **listar_notas**: notas emitidas e recebidas, inclusive as feitas no portal, com total e canceladas. Só leitura.
  - `competencia`: texto. AAAA-MM ou AAAA; omita para todas
  - `papel`: `emitida`, `recebida`, `todas`. Padrão: `emitida`
  - `ambiente`: `homologacao`, `producao`. Padrão: `producao`

- **baixar_nota**: XML, PDF e eventos de uma nota. Só leitura.
  - `chave` **(obrigatório)**: texto. Chave de acesso da nota (50 posições)
  - `ambiente`: `homologacao`, `producao`. Padrão: `producao`

- **consultar_municipio**: adesão, serviços, alíquotas, regimes especiais, benefício e retenções de um município. Só leitura.
  - `consulta` **(obrigatório)**: `convenio`, `servicos`, `aliquota`, `historico_aliquotas`, `regimes_especiais`, `beneficio`, `retencoes`, `excecoes_retencao`
  - `municipio` **(obrigatório)**: texto. Código IBGE
  - `competencia`: texto. AAAA-MM-DD; omita para hoje
  - `servico`: texto. 9 dígitos: código nacional (6) + municipal (3). Para aliquota, historico_aliquotas e regimes_especiais
  - `beneficio`: texto. Número do benefício municipal
  - `busca`: texto. Filtra servicos por código ou trecho da descrição (até 50 resultados)

</details>

<details>
<summary><b>Preparar</b></summary>

- **preparar_nota**: nota do zero, por perguntas e respostas. Devolve a próxima rodada de perguntas ou o rascunho com a prévia. Não emite.
  - `ambiente`: `homologacao`, `producao`. Padrão: `homologacao`
  - Intenção: `intencao`, e na correção `nota_substituida`, `motivo_substituicao` e `justificativa`
  - Cliente: `tomador` (CNPJ ou CPF) e, se a busca não achar, `tomador_nome` e endereço
  - Serviço: `descricao`, `valor`, `competencia`, `local_prestacao` e `servico`
  - Impostos: `percentual_tributos`, `iss_retido`, `aliquota_iss` e `retencao_federal`
  - Só na primeira nota: `municipio`, `regime` e `inscricao_municipal`

- **preparar_copia**: rascunho e prévia a partir de uma nota existente. Não emite.
  - `chave`: texto. Chave da nota original, buscada em produção
  - `xml`: texto. Caminho do XML da nota original, no lugar da chave
  - `ambiente` **(obrigatório)**: `homologacao` (sem valor fiscal) ou `producao` (nota real)
  - `valor`: número. Novo valor do serviço em R$; omita para manter
  - `descricao`: texto. Nova descrição do serviço; omita para manter
  - `competencia`: texto. AAAA-MM-DD; omita para hoje

</details>

<details>
<summary><b>Emitir e cancelar</b></summary>

- **emitir**: emite um rascunho. Em produção, pede a sua confirmação.
  - `rascunho` **(obrigatório)**: texto

- **cancelar_nota**: cancela uma nota, sem volta. Em produção, pede a sua confirmação.
  - `chave` **(obrigatório)**: texto. Chave de acesso da nota (50 posições)
  - `ambiente` **(obrigatório)**: `homologacao` (sem valor fiscal) ou `producao` (nota real)
  - `motivo` **(obrigatório)**: `erro_emissao`, `servico_nao_prestado`, `outros`
  - `justificativa` **(obrigatório)**: texto

</details>

## Configuração

| Variável | Descrição | Padrão |
|---|---|---|
| `NFSE_CERTIFICADO` | Caminho do certificado A1 | obrigatória |
| `NFSE_SENHA_ARQUIVO` | Arquivo com a senha | obrigatória, ou `NFSE_SENHA` |
| `NFSE_SENHA` | A senha, no lugar do arquivo | |
| `NFSE_PASTA` | Onde gravar rascunhos, XML e PDF | `~/nfse` |
| `NFSE_SEM_CONFIRMACAO` | `1` dispensa a confirmação em produção | |
| `PUPPETEER_EXECUTABLE_PATH` | Navegador usado no PDF | o do Puppeteer |

No Linux ARM não há Chrome do Puppeteer: instale o Chromium do sistema e aponte
`PUPPETEER_EXECUTABLE_PATH` para ele. Sem navegador, só o PDF deixa de funcionar.

## Segurança e privacidade

- **Confirmação:** em produção, o servidor pergunta direto a você, pelo recurso _elicitation_ do MCP.
  O assistente não consegue responder no seu lugar.
- **`NFSE_SEM_CONFIRMACAO=1`** desliga essa proteção. A partir daí, só a instrução dada ao assistente
  impede uma emissão indevida.
- **Certificado e senha** são lidos do disco a cada uso e nunca passam pela conversa.
- **Dados das notas** passam pelo assistente que você usa e ficam gravados em `NFSE_PASTA`, com
  leitura só para o seu usuário no macOS e no Linux.
- **Consultas externas:** ao criar uma nota do zero, o CNPJ do cliente vai para a
  [BrasilAPI](https://brasilapi.com.br) ou o CEP para o [ViaCEP](https://viacep.com.br), para
  completar o endereço.

## Limitações

- Do zero, só para empresas do **Simples Nacional e MEI**, com cliente no Brasil e sem retenção
  federal. Obras e eventos também não. Nesses casos, copie uma nota existente ou use o portal.
- Código do serviço, alíquota e retenções são decisão sua: o servidor sugere, não garante.
- Não muda só o valor de uma cópia quando a nota tem retenções ou descontos em reais: recusa e explica.
- Deduções do layout 1.01 não existem no atual. `camposPerdidos` avisa; confira o imposto.

## Desenvolvimento

```bash
npm ci
npm test   # sem certificado e sem rede
```

Use só dados fictícios em testes, exemplos e issues: nada de CNPJ, chave ou XML de nota real. A
comunicação com o governo fica no SDK
[`nfse-nacional`](https://github.com/andrejfg/gerador-nfse-nacional-bun).

## Licença

[MIT](LICENSE)
