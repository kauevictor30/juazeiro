<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/juazeiro-horizontal-dark.svg">
  <img src="docs/assets/brand/juazeiro-horizontal-light.svg" width="460" alt="Juazeiro — Oracle for Stellar">
</picture>

**Um relayer de oráculo + indexador de eventos para Soroban que continua no ar enquanto o contrato é atualizado.**

[![CI](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml/badge.svg)](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml)
[![Soroban](https://img.shields.io/badge/Soroban-testnet-7d00ff?logo=stellar&logoColor=white)](https://stellar.org/soroban)
[![Caatinga](https://img.shields.io/badge/Caatinga_CLI-3.14.1-2ea043)](https://caatinga.xyz)
[![Node](https://img.shields.io/badge/Node-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Rust](https://img.shields.io/badge/Rust-1.91.1%2B-b7410e?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Licença: MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)](LICENSE)

[English](README.md) · **Português**

[Início rápido](#-início-rápido) · [Demo de upgrade](#-demo-upgrade-com-o-serviço-rodando) · [Tratamento de falhas](#-demo-tratamento-de-falhas) · [Contratos implantados](#-implantado-na-testnet) · [Documentação](#-documentação)

</div>

---

Feito com [Caatinga](https://caatinga.xyz) para o Latam Caatinga Bounties, trilha *Backend, Automation & Agents*.

> 🌳 O juazeiro é a árvore da caatinga que continua verde durante a seca.
> Este serviço continua aceitando escritas durante os upgrades do contrato.

A própria documentação do Caatinga diz que o escopo dele termina nos "IDs de contrato resolvidos"; APIs HTTP e jobs
assíncronos ficam por conta da aplicação. O Juazeiro é essa camada de aplicação, feita para um backend que precisa
sobreviver a `ctg upgrade` e `ctg deploy --upgrade` sem reiniciar.

## 🧩 Componentes

```mermaid
flowchart LR
    A[caatinga.artifacts.json] -->|readArtifacts + hot reload| R[Registro de artefatos]
    R --> G[Upgrade Guard]
    R --> I[Indexador de linhagem]
    G -->|escrita liberada?| L[Relayer]
    L -->|tx assinada| S[(Soroban testnet)]
    S -.->|hash do WASM on-chain| G
    S -->|eventos| I
    L --> D[(Jobs no SQLite)]
    I --> D
    D --> H[API HTTP]
```

| Componente | O que faz |
| --- | --- |
| **Registro de artefatos** (`src/artifacts.ts`) | Lê o `caatinga.artifacts.json` com o `readArtifacts` do `@caatinga/core` (com validação de schema), recarrega o arquivo a quente e só troca para um snapshot *válido* (vale o último bom). Nenhum ID de contrato fica fixo no código. |
| **Upgrade Guard** (`src/guard.ts`) | Um disjuntor que falha fechado. Antes de cada escrita, compara o **hash do WASM on-chain** com o `wasmHash` do artefato. Se forem diferentes (upgrade em andamento) ou se não der para saber (RPC fora), as escritas pausam e as leituras continuam. Quando os dois voltam a bater, as escritas voltam sozinhas. |
| **Relayer** (`src/relayer.ts`) | Publica XLM/USD a cada rodada. Leituras velhas e picos isolados são barrados antes da assinatura (um movimento é aceito quando a leitura seguinte confirma). Usa estados de job com write-ahead (`queued → signed → sent → confirmed`). O envelope assinado é salvo **antes** de ser enviado. |
| **Indexador de linhagem** (`src/indexer.ts`) | Acompanha o ID de contrato atual **e todos os IDs do `history[]`**, então um redeploy não quebra a série de preços. Linhagens com mais de 5 IDs são divididas em vários filtros do `getEvents` (até 25). Marca cada evento com a versão do payload (v1/v2). |
| **API HTTP** (`src/api.ts`) | `/health`, `/v1/prices`, `/v1/prices/latest`, `/v1/lineage`, `/v1/jobs`, `POST /v1/rounds` (com `Idempotency-Key`). |

## 🔁 Idempotência em três camadas

1. **Chave primária no SQLite** sobre a chave de idempotência (`round:<slot>` ou `api:<Idempotency-Key>`). Reiniciar dentro de um slot nunca cria um segundo job.
2. **Envelope assinado persistido.** Depois de um crash, o serviço pergunta ao RPC sobre *aquele hash exato*. Se a tx nunca entrou, ele reenvia **os mesmos bytes**, e a rede descarta a duplicata.
3. **O próprio contrato** rejeita `round <= last_round` (`OracleError::StaleRound`). O relayer trata isso como "já aplicado", não como erro para tentar de novo.

As novas tentativas usam backoff exponencial com jitter e só valem para erros classificados como recuperáveis (transporte, `TRY_AGAIN_LATER`, `txBadSeq`). Erros do contrato nunca são repetidos às cegas.

## 🚀 Início rápido

Requisitos: Node 22+, Rust 1.91.1+ com `wasm32v1-none`, Stellar CLI ≥ 23 (testado com 27.1.0).

```bash
git clone https://github.com/kauevictor30/juazeiro && cd juazeiro
npm install
npm test                                   # contract (v1 + v2) + service unit tests
```

### Opção A: somente leitura contra o contrato já implantado (sem chaves)

Indexa o contrato que já está no `caatinga.artifacts.json` e serve a API. Nenhum signer é carregado,
o relayer não inicia e nada é escrito on-chain; `POST /v1/rounds` responde `503`.

```bash
JUAZEIRO_READ_ONLY=1 npm start
curl localhost:8790/health                 # "writes": "disabled (read-only)"
curl localhost:8790/v1/lineage
curl localhost:8790/v1/prices/latest
```

### Opção B: deploy completo

```bash
# Identities: secrets stay in the Stellar CLI keystore, never in this repo
stellar keys generate deployer --network testnet --fund
stellar keys generate backend-server --network testnet --fund
```

Coloque os seus endereços públicos no `caatinga.config.ts` (`ADMIN` = `stellar keys address deployer`,
`RELAYER` = `stellar keys address backend-server`), depois faça o deploy e suba o serviço:

```bash
npx ctg doctor --network testnet --source deployer
npx ctg build oracle
npx ctg deploy oracle --network testnet --source deployer

cp .env.example .env                       # git-ignored
JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
curl localhost:8790/health
```

> [!NOTE]
> Escrever no contrato que já está nos artefatos deste repo exige a chave do relayer em que ele confia,
> por isso a Opção B faz o seu próprio deploy (uns 5 minutos). A Opção A não precisa de chave.

## ⏫ Demo: upgrade com o serviço rodando

<p align="center"><img src="docs/assets/demo/upgrade.gif" width="900" alt="Upgrade in-place: escritas pausam, artefatos trocam a quente, escritas voltam"></p>

<p align="center"><img src="docs/assets/demo/redeploy.gif" width="900" alt="Redeploy: o serviço segue o novo ID de contrato e a linhagem"></p>

Terminal 1: `JUAZEIRO_SIGNER_IDENTITY=backend-server JUAZEIRO_GUARD_INTERVAL_MS=1000 npm start`

Terminal 2:

```bash
# 1. In-place upgrade to v2 (same contract ID, new WASM; v2 events also carry a timestamp)
#    edit caatinga.config.ts: buildFeatures: ["--features", "v2"]
npx ctg upgrade oracle --network testnet --source deployer
curl localhost:8790/v1/prices/latest          # payload_version: 2

# 2. Redeploy (new contract ID): the service follows it, the lineage keeps both
npx ctg deploy oracle --network testnet --source deployer --upgrade
curl localhost:8790/v1/lineage
```

O que o serviço registra no log (de [`docs/evidence/upgrade-while-running.log`](docs/evidence/upgrade-while-running.log)):

```
13:49:56 warn  [guard] WRITES PAUSED: on-chain WASM differs from artifacts — upgrade in progress ... {"artifacts":"a1222b…b3ca","ledger":"5cce7f…2aa5"}
13:49:57 warn  [artifacts] artifact changed — hot-swapping without restart {"wasmHash":"a1222b…b3ca -> 5cce7f…2aa5","upgradeStrategy":"in-place"}
13:49:57 info  [guard] WRITES ENABLED: ledger matches artifacts
...
13:51:16 warn  [artifacts] artifact changed — hot-swapping without restart {"contractId":"CALOIZ…65OG -> CD5UUK…SQMQ","upgradeStrategy":"redeploy"}
13:51:20 info  [indexer] following lineage of 2 contract id(s)
13:51:21 info  [relayer] round:179682428 signed + persisted (write-ahead) {"contractId":"CD5UUK…SQMQ"}
```

## 💥 Demo: tratamento de falhas

<p align="center"><img src="docs/assets/demo/failures.gif" width="900" alt="RPC instável e fora do ar: retries, guard fail-closed, backlog drena"></p>

<p align="center"><img src="docs/assets/demo/crash.gif" width="900" alt="Crash depois de assinar: o mesmo envelope é reenviado, sem duplicata"></p>

```bash
npm run flaky-rpc                                            # terminal A: proxy on :8799
JUAZEIRO_RPC_URL=http://localhost:8799 JUAZEIRO_PRICE_SOURCE=mock \
  JUAZEIRO_SIGNER_IDENTITY=backend-server npm start          # terminal B
curl "localhost:8799/__flaky?rate=0.5"                       # 50% of RPC calls fail
curl localhost:8799/__down                                   # full outage → /health: writes paused
curl localhost:8799/__up                                     # backlog drains by itself

# Crash between "signed" and "sent", then restart: same tx hash is recovered, no duplicate
JUAZEIRO_FAULT_CRASH_AFTER_SIGN=1 JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
```

Evidências: [`failure-rpc.log`](docs/evidence/failure-rpc.log) · [`failure-crash.log`](docs/evidence/failure-crash.log)

```
13:54:58 info  [relayer] round:179682449 signed + persisted (write-ahead) {"tx":"5da004…d17e"}
13:54:58 error [relayer] FAULT INJECTION: crashing after persisting tx hash, before sending it
=== RUN 2: normal restart
13:55:04 warn  [relayer] recovering 1 unfinished job(s) from a previous run {"jobs":["round:179682449:signed@5da004…d17e"]}
13:55:05 warn  [relayer] round:179682449 tx 5da004…d17e not seen on-chain — resending the SAME envelope
13:55:11 info  [relayer] round:179682449 confirmed {"tx":"5da004…d17e"}
```

Idempotência da API: mesma chave + mesmo corpo → replay com `200`; mesma chave + corpo diferente → `409`; sem chave → `400`.

## 🌐 Implantado na testnet

| | ID do contrato | WASM |
| --- | --- | --- |
| atual (v2, redeploy) | `CDIW43FYNCYOIY4RLWACG77WSIPEUSOGUKPLXX4GM7QOCP3SQIF5HIVE` | `5cce7f52…2aa5` |
| vídeo da demo (v1 → v2 in-place) | `CA2HF5F33VULOLVIKQSZJD5IUYWODZHRDZ6GB4WUZZCFKLFYU3QM6DNJ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| primeira execução (v1 → v2 in-place) | `CALOIZUTULN4RBAT4MGPMLEHIEKDXLRBB6PHRTOI2NJ7JDXHUIV265OG` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| outros redeploys | `CD5UUK…SQMQ`, `CDH7AO…WADE` (veja a [fricção #9](docs/FRICTION_LOG.md)) | `5cce7f52…2aa5` |

Fonte da verdade: [`caatinga.artifacts.json`](caatinga.artifacts.json). Saída do `ctg doctor`: [primeira execução](docs/evidence/doctor-first.txt) · [execução final](docs/evidence/doctor-final.txt).

## ⚙️ Configuração

| Variável | Padrão | |
| --- | --- | --- |
| `JUAZEIRO_SIGNER_IDENTITY` / `JUAZEIRO_SIGNER_SECRET` | — | veja o [SECURITY.md](docs/SECURITY.md) |
| `JUAZEIRO_READ_ONLY` | — | `1` roda só o indexer e a API: sem signer, sem relayer, sem escrita |
| `JUAZEIRO_NETWORK` | `testnet` | RPC e passphrase vêm do `caatinga.config.ts` |
| `JUAZEIRO_CONTRACT` | `oracle` | nome no config/artefatos do Caatinga |
| `JUAZEIRO_PRICE_SOURCE` | `coingecko` | `mock` para demos offline |
| `JUAZEIRO_MAX_PRICE_AGE_MS` | `300000` | leituras do CoinGecko mais velhas que isso são rejeitadas |
| `JUAZEIRO_MAX_DEVIATION_PCT` | `10` | um movimento maior precisa de uma leitura de confirmação antes de ser assinado |
| `JUAZEIRO_ROUND_MS` | `30000` | o plano gratuito da CoinGecko limita rodadas mais rápidas |
| `JUAZEIRO_RPC_URL` | — | sobrescreve o RPC, por exemplo com o proxy instável |
| `PORT` | `8790` | |

## 📚 Documentação

Os documentos abaixo estão em inglês.

| Documento | Conteúdo |
| --- | --- |
| [SUBMISSION.md](docs/SUBMISSION.md) | requisitos do bounty → onde cada um é atendido |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | componentes, ciclo de vida, fluxo de escrita e decisões de design |
| [API.md](docs/API.md) | referência dos endpoints HTTP |
| [SECURITY.md](docs/SECURITY.md) | gestão de chaves |
| [FRICTION_LOG.md](docs/FRICTION_LOG.md) | log de fricções com o Caatinga + métricas de uso |
| [DEMO.md](docs/DEMO.md) | roteiro do vídeo |

## 📄 Licença

[MIT](LICENSE)
