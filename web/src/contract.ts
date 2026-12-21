// Contract reads and admin transactions made from the browser. No wallet code here: signing is passed in, so this
// module also runs in Node (tests, scripts). The backend signs rounds with its own key.

import { Account, Address, BASE_FEE, Contract, TransactionBuilder, nativeToScVal, rpc, scValToNative, type xdr } from "@stellar/stellar-sdk";

export interface Rpc {
  url: string;
  networkPassphrase: string;
}

export interface ContractRoles {
  admin: string;
  relayer: string;
  paused: boolean;
}

const server = (network: Rpc) => new rpc.Server(network.url, { allowHttp: network.url.startsWith("http://") });

/** Read-only calls through simulation: no fee, no signature, and the source account does not need to exist. */
async function read(network: Rpc, contractId: string, method: string, source: string): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(source, "0"), { fee: BASE_FEE, networkPassphrase: network.networkPassphrase })
    .addOperation(new Contract(contractId).call(method))
    .setTimeout(30)
    .build();
  const sim = await server(network).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    // MissingValue: the deployed WASM has no such function (a version from before admin/pause/SEP-40).
    if (/MissingValue/.test(sim.error)) {
      throw new Error(`The deployed contract has no ${method}(): upgrade it to the current WASM (npm run upgrade).`);
    }
    throw new Error(`${method}: ${sim.error}`);
  }
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

export async function readRoles(network: Rpc, contractId: string, source: string): Promise<ContractRoles> {
  const [admin, relayer, paused] = await Promise.all(
    ["admin", "relayer", "paused"].map((method) => read(network, contractId, method, source)),
  );
  return { admin: String(admin), relayer: String(relayer), paused: Boolean(paused) };
}

/** XLM balance in stroops, or null when the account does not exist on this network (not funded yet). */
export async function xlmBalance(network: Rpc, address: string): Promise<bigint | null> {
  try {
    const entry = await server(network).getAccountEntry(address);
    return BigInt(entry.balance);
  } catch (err) {
    if (err instanceof Error && /not found/i.test(err.message)) return null;
    throw err;
  }
}

/**
 * Builds a contract call, simulates it (fees + auth footprint), has the wallet sign it and waits for the ledger.
 * The contract checks `require_auth()` on the admin or relayer, so any other signer fails on-chain no matter what
 * this UI shows.
 */
export async function invoke(
  network: Rpc,
  contractId: string,
  source: string,
  method: string,
  args: xdr.ScVal[],
  sign: (xdr: string) => Promise<string>,
): Promise<string> {
  const rpcServer = server(network);
  const account = await rpcServer.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: network.networkPassphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
  const signedTxXdr = await sign(prepared.toXDR());
  const sent = await rpcServer.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, network.networkPassphrase));
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`sendTransaction ${sent.status}`);
  }
  const done = await rpcServer.pollTransaction(sent.hash, { attempts: 20 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${done.status}`);
  return sent.hash;
}

export type Sign = (xdr: string) => Promise<string>;

/** `pause()` / `unpause()`, admin only. */
export const setPaused = (network: Rpc, contractId: string, admin: string, paused: boolean, sign: Sign) =>
  invoke(network, contractId, admin, paused ? "pause" : "unpause", [], sign);

/** `submit(round, price)`, relayer only: rounds must increase; price has the contract's 7 decimals. */
export const submitPrice = (network: Rpc, contractId: string, relayer: string, round: bigint, price: bigint, sign: Sign) =>
  invoke(network, contractId, relayer, "submit", [nativeToScVal(round, { type: "u64" }), nativeToScVal(price, { type: "i128" })], sign);

/** `correct_last_price(round, price)`, admin only: rewrites the latest round, works even while paused. */
export const correctLastPrice = (network: Rpc, contractId: string, admin: string, round: bigint, price: bigint, sign: Sign) =>
  invoke(network, contractId, admin, "correct_last_price", [nativeToScVal(round, { type: "u64" }), nativeToScVal(price, { type: "i128" })], sign);

/** `set_relayer(new_relayer)`, admin only. */
export const setRelayer = (network: Rpc, contractId: string, admin: string, relayer: string, sign: Sign) =>
  invoke(network, contractId, admin, "set_relayer", [new Address(relayer).toScVal()], sign);

/** `last_round()`: the round the next submit must exceed and the one correct_last_price targets. */
export async function lastRound(network: Rpc, contractId: string, source: string): Promise<bigint> {
  return BigInt((await read(network, contractId, "last_round", source)) as bigint | number);
}
