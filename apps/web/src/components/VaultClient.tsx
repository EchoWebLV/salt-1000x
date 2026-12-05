"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import SiteNav from "./SiteNav";
import {
  MAINNET_USDC_MINT,
  buildClaimSaltIx,
  buildDepositLpIx,
  buildSettleMinerRoundIx,
  getClientRpcUrl,
  withPriorityFee,
} from "@/lib/salt-1000x-tx";
import { useSolanaWallet, type WalletProviderId } from "@/lib/wallet";

type VaultPosition = {
  marketId: number;
  isOpen: boolean;
  pendingRoundId?: number;
  needsRoundSettlement?: boolean;
  roundPendingSalt: number;
  unclaimedSalt: number;
  claimableNowSalt?: number;
  totalClaimedSalt: number;
};

type VaultState = {
  walletUsdc: number;
  walletSol: number;
  config: {
    usdcMint: string;
    saltMint: string;
    motherlodeVault: string;
    lpLiquidityUsdc: number;
    lockedPayoutUsdc: number;
    availableLpUsdc: number;
    motherlodeSalt: number;
    motherlodePerRoundSalt: number;
    refiningFeeBps: number;
    jackpotOddsDenom: number;
    totalBurnedSalt: number;
    totalActiveWeight: number;
  } | null;
  userPositions: VaultPosition[];
};

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const solscanTxUrl = (sig: string) =>
  process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "devnet"
    ? `https://solscan.io/tx/${sig}?cluster=devnet`
    : `https://solscan.io/tx/${sig}`;

export default function VaultClient() {
  const wallet = useSolanaWallet();
  const connection = useMemo(
    () => new Connection(getClientRpcUrl(), "confirmed"),
    []
  );

  const [state, setState] = useState<VaultState | null>(null);
  const [lpAmount, setLpAmount] = useState("25");
  const [lpBusy, setLpBusy] = useState(false);
  const [lpMsg, setLpMsg] = useState<{ text: string; warn: boolean; tx?: string } | null>(
    null
  );
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimMsg, setClaimMsg] = useState<{
    text: string;
    warn: boolean;
    tx?: string;
  } | null>(null);

  const fetchVaultState = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ marketId: "0" });
      if (wallet.publicKey) qs.set("owner", wallet.publicKey.toBase58());
      const res = await fetch(`/api/salt/state?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      setState((await res.json()) as VaultState);
    } catch {
      // Keep prior state
    }
  }, [wallet.publicKey]);

  useEffect(() => {
    void fetchVaultState();
    const id = setInterval(fetchVaultState, 5_000);
    return () => clearInterval(id);
  }, [fetchVaultState]);

  async function handleDepositLp() {
    if (!wallet.publicKey || !state?.config) return;
    const amt = Number(lpAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setLpMsg({ text: "Enter a valid USDC amount.", warn: true });
      return;
    }
    if (amt > state.walletUsdc + 1e-6) {
      setLpMsg({
        text: `Insufficient wallet USDC ($${state.walletUsdc.toFixed(2)} available).`,
        warn: true,
      });
      return;
    }

    setLpBusy(true);
    setLpMsg(null);
    try {
      const usdcMint = new PublicKey(state.config.usdcMint || MAINNET_USDC_MINT);
      const ix = buildDepositLpIx({
        depositor: wallet.publicKey,
        usdcMint,
        amountUsdcRaw: BigInt(Math.round(amt * 1_000_000)),
      });
      const txid = await wallet.signAndSendTransaction(
        withPriorityFee(new Transaction().add(ix), 150_000),
        connection
      );
      setLpMsg({
        text: `Seeded LP Vault with $${amt.toFixed(2)} USDC.`,
        warn: false,
        tx: txid,
      });
      await fetchVaultState();
    } catch (e) {
      setLpMsg({
        text: e instanceof Error ? e.message : "LP deposit failed.",
        warn: true,
      });
    } finally {
      setLpBusy(false);
    }
  }

  async function handleClaimSalt() {
    if (!wallet.publicKey || !state?.config) return;
    const claimPos = (state.userPositions ?? []).find(
      (p) => (p.claimableNowSalt ?? p.unclaimedSalt) > 0
    );
    if (!claimPos) {
      setClaimMsg({ text: "Nothing claimable yet.", warn: true });
      return;
    }

    setClaimBusy(true);
    setClaimMsg(null);
    try {
      const settleIxs = (state.userPositions ?? [])
        .filter((p) => p.needsRoundSettlement && p.pendingRoundId && p.pendingRoundId > 0)
        .map((p) =>
          buildSettleMinerRoundIx({
            owner: wallet.publicKey!,
            marketId: p.marketId,
            roundId: p.pendingRoundId!,
          })
        );
      const ix = buildClaimSaltIx({
        owner: wallet.publicKey,
        marketId: claimPos.marketId,
        saltMint: new PublicKey(state.config.saltMint),
        motherlodeVault: new PublicKey(state.config.motherlodeVault),
      });
      const txid = await wallet.signAndSendTransaction(
        withPriorityFee(new Transaction().add(...settleIxs, ix)),
        connection
      );
      setClaimMsg({
        text: "Claimed $SALT straight to your wallet!",
        warn: false,
        tx: txid,
      });
      await fetchVaultState();
    } catch (e) {
      setClaimMsg({
        text: e instanceof Error ? e.message : "Claim failed.",
        warn: true,
      });
    } finally {
      setClaimBusy(false);
    }
  }

  const walletButtons: Array<{ id: WalletProviderId; label: string }> = [
    { id: "solflare", label: "Solflare" },
    { id: "phantom", label: "Phantom" },
    { id: "backpack", label: "Backpack" },
  ];

  const cfg = state?.config;
  const refiningPct = Math.round((cfg?.refiningFeeBps ?? 1000) / 100);
  const userPending = (state?.userPositions ?? []).reduce(
    (s, p) => s + p.roundPendingSalt,
    0
  );
  const userClaimable = (state?.userPositions ?? []).reduce(
    (s, p) => s + (p.claimableNowSalt ?? p.unclaimedSalt),
    0
  );
  const userClaimed = (state?.userPositions ?? []).reduce(
    (s, p) => s + p.totalClaimedSalt,
    0
  );
  const netAfterTax = userClaimable * (1 - (cfg?.refiningFeeBps ?? 1000) / 10_000);

  return (
    <main className="page">
      <SiteNav
        rightSlot={
          wallet.publicKey ? (
            <>
              <span className="num">${(state?.walletUsdc ?? 0).toFixed(2)} USDC</span>
              <span className="muted num">
                {(state?.walletSol ?? 0).toFixed(3)} SOL
              </span>
              <span className="pill num">{shortAddr(wallet.publicKey.toBase58())}</span>
              <button type="button" className="link" onClick={wallet.disconnect}>
                Sign out
              </button>
            </>
          ) : (
            walletButtons.map((w) => (
              <button
                key={w.id}
                type="button"
                className="ghost"
                disabled={wallet.connecting}
                onClick={() => wallet.connect(w.id)}
              >
                {w.label}
              </button>
            ))
          )
        }
      />

      <div className="page-body">
        <div className="hero">
          <div>
            <h1>Vault &amp; Refining</h1>
            <p>
              Back 500x–1000x trader payouts via the counter-party USDC vault or claim
              your refined $SALT block rewards.
            </p>
          </div>
          <span className="pill num">
            Motherlode: {(cfg?.motherlodeSalt ?? 0).toFixed(2)} SALT
          </span>
        </div>

        <div className="twocol">
        <section className="card" aria-label="Counter-Party LP Vault">
          <div className="row">
            <h2>Counter-Party LP Vault</h2>
            <span className="pill num">
              ${(cfg?.availableLpUsdc ?? 0).toFixed(2)} avail
            </span>
          </div>

          <dl className="sum">
            <div>
              <dt>Total LP Liquidity</dt>
              <dd className="num">${(cfg?.lpLiquidityUsdc ?? 0).toFixed(2)} USDC</dd>
            </div>
            <div>
              <dt>Locked for Open Payouts</dt>
              <dd className="num">${(cfg?.lockedPayoutUsdc ?? 0).toFixed(2)} USDC</dd>
            </div>
            <div>
              <dt>Available to Underwrite</dt>
              <dd className="num up">${(cfg?.availableLpUsdc ?? 0).toFixed(2)} USDC</dd>
            </div>
            <div>
              <dt>Your Wallet USDC</dt>
              <dd className="num">${(state?.walletUsdc ?? 0).toFixed(2)} USDC</dd>
            </div>
          </dl>

          <div className="field">
            <label className="lbl" htmlFor="vault-lp-amt">
              Seed LP Amount (USDC)
            </label>
            <div className="amt">
              <input
                id="vault-lp-amt"
                type="number"
                min="1"
                step="any"
                value={lpAmount}
                onChange={(e) => setLpAmount(e.target.value)}
              />
              {[25, 50, 100, 250].map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={Number(lpAmount) === v}
                  onClick={() => setLpAmount(String(v))}
                >
                  ${v}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="go long"
            disabled={!wallet.publicKey || lpBusy || (state?.walletUsdc ?? 0) <= 0}
            onClick={() => void handleDepositLp()}
          >
            {!wallet.publicKey
              ? "Connect wallet to Seed LP"
              : lpBusy
              ? "Sign in wallet…"
              : `Deposit $${lpAmount || 0} USDC to LP Vault`}
          </button>

          {lpMsg && (
            <div className={`note ${lpMsg.warn ? "warn" : ""}`} role="status">
              {lpMsg.text}{" "}
              {lpMsg.tx && (
                <a href={solscanTxUrl(lpMsg.tx)} target="_blank" rel="noreferrer">
                  View tx
                </a>
              )}
            </div>
          )}

          <p className="fine">
            Isolated perps lock 11x margin (net margin + 10x profit cap) from the
            LP vault. Losing trades and liquidation remainder stay in the LP vault.
          </p>
        </section>

        <section className="card" aria-label="ORE v3 Refining and Claim">
          <div className="row">
            <h2>Refining &amp; Claim Engine</h2>
            <span className="pill">-{refiningPct}% tax → Motherlode</span>
          </div>

          <dl className="sum">
            <div>
              <dt>Active Miners Weight</dt>
              <dd className="num">
                {Math.round(cfg?.totalActiveWeight ?? 0).toLocaleString("en-US")}
              </dd>
            </div>
            <div>
              <dt>Your Round Pending</dt>
              <dd className="num">{userPending.toFixed(4)} SALT</dd>
            </div>
            <div>
              <dt>Your Claimable ({100 - refiningPct}% net)</dt>
              <dd className="num up">{userClaimable.toFixed(4)} SALT</dd>
            </div>
            <div>
              <dt>Your Claimed Balance</dt>
              <dd className="num">{userClaimed.toFixed(4)} SALT</dd>
            </div>
            <div>
              <dt>Motherlode Jackpot (1 in {cfg?.jackpotOddsDenom ?? 250})</dt>
              <dd className="num">{(cfg?.motherlodeSalt ?? 0).toFixed(2)} SALT</dd>
            </div>
            <div>
              <dt>Total Burned Forever</dt>
              <dd className="num up">{(cfg?.totalBurnedSalt ?? 0).toFixed(2)} SALT</dd>
            </div>
          </dl>

          <button
            type="button"
            className="go"
            disabled={!wallet.publicKey || claimBusy || userClaimable <= 0}
            onClick={() => void handleClaimSalt()}
          >
            {!wallet.publicKey
              ? "Connect wallet to Claim $SALT"
              : claimBusy
              ? "Claiming…"
              : userClaimable > 0
              ? `Claim ${netAfterTax.toFixed(3)} $SALT`
              : "No Claimable $SALT Yet"}
          </button>

          {claimMsg && (
            <div className={`note ${claimMsg.warn ? "warn" : ""}`} role="status">
              {claimMsg.text}{" "}
              {claimMsg.tx && (
                <a href={solscanTxUrl(claimMsg.tx)} target="_blank" rel="noreferrer">
                  View tx
                </a>
              )}
            </div>
          )}

          <div className="kv">
            <div className="kv-row">
              <span className="muted">Claim Refining Fee</span>
              <span className="num">{refiningPct}% stays unminted/vaulted in Motherlode</span>
            </div>
            <div className="kv-row">
              <span className="muted">Buyback Split</span>
              <span className="num">50% Burn · 40% Motherlode · 10% Ops</span>
            </div>
          </div>
        </section>
        </div>
      </div>
    </main>
  );
}
