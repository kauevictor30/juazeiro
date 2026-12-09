# Roteiro do vídeo (máx. 3 min)

Objetivo: mostrar em 3 minutos as quatro coisas que o bounty pede: **deploy via Caatinga**, **IDs vindos
dos artifacts**, **o serviço continua rodando durante o upgrade** e **tratamento de falhas**.

## Preparação (antes de gravar, fora do vídeo)

O contrato atual já está na v2. Para gravar o upgrade v1 → v2 desde o início, crie uma instância v1 nova:

```bash
# caatinga.config.ts → buildFeatures: []
npx ctg deploy oracle --network testnet --source deployer --upgrade
rm -f data/juazeiro.db         # começa o indexador do zero, deixa os logs limpos
```

Monte o terminal em **3 painéis**:

| Painel | Conteúdo |
| --- | --- |
| A (grande, à esquerda) | logs do serviço |
| B (direita, em cima) | comandos `ctg` |
| C (direita, embaixo) | `curl` na API |

Use o feed `mock` com rodadas de 10 s. Assim o vídeo não depende do limite de requisições do CoinGecko
(HTTP 429) e sempre aparece movimento na tela. Diga isso na narração; é honesto e mostra que você conhece o problema.

## Roteiro

### 0:00 – 0:20 · O problema
**Tela:** README aberto na tabela de componentes.
**Fala:** "O Caatinga resolve deploy e artifacts, e a própria documentação dele diz que o escopo termina no
contract ID resolvido. Um back-end que roda 24 horas precisa sobreviver quando esse contrato muda. Esse é o Juazeiro."

### 0:20 – 0:45 · Subindo o serviço
**Painel A:**
```bash
JUAZEIRO_SIGNER_IDENTITY=backend-server JUAZEIRO_PRICE_SOURCE=mock \
  JUAZEIRO_ROUND_MS=10000 JUAZEIRO_GUARD_INTERVAL_MS=1000 npm start
```
**Mostrar:** `[artifacts] loaded` com o contractId, `WRITES ENABLED`, `queued → signed + persisted → confirmed`.
**Painel C:** `cat caatinga.artifacts.json | head -12`
**Fala:** "Nenhum ID está no código. O serviço lê o artifacts com o readArtifacts do próprio Caatinga, que já valida o schema."

### 0:45 – 1:30 · Upgrade in-place com o serviço rodando ⭐
**Painel B:** troque para `buildFeatures: ["--features", "v2"]` e rode
```bash
npx ctg upgrade oracle --network testnet --source deployer
```
**Mostrar no painel A** (é o momento principal do vídeo, deixe na tela):
```
WRITES PAUSED: on-chain WASM differs from artifacts
artifact changed — hot-swapping without restart  wasmHash a1222b… -> 5cce7f…
WRITES ENABLED: ledger matches artifacts
```
**Painel C:** `curl -s localhost:8790/v1/prices/latest` → `"payload_version": 2`
**Fala:** "O ctg upgrade troca o WASM na blockchain antes de atualizar o artifacts. Nessa janela, o Upgrade
Guard percebe que o hash da blockchain não bate com o do artifacts e pausa só as escritas. Quando o
artifacts alcança a blockchain, ele retoma sozinho. Sem restart."

### 1:30 – 2:00 · Redeploy: o ID muda
**Painel B:**
```bash
npx ctg deploy oracle --network testnet --source deployer --upgrade
```
**Painel A:** `contractId <antigo> -> <novo>`, `following lineage of N contract id(s)`, a próxima rodada já vai para o ID novo.
**Painel C:** `curl -s localhost:8790/v1/lineage`
**Fala:** "Com um contract ID novo, o serviço troca sozinho, e o indexador segue a linhagem inteira pelo
history do artifacts. A série de preços não quebra."

### 2:00 – 2:45 · Falhas
Corte para uma gravação feita antes (ou rode ao vivo, se der tempo):
1. **RPC instável:** `npm run flaky-rpc` + `curl "localhost:8799/__flaky?rate=0.5"` → logs `simulate retry 1 in 340ms` … `confirmed (recovered by hash)`.
2. **RPC fora do ar:** `curl localhost:8799/__down` → `curl localhost:8790/health` mostra `"writes": "paused", "reads": "enabled"`. Depois `__up` e a fila esvazia sozinha.
3. **Crash entre assinar e enviar:** `JUAZEIRO_FAULT_CRASH_AFTER_SIGN=1 npm start` → o processo morre. Reinicie e mostre `recovering 1 unfinished job` → `resending the SAME envelope` → `confirmed` **com o mesmo hash**.

**Fala:** "São três camadas de idempotência: a chave no banco, o envelope assinado gravado antes do envio
e o próprio contrato, que rejeita rodada repetida. Um crash nunca gera transação duplicada."

### 2:45 – 3:00 · Fechamento
**Tela:** `docs/FRICTION_LOG.md` rolando rápido.
**Fala:** "Encontrei oito atritos, e o principal é que a versão do SDK que o Caatinga considera testada não lê a testnet atual. Está tudo no friction log. Repositório no link."

## Dicas de gravação

- Fonte do terminal em **16 px ou mais**: os juízes podem assistir no celular.
- Use `LOG_FORMAT` padrão (colorido); `PAUSED` em amarelo destaca sozinho.
- Ensaie o upgrade uma vez. O `ctg upgrade` leva cerca de 30–60 s compilando, então corte essa espera na edição.
- Se passar de 3 min, corte primeiro a seção de falhas para só o crash: é a prova de idempotência mais forte.
