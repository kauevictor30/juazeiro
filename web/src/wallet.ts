// Stellar Wallets Kit: picks the wallet and signs. Browser only.

import { StellarWalletsKit } from "@creit.tech/stellar-wallets-kit/sdk";
import { defaultModules } from "@creit.tech/stellar-wallets-kit/modules/utils";
import type { Networks } from "@creit.tech/stellar-wallets-kit/types";
import type { Rpc } from "./contract";

let initialized = false;

function kit(network: Rpc): typeof StellarWalletsKit {
  if (!initialized) {
    StellarWalletsKit.init({ modules: defaultModules() });
    initialized = true;
  }
  StellarWalletsKit.setNetwork(network.networkPassphrase as Networks);
  return StellarWalletsKit;
}

/** Opens the wallet picker (Varial/Freighter, xBull, Albedo, …) and returns the address the user approved. */
export async function connectWallet(network: Rpc): Promise<string> {
  return (await kit(network).authModal()).address;
}

export async function disconnectWallet(): Promise<void> {
  if (initialized) await StellarWalletsKit.disconnect();
}

/** Returns a signer for `address` that asks the wallet to sign a transaction XDR for this network. */
export function walletSigner(network: Rpc, address: string): (xdr: string) => Promise<string> {
  return async (xdr) =>
    (await kit(network).signTransaction(xdr, { address, networkPassphrase: network.networkPassphrase })).signedTxXdr;
}
