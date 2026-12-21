# Juazeiro on Stellar mainnet

The oracle contract is deployed on mainnet with one browser wallet holding both roles (admin and relayer), so
every write the app makes is signed from the dashboard's **Wallet** card. Prices use 7 decimals
(`0.3502737` XLM/USD = `3502737`).

| | |
| --- | --- |
| Contract | `CC2UF3HA56LN5NO72OSKXQTSCLUBV3CG2ZG6UWJXQQLPLLYOLSTLECRY` ([stellar.expert](https://stellar.expert/explorer/public/contract/CC2UF3HA56LN5NO72OSKXQTSCLUBV3CG2ZG6UWJXQQLPLLYOLSTLECRY)) |
| Admin and relayer | `GAFZSD2VWCE4IG5QMTNHFNMAK4BNPLRQAL5LBRZ4ELENR5BXX7VBHYXJ` |
| WASM upload | [c83d8223…a1b7](https://stellar.expert/explorer/public/tx/c83d82234caaec0d55d9311b1d830803194d884f965c93e1ebcb24888fb3a1b7) |
| Deploy | [0247e9a8…2cb1](https://stellar.expert/explorer/public/tx/0247e9a8f8069c1aff5844857fc87648796357edc603fb52a4653609577c2cb1) |
| Deployed with | `stellar contract deploy --wasm-hash a1a64544…a4e9 --source deployer -- --admin <wallet> --relayer <wallet>` |

## Running the dashboard against mainnet

```bash
npm --prefix web ci && npm --prefix web run build
JUAZEIRO_NETWORK=mainnet JUAZEIRO_DB=data/mainnet.db JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   # http://localhost:8790
```

`/health` tells the dashboard which network, RPC and contract ID to use. Connect the admin wallet in the
**Wallet** card: the buttons below only appear for the role the wallet holds on the contract.

## The five functions

Every call goes through one helper, `invoke()` in [`web/src/contract.ts:59`](../web/src/contract.ts#L59):
it builds the contract call, simulates it with `prepareTransaction` (fees and auth footprint), asks the wallet to
sign it (`walletSigner` in [`web/src/wallet.ts:29`](../web/src/wallet.ts#L29), Stellar Wallets Kit) and waits
for the ledger. The contract enforces `require_auth()`, so a wallet without the role fails on-chain.

### 1. `submit(round, price)`: publish a price

- **What it does:** stores the XLM/USD price observed at unix time `round` and emits `PricePublished`. Rounds must
  strictly increase and be at most 5 minutes old; refused while paused. Relayer only.
  Contract: [`contracts/oracle/src/lib.rs:165`](../contracts/oracle/src/lib.rs#L165).
- **Where:** Wallet card → *XLM/USD price* field → **Publish price (submit)**.
- **How it is called:** `submit` handler in [`web/src/components/WalletCard.tsx:116`](../web/src/components/WalletCard.tsx#L116)
  (button at line 181) → `submitPrice()` in [`web/src/contract.ts:91`](../web/src/contract.ts#L91), with `round` = now − 5 s.
- **Mainnet tx:** [16558b2d…7bb1](https://stellar.expert/explorer/public/tx/16558b2d46ccefbf71550ccf56e7ea773b2fbec81a4562a5df377fd5a86b7bb1)

### 2. `pause()`: stop submissions

- **What it does:** sets `paused`, so `submit` is refused while reads keep working. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:326`](../contracts/oracle/src/lib.rs#L326).
- **Where:** Wallet card → **Pause submissions**.
- **How it is called:** `togglePause` in [`web/src/components/WalletCard.tsx:110`](../web/src/components/WalletCard.tsx#L110)
  (button at line 165) → `setPaused(…, true)` in [`web/src/contract.ts:87`](../web/src/contract.ts#L87).
- **Mainnet tx:** [56829e99…dec9](https://stellar.expert/explorer/public/tx/56829e9958617eba2a6ec8d73548e937f8d379b92af6f21993e42d2417fcdec9)

### 3. `correct_last_price(round, price)`: fix a wrong price

- **What it does:** replaces the price of the latest round (only that round, and only while it is at most 5 minutes
  old) and emits `PriceCorrected` with the old and new price. Works while paused. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:368`](../contracts/oracle/src/lib.rs#L368).
- **Where:** Wallet card → *XLM/USD price* field → **Correct last price**.
- **How it is called:** `correct` in [`web/src/components/WalletCard.tsx:119`](../web/src/components/WalletCard.tsx#L119)
  (button at line 186) reads `last_round()` with `lastRound()` ([`web/src/contract.ts:103`](../web/src/contract.ts#L103)),
  then calls `correctLastPrice()` in [`web/src/contract.ts:95`](../web/src/contract.ts#L95).
- **Mainnet tx:** [0a5f0512…5329](https://stellar.expert/explorer/public/tx/0a5f05124b47995e94452ee1b5863916d18ea100e9ce0935c56925d62d9b5329)

### 4. `unpause()`: resume submissions

- **What it does:** clears `paused`, so `submit` is accepted again. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:330`](../contracts/oracle/src/lib.rs#L330).
- **Where:** Wallet card → **Resume submissions** (the same button, once the contract is paused).
- **How it is called:** `togglePause` in [`web/src/components/WalletCard.tsx:110`](../web/src/components/WalletCard.tsx#L110)
  → `setPaused(…, false)` in [`web/src/contract.ts:87`](../web/src/contract.ts#L87).
- **Mainnet tx:** [365f5702…cb9a](https://stellar.expert/explorer/public/tx/365f57022e625d0e64ca64e2b08566fcdcf67997aca88862b043be3da154cb9a)

### 5. `set_relayer(new_relayer)`: rotate the relayer key

- **What it does:** replaces the address allowed to `submit` and emits `RelayerChanged`. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:313`](../contracts/oracle/src/lib.rs#L313).
- **Where:** Wallet card → *Relayer address* field (empty = this wallet) → **Set relayer**.
- **How it is called:** `rotateRelayer` in [`web/src/components/WalletCard.tsx:124`](../web/src/components/WalletCard.tsx#L124)
  (button at line 196) → `setRelayer()` in [`web/src/contract.ts:99`](../web/src/contract.ts#L99).
- **Mainnet tx:** [945dd8b4…11ba](https://stellar.expert/explorer/public/tx/945dd8b4338e4f82b592eeef081b9edb8b1482525b148f12e22cec3a167311ba)

## Reads used by the same screen

`admin()`, `relayer()` and `paused()` ([`web/src/contract.ts`](../web/src/contract.ts), `readRoles`) and
`last_round()` are simulated, so they cost nothing and produce no transaction.
