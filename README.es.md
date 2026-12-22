<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/juazeiro-horizontal-dark.svg">
  <img src="docs/assets/brand/juazeiro-horizontal-light.svg" width="460" alt="Juazeiro — Oracle for Stellar">
</picture>

**Un relayer de oráculo + indexador de eventos para Soroban que sigue en línea mientras se actualiza su contrato.**

[![CI](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml/badge.svg)](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml)
[![Soroban](https://img.shields.io/badge/Soroban-testnet-7d00ff?logo=stellar&logoColor=white)](https://stellar.org/soroban)
[![Caatinga](https://img.shields.io/badge/Caatinga_CLI-3.14.1-2ea043)](https://caatinga.xyz)
[![Node](https://img.shields.io/badge/Node-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Rust](https://img.shields.io/badge/Rust-1.91.1%2B-b7410e?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue)](LICENSE)

[English](README.md) · [Português](README.pt-BR.md) · **Español**

[▶ Video de la demo](https://youtu.be/eaePpmIRGOk) · [Inicio rápido](#-inicio-rápido) · [Demo de upgrade](#-demo-upgrade-con-el-servicio-en-marcha) · [Manejo de fallos](#-demo-manejo-de-fallos) · [Contratos desplegados](#-desplegado-en-testnet) · [Documentación](#-documentación)

</div>

---

Hecho con [Caatinga](https://caatinga.xyz) para los Latam Caatinga Bounties, categoría *Backend, Automation & Agents*.

> 🌳 El juazeiro es el árbol de la caatinga que sigue verde durante la sequía.
> Este servicio sigue aceptando escrituras durante los upgrades del contrato.

La propia documentación de Caatinga dice que su alcance termina en los "IDs de contrato resueltos", y que las APIs HTTP y
los jobs asíncronos le corresponden a la aplicación. Juazeiro es esa capa de aplicación, hecha para un backend que debe
sobrevivir a `ctg upgrade` y a `ctg deploy --upgrade` sin reiniciarse.

<p align="center"><img src="docs/assets/demo/dashboard.png" width="900" alt="Dashboard de Juazeiro: Upgrade Guard, último precio XLM/USD e historial de precios del contrato en testnet"></p>
<p align="center"><sub>El dashboard en testnet, servido en modo read-only desde el puerto de la API. Los precios vienen de rondas de demostración con el feed mock.</sub></p>

## 🎯 Para quién es

Oráculos públicos como Reflector ya publican el precio XLM/USD. Usa uno de ellos si es todo lo que necesitas.
Juazeiro es para cuando corres **tu propio escritor** junto a un contrato Soroban:

- **Feeds propios** que los oráculos públicos no tienen: un activo local, una tasa en BRL, el precio interno de
  un protocolo. Los sirves vía SEP-40, y otros contratos los leen como leerían cualquier oráculo.
- **Keepers y relayers** (bots de liquidación, distribuidores de recompensas): el Upgrade Guard y las rondas
  idempotentes sirven para cualquier servicio que firma transacciones para un contrato que se actualiza.
- **Proyectos con Caatinga**: una referencia para correr un servicio de larga duración sobre
  `caatinga.artifacts.json`.

XLM/USD es el ejemplo. Lo que te llevas es un escritor que sigue escribiendo durante `upgrade` y redeploys, y
nunca envía la misma ronda dos veces.

## 🧩 Componentes

```mermaid
flowchart LR
    A[caatinga.artifacts.json] -->|readArtifacts + hot reload| R[Artifact registry]
    R --> G[Upgrade Guard]
    R --> I[Lineage indexer]
    G -->|writes allowed?| L[Relayer]
    L -->|signed tx| S[(Soroban testnet)]
    S -.->|on-chain WASM hash| G
    S -->|events| I
    L --> D[(SQLite jobs)]
    I --> D
    D --> H[HTTP API]
    H --> W[Dashboard]
    S -.->|admin, relayer, paused| W
    K[Billetera<br/>Varial · xBull · Albedo] -->|firma pausar / reanudar| S
    W --- K
    S -->|SEP-40 lastprice / price| C[Contratos y apps consumidores]
```

| Componente | Qué hace |
| --- | --- |
| **Registro de artefactos** (`src/artifacts.ts`) | Lee `caatinga.artifacts.json` con `readArtifacts` de `@caatinga/core` (con validación de esquema), lo recarga en caliente y solo cambia a un snapshot *válido* (gana el último bueno). Ningún ID de contrato está fijo en el código. |
| **Upgrade Guard** (`src/guard.ts`) | Un disyuntor que falla cerrado. Antes de cada escritura compara el **hash del WASM on-chain** con el `wasmHash` del artefacto. Si difieren (hay un upgrade en curso) o no puede saberlo (RPC caído), las escrituras se pausan y las lecturas continúan. Cuando vuelven a coincidir, las escrituras se reanudan solas. |
| **Relayer** (`src/relayer.ts`) | Publica XLM/USD en cada ronda. Las lecturas viejas y los picos aislados se retienen antes de firmar (un movimiento se acepta cuando la lectura siguiente lo confirma). Usa estados de job con write-ahead (`queued → signed → sent → confirmed`). El sobre firmado se guarda **antes** de enviarse; tras un reinicio solo se reenvía si el contrato y el WASM contra los que se simuló siguen on-chain, y si no, se reconstruye. Las rondas entran estrictamente en orden, así que una ronda reintentada nunca es adelantada. |
| **Indexador de linaje** (`src/indexer.ts`) | Sigue el ID de contrato actual **más todos los IDs de `history[]`**, así un redeploy no parte la serie de precios. Los linajes de más de 5 IDs se reparten entre filtros de `getEvents` (hasta 25). Marca cada evento con su versión de payload (v1/v2/v3). |
| **API HTTP** (`src/api.ts`) | `/health`, `/v1/prices`, `/v1/prices/latest`, `/v1/lineage`, `/v1/jobs`, `POST /v1/rounds` (con `Idempotency-Key`). |
| **Dashboard** (`web/`) | Estado del guard, último precio, historial, linaje y jobs desde la API. Una tarjeta de billetera conecta Varial, xBull, Albedo y otras, lee `admin()` / `relayer()` / `paused()` para mostrar el rol de la billetera y permite al admin pausar o reanudar con una transacción que firma la propia billetera. |

## 🔁 Idempotencia: tres capas

1. **Clave primaria de SQLite** sobre la clave de idempotencia (`round:<timestamp>` o `api:<Idempotency-Key>`). Un reinicio dentro de una ronda nunca crea un segundo job.
2. **Sobre firmado persistido.** Tras una caída, el servicio le pregunta al RPC por *ese hash exacto*. Si la tx nunca entró, reenvía **los mismos bytes**, y la red los deduplica. Si desde la firma entró un upgrade o un redeploy, la reconstruye ([fallos en la ventana de upgrade](#inyección-de-fallos-dentro-de-la-ventana-de-upgrade)).
3. **El propio contrato** rechaza `round <= last_round` (`OracleError::StaleRound`). El relayer vuelve a leer `last_round`/`latest` y lo trata como "ya aplicado" solo cuando el ledger tiene esa ronda exacta con ese precio.

Los reintentos usan backoff exponencial con jitter y solo se aplican a errores clasificados como reintentables (transporte, `TRY_AGAIN_LATER`, `txBadSeq`). Los errores del contrato nunca se reintentan a ciegas.

## 🚀 Inicio rápido

Requisitos: Node 22+, Rust 1.91.1+ con `wasm32v1-none`, Stellar CLI ≥ 23 (probado con 27.1.0).

```bash
git clone https://github.com/kauevictor30/juazeiro && cd juazeiro
npm install
npm test                                   # contrato (v1 + v2) + tests unitarios del servicio
```

### Opción A: solo lectura contra el contrato desplegado (sin claves)

Indexa el contrato que ya está en `caatinga.artifacts.json` y sirve la API. No se carga ningún firmante, el relayer no
arranca y no se escribe nada on-chain; `POST /v1/rounds` responde `503`.

```bash
JUAZEIRO_READ_ONLY=1 npm start
curl localhost:8790/health                 # "writes": "disabled (read-only)"
curl localhost:8790/v1/lineage
curl localhost:8790/v1/prices/latest
```

Para servir el dashboard en el mismo puerto, compílalo y apunta `JUAZEIRO_WEB_DIR` al bundle:

```bash
npm --prefix web ci && npm --prefix web run build
JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   # http://localhost:8790
```

Así corre también la instancia pública: [`render.yaml`](render.yaml) es un Blueprint de Render para exactamente esta
configuración (New → Blueprint → este repo). No guarda claves; las rondas siguen llegando desde la instancia del relayer.

### Opción B: despliegue completo

```bash
# Identidades: los secretos quedan en el keystore de la Stellar CLI, nunca en este repo
stellar keys generate deployer --network testnet --fund
stellar keys generate backend-server --network testnet --fund
```

Pon tus propias direcciones públicas en `caatinga.config.ts` (`ADMIN` = `stellar keys address deployer`,
`RELAYER` = `stellar keys address backend-server`), y luego despliega y arranca:

```bash
npx ctg doctor --network testnet --source deployer
npx ctg build oracle
npx ctg deploy oracle --network testnet --source deployer

cp .env.example .env                       # ignorado por git
JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
curl localhost:8790/health
```

> [!NOTE]
> Escribir en el contrato que ya está en los artefactos de este repo requiere la clave de relayer en la que ese contrato
> confía, por eso la Opción B despliega el tuyo (unos 5 minutos). La Opción A no necesita clave.

## ⏫ Demo: upgrade con el servicio en marcha

▶ **[Video (2:22)](https://youtu.be/eaePpmIRGOk)**: arranque, upgrade in-place, redeploy, RPC inestable/caído y caída
después de firmar, todo contra testnet. Grabado el 2026-12-09 (`CA2HF5…6DNJ` → `CDIW43…HIVE`); la
[prueba de fallos en la ventana de upgrade](#inyección-de-fallos-dentro-de-la-ventana-de-upgrade) y sus dos correcciones
vinieron después y están documentadas con sus propios logs.

<p align="center"><img src="docs/assets/demo/upgrade.gif" width="900" alt="Upgrade in-place: las escrituras se pausan, los artefactos cambian en caliente, las escrituras se reanudan"></p>

<p align="center"><img src="docs/assets/demo/redeploy.gif" width="900" alt="Redeploy: el servicio sigue el nuevo ID de contrato y el linaje"></p>

Terminal 1: `JUAZEIRO_SIGNER_IDENTITY=backend-server JUAZEIRO_GUARD_INTERVAL_MS=1000 npm start`

Terminal 2:

```bash
# 1. Upgrade in-place a v2 (mismo ID de contrato, WASM nuevo; los eventos de v2 también llevan timestamp)
#    edita caatinga.config.ts: buildFeatures: ["--features", "v2"]
npx ctg upgrade oracle --network testnet --source deployer
curl localhost:8790/v1/prices/latest          # payload_version: 2

# 2. Redeploy (nuevo ID de contrato): el servicio lo sigue y el linaje conserva ambos
npx ctg deploy oracle --network testnet --source deployer --upgrade
curl localhost:8790/v1/lineage
```

Lo que registra el servicio (de [`docs/evidence/upgrade-while-running.log`](docs/evidence/upgrade-while-running.log)):

```
13:49:56 warn  [guard] WRITES PAUSED: on-chain WASM differs from artifacts — upgrade in progress ... {"artifacts":"a1222b…b3ca","ledger":"5cce7f…2aa5"}
13:49:57 warn  [artifacts] artifact changed — hot-swapping without restart {"wasmHash":"a1222b…b3ca -> 5cce7f…2aa5","upgradeStrategy":"in-place"}
13:49:57 info  [guard] WRITES ENABLED: ledger matches artifacts
...
13:51:16 warn  [artifacts] artifact changed — hot-swapping without restart {"contractId":"CALOIZ…65OG -> CD5UUK…SQMQ","upgradeStrategy":"redeploy"}
13:51:20 info  [indexer] following lineage of 2 contract id(s)
13:51:21 info  [relayer] round:179682428 signed + persisted (write-ahead) {"contractId":"CD5UUK…SQMQ"}
```

## 💥 Demo: manejo de fallos

<p align="center"><img src="docs/assets/demo/failures.gif" width="900" alt="RPC inestable y caído: reintentos, guard que falla cerrado, la cola se vacía"></p>

<p align="center"><img src="docs/assets/demo/crash.gif" width="900" alt="Caída después de firmar: se reenvía el mismo sobre, sin duplicado"></p>

```bash
npm run flaky-rpc                                            # terminal A: proxy en :8799
JUAZEIRO_RPC_URL=http://localhost:8799 JUAZEIRO_PRICE_SOURCE=mock \
  JUAZEIRO_SIGNER_IDENTITY=backend-server npm start          # terminal B
curl "localhost:8799/__flaky?rate=0.5"                       # falla el 50% de las llamadas al RPC
curl localhost:8799/__down                                   # caída total → /health: writes paused
curl localhost:8799/__up                                     # la cola se vacía sola

# Caída entre "signed" y "sent", y luego reinicio: se recupera el mismo hash de tx, sin duplicado
JUAZEIRO_FAULT_CRASH_AFTER_SIGN=1 JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
```

Evidencia: [`failure-rpc.log`](docs/evidence/failure-rpc.log) · [`failure-crash.log`](docs/evidence/failure-crash.log)

```
13:54:58 info  [relayer] round:179682449 signed + persisted (write-ahead) {"tx":"5da004…d17e"}
13:54:58 error [relayer] FAULT INJECTION: crashing after persisting tx hash, before sending it
=== RUN 2: normal restart
13:55:04 warn  [relayer] recovering 1 unfinished job(s) from a previous run {"jobs":["round:179682449:signed@5da004…d17e"]}
13:55:05 warn  [relayer] round:179682449 tx 5da004…d17e not seen on-chain — resending the SAME envelope
13:55:11 info  [relayer] round:179682449 confirmed {"tx":"5da004…d17e"}
```

Idempotencia de la API: misma clave + mismo cuerpo → `200` (replay); misma clave + cuerpo distinto → `409`; sin clave → `400`.

### Inyección de fallos dentro de la ventana de upgrade

[`scripts/upgrade-window-fault.sh`](scripts/upgrade-window-fault.sh) acumula tres fallos dentro de un `ctg upgrade` real
en testnet: el servicio se cae justo después de firmar un sobre de v1, el RPC está caído mientras entra el upgrade, y
luego el RPC falla el 50% de las llamadas durante 8 s. Ejecútalo con `./scripts/upgrade-window-fault.sh` (necesita las
identidades `deployer` y `backend-server` del inicio rápido).

Encontró dos bugs. Ambos están corregidos en [`src/relayer.ts`](src/relayer.ts), cada uno con un test de regresión que
falla con el código anterior:

| | Antes de la corrección ([log](docs/evidence/upgrade-window-fault-before-fix.log)) | Después de la corrección ([log](docs/evidence/upgrade-window-fault.log)) |
| --- | --- | --- |
| Sobre firmado para v1, servicio de vuelta después del upgrade | reenviado tal cual → **falló on-chain** ([`07260c…b137`](https://stellar.expert/explorer/testnet/tx/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137)) | `was signed for another contract version — rebuilding`; el sobre de v1 `4e7313…eebd` nunca llegó a la red |
| Siguiente ronda, encolada durante la caída | adelantó a la ronda pendiente, que el contrato luego rechazó como vieja → **falta una ronda** | las rondas entran estrictamente en orden: la ronda caída `179717735` se confirma en v2 ([`4c7687…03a8`](https://stellar.expert/explorer/testnet/tx/4c7687f584bb7a705d69c85704eb7fac197010c4e3e98ed936fa8050f79403a8), `payloadVersion: 2`), y luego `…736`, `…737` |
| Transacciones fallidas | 1 | 0 |

| Ejecución | Contrato | tx de `ctg upgrade` |
| --- | --- | --- |
| antes de la corrección | `CCA7MG…TKZC` (deploy [`65dc5a…6cf1`](https://stellar.expert/explorer/testnet/tx/65dc5a42a491be9ab2ea61cb4bcd027e4bc7252aace9d4f77d6970268b7a6cf1)) | [`07b547…58d7`](https://stellar.expert/explorer/testnet/tx/07b54782bdd950c076ccb3ea0f6bf2796760de9d993da263fb6bf19e1da358d7) |
| después de la corrección | `CDBBBI…HSKQ` (deploy [`882a3d…99a0`](https://stellar.expert/explorer/testnet/tx/882a3d8b6f1151edb17a8ebc78ed3861af1a8b2fab15a5988a3d99d46f2299a0)) | [`bc6760…8040`](https://stellar.expert/explorer/testnet/tx/bc6760333e69aee1bc991d8a94104270cc8c0161c6261814d335ce0030fd8040) |

Una ejecución intermedia con solo la primera corrección (`CC35I7…CKJZ`, upgrade [`168de3…0672`](https://stellar.expert/explorer/testnet/tx/168de3e9e450dc2c3fc3967bf499765bfc40f054725dfde8aba885af0db70672)) todavía perdía la
ronda caída frente a la siguiente, y así se encontró el bug de orden; su log fue sobrescrito por la ejecución final. Un
intento anterior (`CDNQYH…KKRY`, deploy [`20d3b0…0ad3`](https://stellar.expert/explorer/testnet/tx/20d3b0ecd7b89606c1103fbff1762e3babd1c11fb6a966c1ac8d64dfda900ad3)) se detuvo antes de la prueba porque el puerto 8790 estaba ocupado.

```
15:55:53 error [relayer] FAULT INJECTION: crashing after persisting tx hash, before sending it
15:55:54 warn  [guard] WRITES PAUSED: cannot verify on-chain WASM (Request failed with status code 503)
15:55:54 warn  [relayer] recovering 1 unfinished job(s) from a previous run {"jobs":["round:179717735:signed@4e7313…eebd"]}
15:56:03 warn  [artifacts] artifact changed — hot-swapping without restart {"wasmHash":"a1222b…b3ca -> 5cce7f…2aa5","upgradeStrategy":"in-place"}
15:56:05 warn  [relayer] round:179717735 tx 4e7313…eebd was signed for another contract version — rebuilding {"envelope":"CDBBBI…HSKQ@a1222b…b3ca","ledger":"CDBBBI…HSKQ@5cce7f…2aa5"}
15:56:13 info  [relayer] round:179717735 confirmed {"tx":"4c7687…03a8","ledger":6230744}
15:56:19 info  [relayer] round:179717736 confirmed {"tx":"aff1e6…8b89","ledger":6230745}
```

## 🌐 Desplegado en testnet

| | ID de contrato | WASM |
| --- | --- | --- |
| actual (v1 → v2 in-place, [prueba de fallos en la ventana de upgrade](#inyección-de-fallos-dentro-de-la-ventana-de-upgrade)) | `CDBBBI2JYQOQWOAH7SRHV5QAQMYGVFNIXHDPQ2ZJXA7KZTVLPJ6WHSKQ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| actual hasta el 2026-12-13 (v2, redeploy) | `CDIW43FYNCYOIY4RLWACG77WSIPEUSOGUKPLXX4GM7QOCP3SQIF5HIVE` | `5cce7f52…2aa5` |
| video de la demo (v1 → v2 in-place) | `CA2HF5F33VULOLVIKQSZJD5IUYWODZHRDZ6GB4WUZZCFKLFYU3QM6DNJ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| primera ejecución (v1 → v2 in-place) | `CALOIZUTULN4RBAT4MGPMLEHIEKDXLRBB6PHRTOI2NJ7JDXHUIV265OG` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| otros redeploys | `CD5UUK…SQMQ`, `CDH7AO…WADE` (ver [fricción #9](docs/FRICTION_LOG.md)) | `5cce7f52…2aa5` |
| otras ejecuciones de la prueba de fallos | `CDNQYH…KKRY`, `CCA7MG…TKZC`, `CC35I7…CKJZ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |

Fuente de verdad: [`caatinga.artifacts.json`](caatinga.artifacts.json). Salida de `ctg doctor`: [primera ejecución](docs/evidence/doctor-first.txt) · [ejecución final](docs/evidence/doctor-final.txt).

> [!NOTE]
> El `ctg doctor` final muestra `✗ oracle — bindings unknown`. **Es lo esperado:** Juazeiro es solo backend, no tiene
> sección `frontend` y nunca genera bindings de TypeScript (el servicio arma sus llamadas con `@stellar/stellar-sdk`).
> Todas las demás verificaciones pasan. Efecto secundario: `ctg doctor --strict` sale con `1` en este proyecto, así que
> el CI no lo ejecuta. Ver [fricción #8](docs/FRICTION_LOG.md#8-doctor-reports-bindings-unknown-on-a-backend-only-project).

### Transacciones on-chain

Todos los pasos del 2026-12-09, testnet. Deployer/admin `GCD7NL…FHJ`, relayer `GDNAHX…YY3F`. Los horarios están en UTC y
coinciden con los logs del servicio. Haz clic en un hash para abrirlo en Stellar Expert.

**Primera ejecución** (upgrade in-place + redeploy con el servicio en marcha, [`upgrade-while-running.log`](docs/evidence/upgrade-while-running.log)):

| UTC | Paso | Transacción |
| --- | --- | --- |
| 13:39:25 | subida del WASM v1 `a1222b…b3ca` | [`11fbfe175984981316adcc89652203e2b3daf4fc1ccb60accf0fcdf1d3ea2408`](https://stellar.expert/explorer/testnet/tx/11fbfe175984981316adcc89652203e2b3daf4fc1ccb60accf0fcdf1d3ea2408) |
| 13:39:30 | deploy de `CALOIZ…65OG` (v1) | [`e0c8bb0e2e9310323f6b95477310ae806ed286a91cdd27b294f563ed7beaf82a`](https://stellar.expert/explorer/testnet/tx/e0c8bb0e2e9310323f6b95477310ae806ed286a91cdd27b294f563ed7beaf82a) |
| 13:49:25 | última escritura del relayer en v1 (ronda 179682416) | [`990c5efdb903270e906999fb2c7d0c3091e25e75363faf8d07d2ca092fdcdf7b`](https://stellar.expert/explorer/testnet/tx/990c5efdb903270e906999fb2c7d0c3091e25e75363faf8d07d2ca092fdcdf7b) |
| 13:49:50 | subida del WASM v2 `5cce7f…2aa5` | [`029eb05e8e7f52bbd0e7112d7bd7775d12eb61e78b2a1139cf71e0894e2ebc27`](https://stellar.expert/explorer/testnet/tx/029eb05e8e7f52bbd0e7112d7bd7775d12eb61e78b2a1139cf71e0894e2ebc27) |
| 13:49:55 | **`upgrade()` in-place** en `CALOIZ…65OG` | [`e1f192367426f7b6ce025d8dc2ff7ed3e1e5c3f2696c138f1ae058dc507a5fc3`](https://stellar.expert/explorer/testnet/tx/e1f192367426f7b6ce025d8dc2ff7ed3e1e5c3f2696c138f1ae058dc507a5fc3) |
| 13:50:35 | primera escritura del relayer en v2, mismo contrato (ronda 179682423) | [`3990d7cae7daf67bb8e6e5abd83d52d57a79d1bead1876fcee06328ff7a4b8ed`](https://stellar.expert/explorer/testnet/tx/3990d7cae7daf67bb8e6e5abd83d52d57a79d1bead1876fcee06328ff7a4b8ed) |
| 13:51:15 | **redeploy** `CD5UUK…SQMQ` | [`e6ddb503ce541b38ae69a57fd1db271e8f634c78d5679b56a30bd34c7ddfc949`](https://stellar.expert/explorer/testnet/tx/e6ddb503ce541b38ae69a57fd1db271e8f634c78d5679b56a30bd34c7ddfc949) |
| 13:51:25 | primera escritura del relayer en `CD5UUK…SQMQ` (ronda 179682428) | [`7efa5d4b6b774aecbb3a63ffa264c6e5332517a68f355e3fe42859845f598a3f`](https://stellar.expert/explorer/testnet/tx/7efa5d4b6b774aecbb3a63ffa264c6e5332517a68f355e3fe42859845f598a3f) |
| 13:55:10 | recuperación tras caída: el sobre firmado antes de caer, reenviado con el mismo hash (ronda 179682449, [`failure-crash.log`](docs/evidence/failure-crash.log)) | [`5da0046a45adff47a352a49ee08377cd21d5240f11cdaa2fcc1586e226afd17e`](https://stellar.expert/explorer/testnet/tx/5da0046a45adff47a352a49ee08377cd21d5240f11cdaa2fcc1586e226afd17e) |

**Ejecución del video de la demo** ([`demo-recording.log`](docs/evidence/demo-recording.log)). Ambos WASM ya estaban subidos, así que no hay transacciones de subida:

| UTC | Paso | Transacción |
| --- | --- | --- |
| 15:58:05 | redeploy `CDH7AO…WADE`, WASM v2 viejo por error ([fricción #9](docs/FRICTION_LOG.md#9-deploy---upgrade-ships-a-stale-wasm-after-a-buildfeatures-change)) | [`0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931`](https://stellar.expert/explorer/testnet/tx/0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931) |
| 15:58:35 | redeploy `CA2HF5…6DNJ` (v1) | [`68ae6bb0f3f21c356499e5da6dfbc179f176f6731975b5766034b0dbf05c8d96`](https://stellar.expert/explorer/testnet/tx/68ae6bb0f3f21c356499e5da6dfbc179f176f6731975b5766034b0dbf05c8d96) |
| 16:00:15 | última escritura del relayer en v1 (ronda 179683201) | [`0b22183996db6b0de5dd3d491ad88238b7b67061f4034d7b3117ca5c84390eaf`](https://stellar.expert/explorer/testnet/tx/0b22183996db6b0de5dd3d491ad88238b7b67061f4034d7b3117ca5c84390eaf) |
| 16:00:20 | **`upgrade()` in-place** en `CA2HF5…6DNJ` | [`ebb47cf86b83c86ed5c38994485cfebfbee5196378dcbeb56d54d698a77ced9f`](https://stellar.expert/explorer/testnet/tx/ebb47cf86b83c86ed5c38994485cfebfbee5196378dcbeb56d54d698a77ced9f) |
| 16:00:25 | primera escritura del relayer en v2, mismo contrato (ronda 179683202) | [`938c2376d03e7aaa97bc49b7ae42bd6bf273a6870f995bb64bf018370ba0d45d`](https://stellar.expert/explorer/testnet/tx/938c2376d03e7aaa97bc49b7ae42bd6bf273a6870f995bb64bf018370ba0d45d) |
| 16:00:35 | **redeploy** `CDIW43…HIVE` (actual hasta el 2026-12-13) | [`077edbff71b3a36c9bb2049838f06473d20d345141b0aa2399d579a3b47166af`](https://stellar.expert/explorer/testnet/tx/077edbff71b3a36c9bb2049838f06473d20d345141b0aa2399d579a3b47166af) |
| 16:00:45 | primera escritura del relayer en `CDIW43…HIVE` (ronda 179683204) | [`2213efc08e1009cd80a960289b06b49f80c4158ccb9200d97acbeef8ec605737`](https://stellar.expert/explorer/testnet/tx/2213efc08e1009cd80a960289b06b49f80c4158ccb9200d97acbeef8ec605737) |

**Los rechazos nunca llegan al ledger.** Horizon lista **1 transacción fallida** del relayer entre más de 7.000
(`include_failed=true`): [`07260c…b137`](https://stellar.expert/explorer/testnet/tx/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137), el bug de la ventana de upgrade reproducido a propósito antes de
corregirlo ([detalles](#inyección-de-fallos-dentro-de-la-ventana-de-upgrade)). Todo rechazo ocurre antes de enviar nada,
así que no tiene hash de transacción:

| Rechazo | Dónde se detecta | Evidencia |
| --- | --- | --- |
| Ronda repetida (`api:demo-1` enviada otra vez tras una caída) | contrato, durante la simulación | [`failure-crash.log`](docs/evidence/failure-crash.log) línea 34: `contract rejected replay — marked done` |
| Misma clave de idempotencia, cuerpo distinto | API, `409` | [`failure-crash.log`](docs/evidence/failure-crash.log) líneas 25–27 |
| Escritura con WASM on-chain ≠ artefactos (ventana de upgrade) o RPC caído | Upgrade Guard, escrituras pausadas | `WRITES PAUSED` en [`upgrade-while-running.log`](docs/evidence/upgrade-while-running.log) y [`failure-rpc.log`](docs/evidence/failure-rpc.log) |

Compruébalo tú mismo:

```bash
curl -s https://horizon-testnet.stellar.org/transactions/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137 | jq .successful   # false: el bug, reproducido antes de la corrección
curl -s https://horizon-testnet.stellar.org/transactions/4c7687f584bb7a705d69c85704eb7fac197010c4e3e98ed936fa8050f79403a8 | jq .successful   # true: el mismo escenario después de la corrección
```

Para revisar toda la cuenta, recorre
`https://horizon-testnet.stellar.org/accounts/GDNAHXDGXQW2DDKGAWM6SSZEW6LNDEZCKZDDZUIFXL7B3ZUQKOZYYY3F/transactions?include_failed=true&limit=200`
siguiendo `_links.next` y cuenta los `successful == false`.

## ⚙️ Configuración

| Variable | Por defecto | |
| --- | --- | --- |
| `JUAZEIRO_SIGNER_IDENTITY` / `JUAZEIRO_SIGNER_SECRET` | — | ver [SECURITY.md](docs/SECURITY.md) |
| `JUAZEIRO_READ_ONLY` | — | `1` ejecuta solo el indexador y la API: sin firmante, sin relayer, sin escrituras |
| `JUAZEIRO_WEB_DIR` | — | sirve el dashboard compilado (p. ej. `web/dist`) desde el puerto de la API |
| `JUAZEIRO_NETWORK` | `testnet` | el RPC y la passphrase vienen de `caatinga.config.ts` |
| `JUAZEIRO_CONTRACT` | `oracle` | nombre en la config/artefactos de Caatinga |
| `JUAZEIRO_PRICE_SOURCE` | `median` | Mediana de CoinGecko, Kraken y Coinbase (la ronda se omite con menos de 2 respuestas); `coingecko` solo; `mock` para demos sin conexión |
| `JUAZEIRO_MAX_PRICE_AGE_MS` | `300000` | se rechazan lecturas de CoinGecko más viejas que esto |
| `JUAZEIRO_MAX_DEVIATION_PCT` | `10` | un movimiento mayor necesita una lectura que lo confirme antes de firmarse |
| `JUAZEIRO_MAX_JOB_AGE_MS` | `120000` | una ronda encolada más vieja que esto expira en vez de entrar tarde (límite del contrato: 300 s) |
| `JUAZEIRO_API_TOKEN` | — | habilita `POST /v1/rounds` detrás de `Authorization: Bearer <token>`; sin definir = ruta apagada |
| `JUAZEIRO_ROUND_MS` | `30000` | cada cuánto se lee el precio; el plan gratuito de CoinGecko limita rondas más rápidas |
| `JUAZEIRO_PUBLISH_DEVIATION_PCT` | `0.5` | publica enseguida cuando el precio se movió más que esto desde la última ronda publicada |
| `JUAZEIRO_HEARTBEAT_MS` | `240000` | publica un precio sin cambios al menos con esta frecuencia; sumado a `JUAZEIRO_ROUND_MS` debe caber en el `resolution` del contrato (300 s), o el servicio no arranca |
| `JUAZEIRO_RPC_URL` | — | override, p. ej. el proxy inestable |
| `JUAZEIRO_DB` | `./data/juazeiro.db` | archivo SQLite de jobs y eventos indexados |
| `JUAZEIRO_GUARD_INTERVAL_MS` | `3000` | cada cuánto el Upgrade Guard compara ledger y artefactos |
| `JUAZEIRO_INDEXER_INTERVAL_MS` | `5000` | cada cuánto el indexador consulta `getEvents` |
| `JUAZEIRO_BACKFILL_LEDGERS` | `2000` | ledgers a recuperar en el primer arranque |
| `JUAZEIRO_FAULT_CRASH_AFTER_SIGN` | — | `1` sale justo después de firmar y persistir un sobre (solo para demos de fallos) |
| `PORT` | `8790` | |

## 📚 Documentación

Los documentos de `docs/` están en inglés.

| Documento | Contenido |
| --- | --- |
| [SUBMISSION.md](docs/SUBMISSION.md) | requisitos del bounty → dónde se cumple cada uno |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | componentes, ciclo de vida y flujos de escritura, decisiones de diseño |
| [API.md](docs/API.md) | referencia de los endpoints HTTP |
| [SECURITY.md](docs/SECURITY.md) | gestión de claves y controles de emergencia |
| [FRICTION_LOG.md](docs/FRICTION_LOG.md) | registro de fricciones con Caatinga + métricas de uso |
| [DEMO.md](docs/DEMO.md) | guion del video ([verlo](https://youtu.be/eaePpmIRGOk)) |

## 📄 Licencia

[MIT](LICENSE)
