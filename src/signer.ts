import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Keypair } from "@stellar/stellar-sdk";

const run = promisify(execFile);

/**
 * Resolves the relayer key without it ever touching the repo or the logs.
 *
 * 1. JUAZEIRO_SIGNER_SECRET — injected at runtime by a secret manager (production).
 * 2. JUAZEIRO_SIGNER_IDENTITY — a Stellar CLI identity alias; the secret is read from the
 *    local keystore (~/.config/stellar) at boot and kept only in memory (local dev).
 *
 * See docs/SECURITY.md.
 */
export async function loadSigner(): Promise<Keypair> {
  const secret = process.env.JUAZEIRO_SIGNER_SECRET;
  if (secret) {
    delete process.env.JUAZEIRO_SIGNER_SECRET; // don't leak into child processes
    return Keypair.fromSecret(secret.trim());
  }

  const identity = process.env.JUAZEIRO_SIGNER_IDENTITY;
  if (identity) {
    if (!/^[A-Za-z0-9_-]+$/.test(identity)) throw new Error("JUAZEIRO_SIGNER_IDENTITY must be an identity alias");
    try {
      const { stdout } = await run("stellar", ["keys", "secret", identity]);
      return Keypair.fromSecret(stdout.trim());
    } catch {
      throw new Error(`Could not read Stellar CLI identity "${identity}". Check: stellar keys ls`);
    }
  }

  throw new Error("No signer configured. Set JUAZEIRO_SIGNER_IDENTITY (dev) or JUAZEIRO_SIGNER_SECRET (prod).");
}
