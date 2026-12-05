"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Avatar from "./Avatar";
import SiteNav from "./SiteNav";
import { PYTH_MARKETS, SALT_1000X_PROGRAM_ID } from "@/lib/salt-1000x-tx";

type PriceMarket = {
  id: number;
  symbol: string;
  displayName: string;
  price: number;
  maxLeverage: number;
  source: string;
};

type MinerRow = {
  owner: string;
  marketId: number;
  isOpen: boolean;
  isLong: boolean;
  leverage: number;
  notionalUsdc: number;
  roundPendingSalt: number;
  unclaimedSalt: number;
  claimableNowSalt?: number;
  totalClaimedSalt: number;
};

type RoundRow = {
  roundId: number;
  minersCount: number;
  totalWeight: number;
  longWeight: number;
  shortWeight: number;
  saltReward: number;
  motherlodePayout: number;
  settled: boolean;
};

type ExploreState = {
  currentRound: number;
  roundSecondsLeft: number;
  recentRounds?: RoundRow[];
  programId: string;
  config: {
    admin: string;
    opsTreasury: string;
    lpVault: string;
    feeVault: string;
    saltMint: string;
    motherlodeVault: string;
    maxSupplySalt: number;
    emissionPerMinSalt: number;
    motherlodePerRoundSalt: number;
    jackpotOddsDenom: number;
    lpLiquidityUsdc: number;
    lockedPayoutUsdc: number;
    availableLpUsdc: number;
    motherlodeHits: number;
    lastJackpotAmount: number;
    totalAllocatedSalt?: number;
    totalMintedSalt: number;
    totalBurnedSalt: number;
    motherlodeSalt: number;
    totalActiveWeight: number;
    totalVolumeUsdc: number;
    totalTrades: number;
    totalLiquidations: number;
  } | null;
  markets: Array<{
    marketId: number;
    maxLeverage: number;
    totalLongOiUsd: number;
    totalShortOiUsd: number;
    activePositions: number;
    enabled: boolean;
  } | null>;
  allMiners?: MinerRow[];
  miners: MinerRow[];
};

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const solscanAcc = (a: string) =>
  process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "devnet"
    ? `https://solscan.io/account/${a}?cluster=devnet`
    : `https://solscan.io/account/${a}`;

const fmtPx = (p: number) =>
  p.toLocaleString("en-US", {
    minimumFractionDigits: p >= 10_000 ? 1 : p >= 1_000 ? 2 : 3,
    maximumFractionDigits: p >= 10_000 ? 1 : p >= 1_000 ? 2 : 3,
  });

export default function ExploreClient() {
  const [state, setState] = useState<ExploreState | null>(null);
  const [prices, setPrices] = useState<PriceMarket[]>(() =>
    PYTH_MARKETS.map((m) => ({
      id: m.id,
      symbol: m.symbol,
      displayName: m.displayName,
      price: m.fallbackPrice,
      maxLeverage: m.maxLeverage,
      source: "fallback",
    }))
  );
  const [roundSecLeft, setRoundSecLeft] = useState(59);

  const loadAll = useCallback(async () => {
    try {
      const [sRes, pRes] = await Promise.all([
        fetch("/api/salt/state?marketId=0", { cache: "no-store" }),
        fetch("/api/pyth/prices", { cache: "no-store" }),
      ]);
      if (sRes.ok) {
        const s = (await sRes.json()) as ExploreState;
        setState(s);
        setRoundSecLeft(s.roundSecondsLeft);
      }
      if (pRes.ok) {
        const p = (await pRes.json()) as { markets?: PriceMarket[] };
        if (p.markets?.length) setPrices(p.markets);
      }
    } catch {
      // Keep prior telemetry
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const id = setInterval(loadAll, 5_000);
    return () => clearInterval(id);
  }, [loadAll]);

  useEffect(() => {
    const id = setInterval(() => {
      setRoundSecLeft((s) => (s > 0 ? s - 1 : 59));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const cfg = state?.config;
  const allocated = cfg?.totalAllocatedSalt ?? cfg?.totalMintedSalt ?? 0;
  const cap = cfg?.maxSupplySalt ?? 3_000_000;
  const supplyPct = Math.min(100, (allocated / cap) * 100);
  const secStr = String(Math.max(0, Math.min(59, roundSecLeft))).padStart(2, "0");
  const leaderboard = state?.allMiners ?? state?.miners ?? [];

  const contracts = [
    { label: "Program ID (salt_1000x)", addr: state?.programId ?? SALT_1000X_PROGRAM_ID.toBase58() },
    { label: "GlobalConfig PDA", addr: "1KH8SaLrtAxjtmkY4tnfwCYT7BxwW121ZQZNJAPuRQq" },
    { label: "$SALT SPL Mint", addr: cfg?.saltMint ?? "7Sgy8GpK7WtgePv5DkfXMeZRe9ZjDmsqPTW1c6nduVpi" },
    { label: "LP Vault (USDC)", addr: cfg?.lpVault ?? "45G9iA7SQBdRRpeEmQy8pt5obsyF6S4AEr5dE3d9XMyM" },
    { label: "Fee Vault (USDC)", addr: cfg?.feeVault ?? "14XSQLqavP5zX4nHjhn4UVam9XiBDeTY2GcPRW1xPEzB" },
    { label: "Motherlode Vault ($SALT)", addr: cfg?.motherlodeVault ?? "EeNEYWKJ1V71Qg2Z85ZdfxCkyuD2JJk3r2k3oVP3tc19" },
  ];

  return (
    <main className="page">
      <SiteNav />

      <div className="page-body">
        <div className="hero">
          <div>
            <h1>Explore</h1>
            <p>
              Live Solana Mainnet telemetry, discrete 1-minute ORE blocks (500x–1000x),
              cross-market miner leaderboard, and verified vaults.
            </p>
          </div>
          <span className="pill num">
            Block #{(state?.currentRound ?? 0).toLocaleString("en-US")} · 00:{secStr} ·{" "}
            1.0 SALT prize
          </span>
        </div>

        <div className="kpis" role="region" aria-label="Protocol KPIs">
          <section className="kpi">
            <span className="kpi-label">Supply Mined / Cap</span>
            <p className="big num">{allocated.toFixed(2)} SALT</p>
            <div className="bar" aria-hidden>
              <span style={{ width: `${Math.max(supplyPct, allocated > 0 ? 1.5 : 0)}%` }} />
            </div>
            <p className="fine num">
              {(cfg?.totalMintedSalt ?? 0).toFixed(2)} minted · {(cap / 1_000_000).toFixed(1)}M hard cap
            </p>
          </section>

          <section className="kpi">
            <span className="kpi-label">Motherlode Pool</span>
            <p className="big num">{(cfg?.motherlodeSalt ?? 0).toFixed(2)} SALT</p>
            <p className="fine num">
              +{(cfg?.motherlodePerRoundSalt ?? 0.2).toFixed(1)}/min · 1 in {cfg?.jackpotOddsDenom ?? 250} ·{" "}
              {cfg?.motherlodeHits ?? 0} hits
            </p>
          </section>

          <section className="kpi">
            <span className="kpi-label">Burned Forever</span>
            <p className="big num up">{(cfg?.totalBurnedSalt ?? 0).toFixed(2)} SALT</p>
            <p className="fine">50% of protocol buybacks permanently removed from supply.</p>
          </section>

          <section className="kpi">
            <span className="kpi-label">LP Vault &amp; Volume</span>
            <p className="big num">${(cfg?.availableLpUsdc ?? 0).toFixed(2)}</p>
            <p className="fine num">
              ${(cfg?.lpLiquidityUsdc ?? 0).toFixed(2)} total LP · $
              {Math.round(cfg?.totalVolumeUsdc ?? 0).toLocaleString("en-US")} vol ·{" "}
              {cfg?.totalTrades ?? 0} trades / {cfg?.totalLiquidations ?? 0} busts
            </p>
          </section>
        </div>

        <section className="card" aria-label="Live Markets">
          <div className="row">
            <h2>Pyth Perpetual Markets</h2>
            <span className="fine">500x–1000x isolated · $1–$50 margin · 10x max payout</span>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th className="r">Pyth Mark</th>
                  <th className="r">Max Lev</th>
                  <th className="r">Long OI</th>
                  <th className="r">Short OI</th>
                  <th className="r">Open Pos</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {PYTH_MARKETS.map((m) => {
                  const px = prices.find((p) => p.id === m.id)?.price ?? m.fallbackPrice;
                  const onchain = state?.markets?.[m.id];
                  return (
                    <tr key={m.id}>
                      <td>
                        <b>{m.symbol}/USD</b>{" "}
                        <span className="muted">{m.displayName}</span>
                      </td>
                      <td className="r num">${fmtPx(px)}</td>
                      <td className="r num up">{onchain?.maxLeverage ?? m.maxLeverage}x</td>
                      <td className="r num">
                        ${Math.round(onchain?.totalLongOiUsd ?? 0).toLocaleString("en-US")}
                      </td>
                      <td className="r num">
                        ${Math.round(onchain?.totalShortOiUsd ?? 0).toLocaleString("en-US")}
                      </td>
                      <td className="r num">{onchain?.activePositions ?? 0}</td>
                      <td className="r">
                        <Link href="/" className="btn-link">
                          Trade
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card" aria-label="Miner Leaderboard">
          <div className="row">
            <h2>Miner Leaderboard</h2>
            <span className="fine num">{leaderboard.length} on-chain miners</span>
          </div>
          {!leaderboard.length ? (
            <p className="fine">No miners recorded yet on-chain.</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Miner</th>
                    <th>Position</th>
                    <th className="r">Round Pending</th>
                    <th className="r">Claimable</th>
                    <th className="r">Claimed</th>
                    <th className="r">Total Mined</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.map((m, idx) => {
                    const sym =
                      PYTH_MARKETS.find((x) => x.id === m.marketId)?.symbol ?? `#${m.marketId}`;
                    const totalMined =
                      m.totalClaimedSalt + m.unclaimedSalt + m.roundPendingSalt;
                    return (
                      <tr key={`${m.owner}-${m.marketId}`}>
                        <td className="num muted">{idx + 1}</td>
                        <td>
                          <span className="miner-cell">
                            <Avatar address={m.owner} size={28} />
                            <a
                              href={solscanAcc(m.owner)}
                              target="_blank"
                              rel="noreferrer"
                              className="num"
                            >
                              {shortAddr(m.owner)}
                            </a>
                          </span>
                        </td>
                        <td>
                          {m.isOpen ? (
                            <span className={`pill ${m.isLong ? "up" : "down"}`}>
                              {m.leverage}x {m.isLong ? "Long" : "Short"} {sym}
                            </span>
                          ) : (
                            <span className="pill muted">Idle · {sym}</span>
                          )}
                        </td>
                        <td className="r num">{m.roundPendingSalt.toFixed(4)}</td>
                        <td className="r num">
                          {(m.claimableNowSalt ?? m.unclaimedSalt).toFixed(4)}
                        </td>
                        <td className="r num up">{m.totalClaimedSalt.toFixed(4)}</td>
                        <td className="r num">
                          <b>{totalMined.toFixed(4)} SALT</b>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card" aria-label="Recent 1-Minute Blocks">
          <div className="row">
            <h2>Recent 1-Minute Blocks</h2>
            <span className="fine">1.0 SALT emitted only when fighters enter a round</span>
          </div>
          {!state?.recentRounds?.length ? (
            <p className="fine">No discrete 1-minute block rounds settled yet — open 500x–1000x to start Block #{(state?.currentRound ?? 0).toLocaleString("en-US")}.</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Block</th>
                    <th className="r">Fighters</th>
                    <th className="r">Long / Short</th>
                    <th className="r">Block Prize</th>
                    <th className="r">Motherlode</th>
                    <th className="r">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {state.recentRounds.map((r) => {
                    const tot = r.longWeight + r.shortWeight;
                    const lPct = tot > 0 ? Math.round((r.longWeight / tot) * 100) : 50;
                    return (
                      <tr key={r.roundId}>
                        <td className="num">
                          <b>#{r.roundId.toLocaleString("en-US")}</b>
                        </td>
                        <td className="r num">{r.minersCount}</td>
                        <td className="r num">
                          {lPct}% L / {100 - lPct}% S
                        </td>
                        <td className="r num">
                          {(r.settled ? r.saltReward : 1.0).toFixed(2)} SALT
                        </td>
                        <td className="r num up">
                          {r.motherlodePayout > 0
                            ? `${r.motherlodePayout.toFixed(2)} HIT`
                            : "+0.20"}
                        </td>
                        <td className="r">
                          <span className={`pill ${r.settled ? "up" : ""}`}>
                            {r.settled ? "Settled" : "Live"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card" aria-label="Verified Contracts">
          <div className="row">
            <h2>Mainnet Contracts</h2>
            <span className="fine">Solana Mainnet-Beta · Immutable Accounts</span>
          </div>
          <div className="kv">
            {contracts.map((c) => (
              <div className="kv-row" key={c.label}>
                <span className="muted">{c.label}</span>
                <a
                  href={solscanAcc(c.addr)}
                  target="_blank"
                  rel="noreferrer"
                  className="num"
                >
                  {c.addr}
                </a>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
