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

[English](README.md) · **Português** · [Español](README.es.md)

[▶ Vídeo da demo](https://youtu.be/eaePpmIRGOk) · [Início rápido](#-início-rápido) · [Demo de upgrade](#-demo-upgrade-com-o-serviço-rodando) · [Tratamento de falhas](#-demo-tratamento-de-falhas) · [Contratos implantados](#-implantado-na-testnet) · [Documentação](#-documentação)

</div>

---

Feito com [Caatinga](https://caatinga.xyz) para o Latam Caatinga Bounties, trilha *Backend, Automation & Agents*.

> 🌳 O juazeiro é a árvore da caatinga que continua verde durante a seca.
> Este serviço continua aceitando escritas durante os upgrades do contrato.

A própria documentação do Caatinga diz que o escopo dele termina nos "IDs de contrato resolvidos"; APIs HTTP e jobs
assíncronos ficam por conta da aplicação. O Juazeiro é essa camada de aplicação, feita para um backend que precisa
sobreviver a `ctg upgrade` e `ctg deploy --upgrade` sem reiniciar.

<p align="center"><img src="docs/assets/demo/dashboard.png" width="900" alt="Dashboard do Juazeiro: Upgrade Guard, último preço XLM/USD e histórico de preços do contrato na testnet"></p>
<p align="center"><sub>O dashboard na testnet, servido em modo read-only pela porta da API. Os preços vêm de rodadas de demonstração com o feed mock.</sub></p>

## 🎯 Para quem é

Oráculos públicos como o Reflector já publicam o preço XLM/USD. Use um deles se é só disso que você precisa.
O Juazeiro é para quando você roda **o seu próprio escritor** ao lado de um contrato Soroban:

- **Feeds próprios** que os oráculos públicos não têm: um ativo local, uma taxa em BRL, o preço interno de um
  protocolo. Você os serve via SEP-40, e outros contratos leem como leriam qualquer oráculo.
- **Keepers e relayers** (bots de liquidação, distribuidores de recompensa): o Upgrade Guard e as rodadas
  idempotentes valem para qualquer serviço que assina transações para um contrato que recebe upgrade.
- **Projetos com Caatinga**: uma referência de como rodar um serviço de longa duração em cima do
  `caatinga.artifacts.json`.

O XLM/USD é o exemplo. O que você leva é um escritor que continua escrevendo durante `upgrade` e redeploys, e
nunca envia a mesma rodada duas vezes.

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
    H --> W[Dashboard]
    S -.->|admin, relayer, paused| W
    K[Carteira<br/>Varial · xBull · Albedo] -->|assina pausar / retomar| S
    W --- K
    S -->|SEP-40 lastprice / price| C[Contratos e apps consumidores]
```

| Componente | O que faz |
| --- | --- |
| **Registro de artefatos** (`src/artifacts.ts`) | Lê o `caatinga.artifacts.json` com o `readArtifacts` do `@caatinga/core` (com validação de schema), recarrega o arquivo a quente e só troca para um snapshot *válido* (vale o último bom). Nenhum ID de contrato fica fixo no código. |
| **Upgrade Guard** (`src/guard.ts`) | Um disjuntor que falha fechado. Antes de cada escrita, compara o **hash do WASM on-chain** com o `wasmHash` do artefato. Se forem diferentes (upgrade em andamento) ou se não der para saber (RPC fora), as escritas pausam e as leituras continuam. Quando os dois voltam a bater, as escritas voltam sozinhas. |
| **Relayer** (`src/relayer.ts`) | Publica XLM/USD a cada rodada. Leituras velhas e picos isolados são barrados antes da assinatura (um movimento é aceito quando a leitura seguinte confirma). Usa estados de job com write-ahead (`queued → signed → sent → confirmed`). O envelope assinado é salvo **antes** de ser enviado; depois de reiniciar, ele só é reenviado se o contrato e o WASM contra os quais foi simulado ainda estiverem on-chain, senão é reconstruído. Os rounds entram estritamente em ordem, então um round repetido nunca é ultrapassado. |
| **Indexador de linhagem** (`src/indexer.ts`) | Acompanha o ID de contrato atual **e todos os IDs do `history[]`**, então um redeploy não quebra a série de preços. Linhagens com mais de 5 IDs são divididas em vários filtros do `getEvents` (até 25). Marca cada evento com a versão do payload (v1/v2/v3). |
| **API HTTP** (`src/api.ts`) | `/health`, `/v1/prices`, `/v1/prices/latest`, `/v1/lineage`, `/v1/jobs`, `POST /v1/rounds` (com `Idempotency-Key`). |
| **Dashboard** (`web/`) | Estado do guard, último preço, histórico, linhagem e jobs vindos da API. Um card de carteira conecta Varial, xBull, Albedo e outras, lê `admin()` / `relayer()` / `paused()` para mostrar o papel da carteira e deixa o admin pausar ou retomar com uma transação que a própria carteira assina. |

## 🔁 Idempotência em três camadas

1. **Chave primária no SQLite** sobre a chave de idempotência (`round:<timestamp>` ou `api:<Idempotency-Key>`). Reiniciar dentro de um slot nunca cria um segundo job.
2. **Envelope assinado persistido.** Depois de um crash, o serviço pergunta ao RPC sobre *aquele hash exato*. Se a tx nunca entrou, ele reenvia **os mesmos bytes**, e a rede descarta a duplicata. Se um upgrade ou redeploy entrou depois da assinatura, ele reconstrói a tx ([falhas na janela de upgrade](#falha-injetada-dentro-da-janela-de-upgrade)).
3. **O próprio contrato** rejeita `round <= last_round` (`OracleError::StaleRound`). O relayer relê `last_round`/`latest` e só trata como "já aplicado" quando o ledger tem exatamente aquela rodada e aquele preço.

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

Para servir o dashboard na mesma porta, gere o build e aponte `JUAZEIRO_WEB_DIR` para ele:

```bash
npm --prefix web ci && npm --prefix web run build
JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   # http://localhost:8790
```

É assim que a instância pública roda: o [`render.yaml`](render.yaml) é um Blueprint do Render exatamente para
esse setup (New → Blueprint → este repo). Ele não guarda chaves; os rounds continuam vindo da instância do relayer.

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

▶ **[Vídeo da demo (2:22)](https://youtu.be/eaePpmIRGOk)**: boot, upgrade in-place, redeploy, RPC instável/fora do ar e crash
depois de assinar, tudo na testnet. Gravado em 2026-12-09 (`CA2HF5…6DNJ` → `CDIW43…HIVE`); o
[teste de falha na janela de upgrade](#falha-injetada-dentro-da-janela-de-upgrade) e as duas correções vieram depois
e estão documentados com logs próprios.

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

### Falha injetada dentro da janela de upgrade

[`scripts/upgrade-window-fault.sh`](scripts/upgrade-window-fault.sh) empilha três falhas dentro de um `ctg upgrade`
real na testnet: o serviço cai logo depois de assinar um envelope da v1, a RPC fica fora do ar enquanto o upgrade
entra, e depois a RPC falha 50% das chamadas por 8 s. Rode você mesmo com `./scripts/upgrade-window-fault.sh`
(precisa das identidades `deployer` e `backend-server` do início rápido).

Ele encontrou dois bugs. Os dois estão corrigidos em [`src/relayer.ts`](src/relayer.ts), cada um com um teste de
regressão que falha no código antigo:

| | Antes da correção ([log](docs/evidence/upgrade-window-fault-before-fix.log)) | Depois da correção ([log](docs/evidence/upgrade-window-fault.log)) |
| --- | --- | --- |
| Envelope assinado para a v1, serviço volta depois do upgrade | reenviado como estava → **falhou on-chain** ([`07260c…b137`](https://stellar.expert/explorer/testnet/tx/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137)) | `was signed for another contract version — rebuilding`; o envelope da v1 `4e7313…eebd` nunca chegou à rede |
| Round seguinte, enfileirado durante a queda | passou na frente do round pendente, que o contrato depois recusou como velho → **um round perdido** | os rounds entram estritamente em ordem: o round do crash `179717735` é confirmado na v2 ([`4c7687…03a8`](https://stellar.expert/explorer/testnet/tx/4c7687f584bb7a705d69c85704eb7fac197010c4e3e98ed936fa8050f79403a8), `payloadVersion: 2`), depois `…736`, `…737` |
| Transações falhas | 1 | 0 |

| Execução | Contrato | tx do `ctg upgrade` |
| --- | --- | --- |
| antes da correção | `CCA7MG…TKZC` (deploy [`65dc5a…6cf1`](https://stellar.expert/explorer/testnet/tx/65dc5a42a491be9ab2ea61cb4bcd027e4bc7252aace9d4f77d6970268b7a6cf1)) | [`07b547…58d7`](https://stellar.expert/explorer/testnet/tx/07b54782bdd950c076ccb3ea0f6bf2796760de9d993da263fb6bf19e1da358d7) |
| depois da correção | `CDBBBI…HSKQ` (deploy [`882a3d…99a0`](https://stellar.expert/explorer/testnet/tx/882a3d8b6f1151edb17a8ebc78ed3861af1a8b2fab15a5988a3d99d46f2299a0)) | [`bc6760…8040`](https://stellar.expert/explorer/testnet/tx/bc6760333e69aee1bc991d8a94104270cc8c0161c6261814d335ce0030fd8040) |

Uma execução intermediária, só com a primeira correção (`CC35I7…CKJZ`, upgrade [`168de3…0672`](https://stellar.expert/explorer/testnet/tx/168de3e9e450dc2c3fc3967bf499765bfc40f054725dfde8aba885af0db70672)), ainda perdeu o round do
crash para o seguinte; foi assim que o bug de ordem apareceu. O log dela foi sobrescrito pela execução final. Uma
tentativa anterior (`CDNQYH…KKRY`, deploy [`20d3b0…0ad3`](https://stellar.expert/explorer/testnet/tx/20d3b0ecd7b89606c1103fbff1762e3babd1c11fb6a966c1ac8d64dfda900ad3)) parou antes do teste porque a porta 8790 estava ocupada.

```
15:55:53 error [relayer] FAULT INJECTION: crashing after persisting tx hash, before sending it
15:55:54 warn  [guard] WRITES PAUSED: cannot verify on-chain WASM (Request failed with status code 503)
15:55:54 warn  [relayer] recovering 1 unfinished job(s) from a previous run {"jobs":["round:179717735:signed@4e7313…eebd"]}
15:56:03 warn  [artifacts] artifact changed — hot-swapping without restart {"wasmHash":"a1222b…b3ca -> 5cce7f…2aa5","upgradeStrategy":"in-place"}
15:56:05 warn  [relayer] round:179717735 tx 4e7313…eebd was signed for another contract version — rebuilding {"envelope":"CDBBBI…HSKQ@a1222b…b3ca","ledger":"CDBBBI…HSKQ@5cce7f…2aa5"}
15:56:13 info  [relayer] round:179717735 confirmed {"tx":"4c7687…03a8","ledger":6230744}
15:56:19 info  [relayer] round:179717736 confirmed {"tx":"aff1e6…8b89","ledger":6230745}
```

## 🌐 Implantado na testnet

| | ID do contrato | WASM |
| --- | --- | --- |
| atual (v1 → v2 in-place, [teste de falha na janela de upgrade](#falha-injetada-dentro-da-janela-de-upgrade)) | `CDBBBI2JYQOQWOAH7SRHV5QAQMYGVFNIXHDPQ2ZJXA7KZTVLPJ6WHSKQ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| atual até 2026-12-13 (v2, redeploy) | `CDIW43FYNCYOIY4RLWACG77WSIPEUSOGUKPLXX4GM7QOCP3SQIF5HIVE` | `5cce7f52…2aa5` |
| vídeo da demo (v1 → v2 in-place) | `CA2HF5F33VULOLVIKQSZJD5IUYWODZHRDZ6GB4WUZZCFKLFYU3QM6DNJ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| primeira execução (v1 → v2 in-place) | `CALOIZUTULN4RBAT4MGPMLEHIEKDXLRBB6PHRTOI2NJ7JDXHUIV265OG` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| outros redeploys | `CD5UUK…SQMQ`, `CDH7AO…WADE` (veja a [fricção #9](docs/FRICTION_LOG.md)) | `5cce7f52…2aa5` |
| outras execuções do teste de janela de upgrade | `CDNQYH…KKRY`, `CCA7MG…TKZC`, `CC35I7…CKJZ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |

Fonte da verdade: [`caatinga.artifacts.json`](caatinga.artifacts.json). Saída do `ctg doctor`: [primeira execução](docs/evidence/doctor-first.txt) · [execução final](docs/evidence/doctor-final.txt).

> [!NOTE]
> O `ctg doctor` final mostra `✗ oracle — bindings unknown`. **Isso é esperado:** o Juazeiro é só backend,
> não tem seção `frontend` e nunca gera bindings TypeScript (o serviço monta as chamadas com
> `@stellar/stellar-sdk`). Todas as outras verificações passam. Efeito colateral: `ctg doctor --strict` sai com `1`
> neste projeto, por isso o CI não o executa. Veja a [fricção #8](docs/FRICTION_LOG.md#8-doctor-reports-bindings-unknown-on-a-backend-only-project).

### Transações on-chain

Todos os passos em 2026-12-09, na testnet. Deployer/admin `GCD7NL…FHJ`, relayer `GDNAHX…YY3F`. Horários em UTC,
iguais aos dos logs do serviço. Clique no hash para abrir no Stellar Expert.

**Primeira execução** (upgrade in-place + redeploy com o serviço rodando, [`upgrade-while-running.log`](docs/evidence/upgrade-while-running.log)):

| UTC | Passo | Transação |
| --- | --- | --- |
| 13:39:25 | upload do WASM v1 `a1222b…b3ca` | [`11fbfe175984981316adcc89652203e2b3daf4fc1ccb60accf0fcdf1d3ea2408`](https://stellar.expert/explorer/testnet/tx/11fbfe175984981316adcc89652203e2b3daf4fc1ccb60accf0fcdf1d3ea2408) |
| 13:39:30 | deploy de `CALOIZ…65OG` (v1) | [`e0c8bb0e2e9310323f6b95477310ae806ed286a91cdd27b294f563ed7beaf82a`](https://stellar.expert/explorer/testnet/tx/e0c8bb0e2e9310323f6b95477310ae806ed286a91cdd27b294f563ed7beaf82a) |
| 13:49:25 | última escrita do relayer na v1 (round 179682416) | [`990c5efdb903270e906999fb2c7d0c3091e25e75363faf8d07d2ca092fdcdf7b`](https://stellar.expert/explorer/testnet/tx/990c5efdb903270e906999fb2c7d0c3091e25e75363faf8d07d2ca092fdcdf7b) |
| 13:49:50 | upload do WASM v2 `5cce7f…2aa5` | [`029eb05e8e7f52bbd0e7112d7bd7775d12eb61e78b2a1139cf71e0894e2ebc27`](https://stellar.expert/explorer/testnet/tx/029eb05e8e7f52bbd0e7112d7bd7775d12eb61e78b2a1139cf71e0894e2ebc27) |
| 13:49:55 | **`upgrade()` in-place** em `CALOIZ…65OG` | [`e1f192367426f7b6ce025d8dc2ff7ed3e1e5c3f2696c138f1ae058dc507a5fc3`](https://stellar.expert/explorer/testnet/tx/e1f192367426f7b6ce025d8dc2ff7ed3e1e5c3f2696c138f1ae058dc507a5fc3) |
| 13:50:35 | primeira escrita do relayer na v2, mesmo contrato (round 179682423) | [`3990d7cae7daf67bb8e6e5abd83d52d57a79d1bead1876fcee06328ff7a4b8ed`](https://stellar.expert/explorer/testnet/tx/3990d7cae7daf67bb8e6e5abd83d52d57a79d1bead1876fcee06328ff7a4b8ed) |
| 13:51:15 | **redeploy** `CD5UUK…SQMQ` | [`e6ddb503ce541b38ae69a57fd1db271e8f634c78d5679b56a30bd34c7ddfc949`](https://stellar.expert/explorer/testnet/tx/e6ddb503ce541b38ae69a57fd1db271e8f634c78d5679b56a30bd34c7ddfc949) |
| 13:51:25 | primeira escrita do relayer em `CD5UUK…SQMQ` (round 179682428) | [`7efa5d4b6b774aecbb3a63ffa264c6e5332517a68f355e3fe42859845f598a3f`](https://stellar.expert/explorer/testnet/tx/7efa5d4b6b774aecbb3a63ffa264c6e5332517a68f355e3fe42859845f598a3f) |
| 13:55:10 | recuperação de crash: o envelope assinado antes do crash, reenviado com o mesmo hash (round 179682449, [`failure-crash.log`](docs/evidence/failure-crash.log)) | [`5da0046a45adff47a352a49ee08377cd21d5240f11cdaa2fcc1586e226afd17e`](https://stellar.expert/explorer/testnet/tx/5da0046a45adff47a352a49ee08377cd21d5240f11cdaa2fcc1586e226afd17e) |

**Execução do vídeo** ([`demo-recording.log`](docs/evidence/demo-recording.log)). Os dois WASMs já estavam no ledger, então não há upload:

| UTC | Passo | Transação |
| --- | --- | --- |
| 15:58:05 | redeploy `CDH7AO…WADE`, com o WASM v2 antigo por engano ([fricção #9](docs/FRICTION_LOG.md#9-deploy---upgrade-ships-a-stale-wasm-after-a-buildfeatures-change)) | [`0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931`](https://stellar.expert/explorer/testnet/tx/0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931) |
| 15:58:35 | redeploy `CA2HF5…6DNJ` (v1) | [`68ae6bb0f3f21c356499e5da6dfbc179f176f6731975b5766034b0dbf05c8d96`](https://stellar.expert/explorer/testnet/tx/68ae6bb0f3f21c356499e5da6dfbc179f176f6731975b5766034b0dbf05c8d96) |
| 16:00:15 | última escrita do relayer na v1 (round 179683201) | [`0b22183996db6b0de5dd3d491ad88238b7b67061f4034d7b3117ca5c84390eaf`](https://stellar.expert/explorer/testnet/tx/0b22183996db6b0de5dd3d491ad88238b7b67061f4034d7b3117ca5c84390eaf) |
| 16:00:20 | **`upgrade()` in-place** em `CA2HF5…6DNJ` | [`ebb47cf86b83c86ed5c38994485cfebfbee5196378dcbeb56d54d698a77ced9f`](https://stellar.expert/explorer/testnet/tx/ebb47cf86b83c86ed5c38994485cfebfbee5196378dcbeb56d54d698a77ced9f) |
| 16:00:25 | primeira escrita do relayer na v2, mesmo contrato (round 179683202) | [`938c2376d03e7aaa97bc49b7ae42bd6bf273a6870f995bb64bf018370ba0d45d`](https://stellar.expert/explorer/testnet/tx/938c2376d03e7aaa97bc49b7ae42bd6bf273a6870f995bb64bf018370ba0d45d) |
| 16:00:35 | **redeploy** `CDIW43…HIVE` (atual até 2026-12-13) | [`077edbff71b3a36c9bb2049838f06473d20d345141b0aa2399d579a3b47166af`](https://stellar.expert/explorer/testnet/tx/077edbff71b3a36c9bb2049838f06473d20d345141b0aa2399d579a3b47166af) |
| 16:00:45 | primeira escrita do relayer em `CDIW43…HIVE` (round 179683204) | [`2213efc08e1009cd80a960289b06b49f80c4158ccb9200d97acbeef8ec605737`](https://stellar.expert/explorer/testnet/tx/2213efc08e1009cd80a960289b06b49f80c4158ccb9200d97acbeef8ec605737) |

**Rejeições nunca chegam ao ledger.** O Horizon lista **1 transação falha** para o relayer em mais de 7.000
(`include_failed=true`): [`07260c…b137`](https://stellar.expert/explorer/testnet/tx/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137), o bug da janela de upgrade reproduzido de propósito antes da correção
([detalhes](#falha-injetada-dentro-da-janela-de-upgrade)). Toda rejeição acontece antes de qualquer envio, então não
tem hash de transação:

| Rejeição | Onde é barrada | Evidência |
| --- | --- | --- |
| Round repetido (`api:demo-1` enviado de novo após um crash) | contrato, na simulação | [`failure-crash.log`](docs/evidence/failure-crash.log) linha 34: `contract rejected replay — marked done` |
| Mesma chave de idempotência, corpo diferente | API, `409` | [`failure-crash.log`](docs/evidence/failure-crash.log) linhas 25–27 |
| Escrita com WASM on-chain ≠ artefatos (janela de upgrade) ou RPC fora | Upgrade Guard, escritas pausadas | `WRITES PAUSED` em [`upgrade-while-running.log`](docs/evidence/upgrade-while-running.log) e [`failure-rpc.log`](docs/evidence/failure-rpc.log) |

Confira você mesmo:

```bash
curl -s https://horizon-testnet.stellar.org/transactions/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137 | jq .successful   # false: o bug, reproduzido antes da correção
curl -s https://horizon-testnet.stellar.org/transactions/4c7687f584bb7a705d69c85704eb7fac197010c4e3e98ed936fa8050f79403a8 | jq .successful   # true: o mesmo cenário depois da correção
```

Para varrer a conta inteira, pagine
`https://horizon-testnet.stellar.org/accounts/GDNAHXDGXQW2DDKGAWM6SSZEW6LNDEZCKZDDZUIFXL7B3ZUQKOZYYY3F/transactions?include_failed=true&limit=200`
seguindo `_links.next` e conte `successful == false`.

## ⚙️ Configuração

| Variável | Padrão | |
| --- | --- | --- |
| `JUAZEIRO_SIGNER_IDENTITY` / `JUAZEIRO_SIGNER_SECRET` | — | veja o [SECURITY.md](docs/SECURITY.md) |
| `JUAZEIRO_READ_ONLY` | — | `1` roda só o indexer e a API: sem signer, sem relayer, sem escrita |
| `JUAZEIRO_WEB_DIR` | — | serve o build do dashboard (ex.: `web/dist`) na porta da API |
| `JUAZEIRO_NETWORK` | `testnet` | RPC e passphrase vêm do `caatinga.config.ts` |
| `JUAZEIRO_CONTRACT` | `oracle` | nome no config/artefatos do Caatinga |
| `JUAZEIRO_PRICE_SOURCE` | `median` | Mediana de CoinGecko, Kraken e Coinbase (a rodada é pulada com menos de 2 respostas); `coingecko` sozinho; `mock` para demos offline |
| `JUAZEIRO_MAX_PRICE_AGE_MS` | `300000` | leituras do CoinGecko mais velhas que isso são rejeitadas |
| `JUAZEIRO_MAX_DEVIATION_PCT` | `10` | um movimento maior precisa de uma leitura de confirmação antes de ser assinado |
| `JUAZEIRO_MAX_JOB_AGE_MS` | `120000` | uma rodada na fila mais velha que isso expira em vez de chegar atrasada (limite do contrato: 300 s) |
| `JUAZEIRO_API_TOKEN` | — | liga o `POST /v1/rounds` com `Authorization: Bearer <token>`; sem ele, a rota fica fechada |
| `JUAZEIRO_ROUND_MS` | `30000` | de quanto em quanto tempo o preço é lido; o plano gratuito da CoinGecko limita rodadas mais rápidas |
| `JUAZEIRO_PUBLISH_DEVIATION_PCT` | `0.5` | publica na hora quando o preço mudou mais que isso desde a última rodada publicada |
| `JUAZEIRO_HEARTBEAT_MS` | `240000` | publica um preço parado pelo menos nesse intervalo; somado a `JUAZEIRO_ROUND_MS` precisa caber no `resolution` do contrato (300 s), senão o serviço não sobe |
| `JUAZEIRO_RPC_URL` | — | sobrescreve o RPC, por exemplo com o proxy instável |
| `JUAZEIRO_DB` | `./data/juazeiro.db` | arquivo SQLite com jobs e eventos indexados |
| `JUAZEIRO_GUARD_INTERVAL_MS` | `3000` | de quanto em quanto tempo o Upgrade Guard compara ledger e artefatos |
| `JUAZEIRO_INDEXER_INTERVAL_MS` | `5000` | de quanto em quanto tempo o indexer consulta o `getEvents` |
| `JUAZEIRO_BACKFILL_LEDGERS` | `2000` | ledgers para backfill na primeira execução |
| `JUAZEIRO_FAULT_CRASH_AFTER_SIGN` | — | `1` encerra logo depois de assinar e salvar um envelope (só para demos de falha) |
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
| [DEMO.md](docs/DEMO.md) | roteiro do vídeo ([assista](https://youtu.be/eaePpmIRGOk)) |

## 📄 Licença

[MIT](LICENSE)
