# Juazeiro on Stellar mainnet

The oracle contract is deployed on mainnet with one browser wallet holding both roles (admin and relayer), so
every write the app makes is signed from the dashboard's **Wallet** card. Prices use 7 decimals
(`0.3502737` XLM/USD = `3502737`).

| | |
| --- | --- |
| Contract | `CONTRACT_ID` ([stellar.expert](https://stellar.expert/explorer/public/contract/CONTRACT_ID)) |
| Admin and relayer | `ADMIN_ADDRESS` |
| Deployed with | `JUAZEIRO_ADMIN=<wallet G…> npx ctg deploy oracle --network mainnet --source deployer` |

## Running the dashboard against mainnet

```bash
npm --prefix web ci && npm --prefix web run build
JUAZEIRO_NETWORK=mainnet JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   # http://localhost:8790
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
- **Mainnet tx:** TX_SUBMIT

### 2. `pause()`: stop submissions

- **What it does:** sets `paused`, so `submit` is refused while reads keep working. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:326`](../contracts/oracle/src/lib.rs#L326).
- **Where:** Wallet card → **Pause submissions**.
- **How it is called:** `togglePause` in [`web/src/components/WalletCard.tsx:110`](../web/src/components/WalletCard.tsx#L110)
  (button at line 165) → `setPaused(…, true)` in [`web/src/contract.ts:87`](../web/src/contract.ts#L87).
- **Mainnet tx:** TX_PAUSE

### 3. `correct_last_price(round, price)`: fix a wrong price

- **What it does:** replaces the price of the latest round (only that round, and only while it is at most 5 minutes
  old) and emits `PriceCorrected` with the old and new price. Works while paused. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:368`](../contracts/oracle/src/lib.rs#L368).
- **Where:** Wallet card → *XLM/USD price* field → **Correct last price**.
- **How it is called:** `correct` in [`web/src/components/WalletCard.tsx:119`](../web/src/components/WalletCard.tsx#L119)
  (button at line 186) reads `last_round()` with `lastRound()` ([`web/src/contract.ts:103`](../web/src/contract.ts#L103)),
  then calls `correctLastPrice()` in [`web/src/contract.ts:95`](../web/src/contract.ts#L95).
- **Mainnet tx:** TX_CORRECT

### 4. `unpause()`: resume submissions

- **What it does:** clears `paused`, so `submit` is accepted again. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:330`](../contracts/oracle/src/lib.rs#L330).
- **Where:** Wallet card → **Resume submissions** (the same button, once the contract is paused).
- **How it is called:** `togglePause` in [`web/src/components/WalletCard.tsx:110`](../web/src/components/WalletCard.tsx#L110)
  → `setPaused(…, false)` in [`web/src/contract.ts:87`](../web/src/contract.ts#L87).
- **Mainnet tx:** TX_UNPAUSE

### 5. `set_relayer(new_relayer)`: rotate the relayer key

- **What it does:** replaces the address allowed to `submit` and emits `RelayerChanged`. Admin only.
  Contract: [`contracts/oracle/src/lib.rs:313`](../contracts/oracle/src/lib.rs#L313).
- **Where:** Wallet card → *Relayer address* field (empty = this wallet) → **Set relayer**.
- **How it is called:** `rotateRelayer` in [`web/src/components/WalletCard.tsx:124`](../web/src/components/WalletCard.tsx#L124)
  (button at line 196) → `setRelayer()` in [`web/src/contract.ts:99`](../web/src/contract.ts#L99).
- **Mainnet tx:** TX_RELAYER

## Reads used by the same screen

`admin()`, `relayer()` and `paused()` ([`web/src/contract.ts`](../web/src/contract.ts), `readRoles`) and
`last_round()` are simulated, so they cost nothing and produce no transaction.
