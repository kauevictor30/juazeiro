import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

/**
 * - retryable:   transport/RPC hiccups, TRY_AGAIN_LATER, timeouts. Safe to retry with backoff.
 * - stale-round: contract said OracleError::StaleRound (#1) — the round is already on-chain or
 *                superseded. For an idempotent writer this means "nothing left to do".
 * - paused:      contract said OracleError::Paused (#5) — the admin stopped submissions. Hold the
 *                job; it lands after unpause or expires.
 * - permanent:   anything else from the contract or a malformed request. Retrying cannot help.
 */
export type ChainErrorKind = "retryable" | "stale-round" | "paused" | "permanent";

export class ChainError extends Error {
  constructor(
    message: string,
    readonly kind: ChainErrorKind
  ) {
    super(message);
  }
}

/**
 * The RPC only keeps a window of ledgers (about 7 days on testnet). A cursor or start ledger older than that is
 * refused with "startLedger must be within the ledger range: <oldest> - <latest>"; retrying cannot help.
 */
export class LedgerRangeError extends ChainError {
  constructor(
    message: string,
    readonly oldestLedger: number
  ) {
    super(message, "permanent");
  }
}

/** The SDK rejects with the JSON-RPC error object ({ code, message }), not always an Error. */
export function asLedgerRangeError(err: unknown): LedgerRangeError | undefined {
  const message = String((err as { message?: unknown } | undefined)?.message ?? err);
  const match = /ledger range: (\d+) - \d+/.exec(message);
  return match ? new LedgerRangeError(message, Number(match[1])) : undefined;
}

export function isRetryable(err: unknown): boolean {
  // Unknown errors from the SDK/fetch layer are transport failures: retry them.
  return !(err instanceof ChainError) || err.kind === "retryable";
}

function classifyContractError(message: string): ChainErrorKind {
  if (/Error\(Contract, #1\)/.test(message)) return "stale-round";
  if (/Error\(Contract, #5\)/.test(message)) return "paused";
  if (/Error\(Contract, #\d+\)/.test(message)) return "permanent";
  return "retryable";
}

export type TxStatus = "SUCCESS" | "FAILED" | "NOT_FOUND";

export interface PriceEvent {
  id: string;
  contractId: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  round: number;
  price: bigint;
  /** Ledger timestamp the event was emitted at; absent in v1 events. */
  emittedAt?: number;
  payloadVersion: PayloadVersion;
}

/**
 * Event data by contract version; the topics are always `("price", round)`:
 * - v1: `price`
 * - v2: `(price, ledger_timestamp)`
 * - v3 (`#[contractevent]`): `{ price, ledger_timestamp }`
 */
export type PayloadVersion = 1 | 2 | 3;

/** `PriceCorrected`: the admin replaced the price of round `round` (always the latest one at that time). */
export interface PriceCorrection {
  id: string;
  contractId: string;
  ledger: number;
  round: number;
  oldPrice: bigint;
  newPrice: bigint;
}

export function decodeCorrection(value: xdr.ScVal): { oldPrice: bigint; newPrice: bigint } {
  const data = scValToNative(value) as { old_price: bigint; new_price: bigint };
  return { oldPrice: data.old_price, newPrice: data.new_price };
}

export function decodePriceData(value: xdr.ScVal): { price: bigint; emittedAt?: number; payloadVersion: PayloadVersion } {
  const data = scValToNative(value) as bigint | [bigint, bigint] | { price: bigint; ledger_timestamp: bigint };
  if (typeof data === "bigint") return { price: data, payloadVersion: 1 };
  if (Array.isArray(data)) return { price: data[0], emittedAt: Number(data[1]), payloadVersion: 2 };
  return { price: data.price, emittedAt: Number(data.ledger_timestamp), payloadVersion: 3 };
}

/** getEvents RPC limits: at most 5 contract IDs per filter and 5 filters per request. */
const IDS_PER_FILTER = 5;
const MAX_FILTERS = 5;

/**
 * One filter per chunk of 5 IDs, so a lineage longer than 5 is followed in full. Past 25 IDs
 * it throws instead of dropping contracts: a silently truncated lineage would split the series.
 */
export function priceEventFilters(contractIds: string[]) {
  if (contractIds.length > IDS_PER_FILTER * MAX_FILTERS) {
    throw new ChainError(
      `lineage has ${contractIds.length} contract ids; getEvents follows at most ${IDS_PER_FILTER * MAX_FILTERS}`,
      "permanent"
    );
  }
  // `("price", round)` publishes a round; `("price_corrected", round)` is the admin fixing the latest one.
  const topics = ["price", "price_corrected"].map((name) => [xdr.ScVal.scvSymbol(name).toXDR("base64"), "*"]);
  const filters = [];
  for (let i = 0; i < contractIds.length; i += IDS_PER_FILTER) {
    filters.push({ type: "contract" as const, contractIds: contractIds.slice(i, i + IDS_PER_FILTER), topics });
  }
  return filters;
}

/**
 * WASM hash a signed Soroban envelope was simulated against, read from its footprint.
 * After an in-place upgrade the contract runs other code, so that envelope would fail on-chain.
 */
export function envelopeWasmHash(tx: Transaction): string | undefined {
  const env = tx.toEnvelope();
  const ext = env.type === "envelopeTypeTx" ? env.v1.tx.ext : undefined;
  if (ext?.type !== "sorobanData") return undefined;
  const { readOnly, readWrite } = ext.sorobanData.resources.footprint;
  const code = [...readOnly, ...readWrite].find((key) => key.type === "contractCode");
  return code?.type === "contractCode" ? code.contractCode.hash.toString() : undefined;
}

export class Chain {
  readonly server: rpc.Server;

  constructor(
    readonly rpcUrl: string,
    readonly networkPassphrase: string
  ) {
    this.server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  }

  /** WASM hash the contract instance is actually running right now (ledger truth). */
  async wasmHash(contractId: string): Promise<string> {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    );
    const res = await this.server.getLedgerEntries(key);
    const entry = res.entries[0];
    if (!entry) throw new ChainError(`contract ${contractId} not found on-chain`, "permanent");
    const data = entry.val;
    const val = data.type === "contractData" ? data.contractData.val : undefined;
    const executable = val?.type === "scvContractInstance" ? val.instance.executable : undefined;
    if (executable?.type !== "contractExecutableWasm") {
      throw new ChainError(`contract ${contractId} is not a WASM contract instance`, "permanent");
    }
    return executable.wasmHash.toString(); // Hash renders as lowercase hex
  }

  /** Read-only call via simulation; no fees, no signature. */
  async read(contractId: string, method: string, sourcePublicKey: string): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(sourcePublicKey, "0"), {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new ChainError(`${method}: ${sim.error}`, classifyContractError(sim.error));
    }
    return sim.result ? scValToNative(sim.result.retval) : undefined;
  }

  /**
   * Builds, simulates (fees + footprint) and signs `submit(round, price)`.
   * Returns the signed tx so the caller can persist its hash BEFORE sending it.
   */
  async buildSubmit(contractId: string, signer: Keypair, round: number, price: bigint): Promise<Transaction> {
    const account = await this.server.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        new Contract(contractId).call(
          "submit",
          nativeToScVal(round, { type: "u64" }),
          nativeToScVal(price, { type: "i128" })
        )
      )
      .setTimeout(60)
      .build();

    let prepared: Transaction;
    try {
      prepared = await this.server.prepareTransaction(tx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new ChainError(`simulate submit: ${message}`, classifyContractError(message));
    }
    prepared.sign(signer);
    return prepared;
  }

  async send(tx: Transaction): Promise<string> {
    const res = await this.server.sendTransaction(tx);
    switch (res.status) {
      case "PENDING":
      case "DUPLICATE": // already in the mempool: same hash, nothing to do
        return res.hash;
      case "TRY_AGAIN_LATER":
        throw new ChainError("RPC asked to try again later", "retryable");
      default: {
        const detail = res.errorResult?.result.type ?? res.status;
        // txBadSeq / txTooLate are fixed by rebuilding, which the relayer does on retry.
        const kind: ChainErrorKind = /txBadSeq|txTooLate|txInsufficientFee/.test(detail) ? "retryable" : "permanent";
        throw new ChainError(`sendTransaction ${res.status}: ${detail}`, kind);
      }
    }
  }

  async status(hash: string): Promise<{ status: TxStatus; ledger?: number }> {
    const res = await this.server.getTransaction(hash);
    return { status: res.status as TxStatus, ledger: "ledger" in res ? res.ledger : undefined };
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  /** Price events across every contract ID in the lineage, paginated by cursor. */
  async priceEvents(
    contractIds: string[],
    from: { startLedger: number } | { cursor: string }
  ): Promise<{ events: PriceEvent[]; corrections: PriceCorrection[]; fetched: number; cursor: string; latestLedger: number }> {
    const filters = priceEventFilters(contractIds);
    const res = await this.server
      .getEvents("cursor" in from ? { filters, cursor: from.cursor, limit: 200 } : { filters, startLedger: from.startLedger, limit: 200 })
      .catch((err: unknown) => {
        throw asLedgerRangeError(err) ?? err;
      });
    const events: PriceEvent[] = [];
    const corrections: PriceCorrection[] = [];
    for (const e of res.events) {
      const base = { id: e.id, contractId: e.contractId?.contractId() ?? "", ledger: e.ledger, round: Number(scValToNative(e.topic[1]!)) };
      if (scValToNative(e.topic[0]!) === "price_corrected") {
        corrections.push({ ...base, ...decodeCorrection(e.value) });
      } else {
        events.push({ ...base, ledgerClosedAt: e.ledgerClosedAt, txHash: e.txHash, ...decodePriceData(e.value) });
      }
    }
    return { events, corrections, fetched: res.events.length, cursor: res.cursor, latestLedger: res.latestLedger };
  }
}
