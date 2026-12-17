import { useState } from "react";
import type { Health } from "../api";
import type { ContractRoles } from "../contract";

// The Stellar SDK and the wallet kit are about 1 MB: loaded on the first click, not with the dashboard.
const contract = () => import("../contract");
const wallet = () => import("../wallet");
import { Card } from "./Card";
import { CopyButton } from "./CopyButton";

type Role = "admin" | "relayer" | "none";

function roleOf(address: string, roles: ContractRoles): Role {
  if (address === roles.admin) return "admin";
  if (address === roles.relayer) return "relayer";
  return "none";
}

const ROLE_TEXT: Record<Role, string> = {
  admin: "Admin: can pause, resume, rotate the relayer and upgrade.",
  relayer: "Relayer: the key the service signs rounds with. Keep it in the service, not in a browser wallet.",
  none: "No role on this contract: read-only.",
};

/** 1 XLM = 10 000 000 stroops. */
function formatXlm(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, "0").slice(0, 2);
  return `${whole.toLocaleString("en-US")}.${frac} XLM`;
}

function explorerTx(passphrase: string, hash: string): string {
  const net = passphrase.startsWith("Public Global") ? "public" : "testnet";
  return `https://stellar.expert/explorer/${net}/tx/${hash}`;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function WalletCard({ health }: { health: Health | undefined }) {
  const [address, setAddress] = useState<string | null>(null);
  const [roles, setRoles] = useState<ContractRoles | null>(null);
  const [balance, setBalance] = useState<bigint | null | undefined>(undefined);
  const [busy, setBusy] = useState<"connect" | "pause" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const network = health?.rpc ?? null;
  const contractId = health?.contract.contractId;

  const refresh = async (who: string) => {
    if (!network || !contractId) return;
    const { readRoles, xlmBalance } = await contract();
    const [r, b] = await Promise.all([readRoles(network, contractId, who), xlmBalance(network, who)]);
    setRoles(r);
    setBalance(b);
  };

  const connect = async () => {
    if (!network) return;
    setBusy("connect");
    setError(null);
    try {
      const who = await (await wallet()).connectWallet(network);
      setAddress(who);
      await refresh(who);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    await wallet()
      .then((m) => m.disconnectWallet())
      .catch(() => undefined);
    setAddress(null);
    setRoles(null);
    setBalance(undefined);
    setLastTx(null);
    setError(null);
  };

  const togglePause = async () => {
    if (!network || !contractId || !address || !roles) return;
    setBusy("pause");
    setError(null);
    try {
      const [{ setPaused }, { walletSigner }] = await Promise.all([contract(), wallet()]);
      setLastTx(await setPaused(network, contractId, address, !roles.paused, walletSigner(network, address)));
      await refresh(address);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  };

  const role = address && roles ? roleOf(address, roles) : null;

  return (
    <Card title="Wallet" id="wallet-title" aside={role && <span className="badge badge-wood">{role}</span>}>
      {!network ? (
        <p className="muted">Waiting for /health to know which network to connect to…</p>
      ) : !address ? (
        <>
          <p className="muted">
            Connect a Stellar wallet (Varial/Freighter, xBull, Albedo, …) on <strong>{health?.contract.network}</strong> to see
            its balance and its role on the oracle contract.
          </p>
          <button type="button" className="btn btn-primary" onClick={connect} disabled={busy !== null}>
            {busy === "connect" ? "Connecting…" : "Connect wallet"}
          </button>
        </>
      ) : (
        <div className="form">
          <div className="field">
            <span className="muted">Address</span>
            <div className="row">
              <code className="mono wallet-address">{address}</code>
              <CopyButton value={address} label="Copy wallet address" />
            </div>
          </div>
          <p>
            <span className="muted">Balance: </span>
            {balance === undefined ? "…" : balance === null ? "account not funded on this network" : formatXlm(balance)}
          </p>
          {role && <p>{ROLE_TEXT[role]}</p>}
          {roles && (
            <p>
              <span className="muted">Contract: </span>
              {roles.paused ? <strong className="warn-text">paused, submit is refused</strong> : "accepting rounds"}
            </p>
          )}
          <div className="row">
            {role === "admin" && (
              <button type="button" className="btn btn-primary" onClick={togglePause} disabled={busy !== null}>
                {busy === "pause" ? "Waiting for the wallet…" : roles?.paused ? "Resume submissions" : "Pause submissions"}
              </button>
            )}
            <button type="button" className="btn" onClick={disconnect} disabled={busy !== null}>
              Disconnect
            </button>
          </div>
        </div>
      )}
      <div aria-live="polite">
        {lastTx && network && (
          <div className="result result-ok">
            <strong>Confirmed on-chain</strong>
            <p>
              <a href={explorerTx(network.networkPassphrase, lastTx)} target="_blank" rel="noreferrer">
                View the transaction on stellar.expert
              </a>
            </p>
          </div>
        )}
        {error && (
          <div className="result result-err">
            <strong>Wallet error</strong>
            <p>{error}</p>
          </div>
        )}
      </div>
    </Card>
  );
}
