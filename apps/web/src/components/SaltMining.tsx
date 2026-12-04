"use client";

import Avatar from "./Avatar";

export interface Miner1000xRow {
  owner: string;
  notionalUsdc: number;
  isLong: boolean;
  leverage: number;
  roundPendingSalt: number;
}

const DEMO_MINERS = [
  { who: "7xKpQ2mVd8sLr4TbWn6cYhJ3Fae", tag: "1000x Short · $10k", saltHr: 28.4 },
  { who: "you", tag: "Active position", saltHr: 0 },
  { who: "9QeRf5HkTz2wMa7NpXc4vBuLw2", tag: "Busted 500x · kept 100%", saltHr: 12.1 },
];

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export default function SaltMining({
  you,
  mode,
  onChainInitialized,
  miners,
  active,
  holdSec,
  minHoldSec,
  ratePerHr,
  levBoost,
  oiBoost,
  pendingSalt,
  unclaimedSalt,
  claimedSalt,
  motherlodeSalt,
  jackpotOddsDenom,
  motherlodeHits,
  lastJackpotAmount,
  totalMintedSalt,
  maxSupplySalt,
  totalBurnedSalt,
  emissionPerMinSalt,
  canClaim,
  syncing,
  onClaim,
}: {
  you?: string;
  mode: "live" | "sim";
  onChainInitialized: boolean;
  miners: Miner1000xRow[];
  active: boolean;
  holdSec: number;
  minHoldSec: number;
  ratePerHr: number;
  levBoost: number;
  oiBoost: number;
  pendingSalt: number;
  unclaimedSalt: number;
  claimedSalt: number;
  motherlodeSalt: number;
  jackpotOddsDenom: number;
  motherlodeHits: number;
  lastJackpotAmount: number;
  totalMintedSalt: number;
  maxSupplySalt: number;
  totalBurnedSalt: number;
  emissionPerMinSalt: number;
  canClaim: boolean;
  syncing: boolean;
  onClaim: () => void;
}) {
  const me = you ?? "Cm34u8TfWq2XnHd5LrVb7KsmMxr";
  const vestPct = active ? Math.min(100, (holdSec / minHoldSec) * 100) : 0;
  const vested = active && holdSec >= minHoldSec;

  return (
    <>
      <section className="round" aria-label="SALT mining">
        <div className="row">
          <h2>{active ? "Mining active" : "Flat · ready"}</h2>
          <span className="num">
            {active ? `${ratePerHr.toFixed(2)}/hr` : "0.00/hr"}
          </span>
        </div>

        <div className="bar" aria-hidden>
          <span style={{ width: `${vestPct}%` }} />
        </div>

        <dl className="sum">
          <div>
            <dt>Round pending</dt>
            <dd className="num">{pendingSalt.toFixed(4)} SALT</dd>
          </div>
          <div>
            <dt>Unclaimed vested</dt>
            <dd className="num">{unclaimedSalt.toFixed(4)} SALT</dd>
          </div>
          <div>
            <dt>Claimed balance</dt>
            <dd className="num up">{claimedSalt.toFixed(4)} SALT</dd>
          </div>
          <div>
            <dt>Lev × OI / Vest</dt>
            <dd className="num">
              {levBoost.toFixed(2)}x × {oiBoost.toFixed(2)}x ·{" "}
              {active ? (vested ? "Vested" : `${holdSec}/${minHoldSec}s`) : "—"}
            </dd>
          </div>
        </dl>

        <button
          type="button"
          className="ghost"
          disabled={!canClaim || syncing}
          onClick={onClaim}
        >
          {syncing ? "Claiming…" : "Claim SALT"}
        </button>

        {mode === "live" && onChainInitialized ? (
          miners.length ? (
            <ul className="miners">
              {miners.map((m) => (
                <li key={m.owner}>
                  <Avatar address={m.owner} />
                  <div>
                    <b className="num">
                      {shortAddr(m.owner)}
                      {you && m.owner === you ? " (you)" : ""}
                    </b>
                    <span className="muted">
                      {m.leverage}x {m.isLong ? "Long" : "Short"} · $
                      {m.notionalUsdc.toLocaleString("en-US", {
                        maximumFractionDigits: 0,
                      })}
                    </span>
                  </div>
                  <span className="num">{m.roundPendingSalt.toFixed(2)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="fine">
              No active miners on-chain yet. Open 10x–1000x to be miner #1.
            </p>
          )
        ) : mode === "live" ? (
          <p className="fine">
            Contract built &amp; ready for Mainnet init. Switch to Sim to test
            1000x liquidations &amp; Motherlode right now.
          </p>
        ) : (
          <ul className="miners">
            {DEMO_MINERS.map((m) => {
              const who = m.who === "you" ? me : m.who;
              const hr = m.who === "you" ? ratePerHr : m.saltHr;
              return (
                <li key={m.who}>
                  <Avatar address={who} />
                  <div>
                    <b className="num">
                      {shortAddr(who)}
                      {m.who === "you" ? " (you)" : ""}
                    </b>
                    <span className="muted">
                      {m.who === "you"
                        ? active
                          ? `${holdSec}s open · ${levBoost.toFixed(1)}x lev boost`
                          : "Flat"
                        : m.tag}
                    </span>
                  </div>
                  <span className="num">{hr.toFixed(1)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Motherlode">
        <div className="row">
          <h2>Motherlode</h2>
          <span className="fine num">1 in {jackpotOddsDenom} / min</span>
        </div>
        <p className="num big">
          {motherlodeSalt.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}{" "}
          SALT
        </p>
        <dl className="sum" style={{ marginTop: 8 }}>
          <div>
            <dt>Hits / Last hit</dt>
            <dd className="num">
              {motherlodeHits} · {lastJackpotAmount.toFixed(1)} SALT
            </dd>
          </div>
          <div>
            <dt>Mined / Cap</dt>
            <dd className="num">
              {Math.round(totalMintedSalt).toLocaleString("en-US")} /{" "}
              {(maxSupplySalt / 1_000_000).toFixed(1)}M
            </dd>
          </div>
          <div>
            <dt>Burned forever</dt>
            <dd className="num up">{totalBurnedSalt.toFixed(2)} SALT</dd>
          </div>
        </dl>
        <p className="fine">
          1-in-{jackpotOddsDenom} chance every minute to blast 100% of the
          Motherlode to active miners. Get liquidated and keep 100%.
        </p>
      </section>

      <section aria-label="Rules">
        <div className="row">
          <h2>Rules</h2>
          <span className="fine">0% premine · Pyth L1</span>
        </div>
        <dl className="sum">
          <div>
            <dt>Leverage boost</dt>
            <dd className="num">10x (1x) → 1000x (5x)</dd>
          </div>
          <div>
            <dt>Global emission</dt>
            <dd className="num">{emissionPerMinSalt.toFixed(1)} SALT/min</dd>
          </div>
          <div>
            <dt>Early close (&lt;{minHoldSec}s)</dt>
            <dd className="num down">50% to Motherlode</dd>
          </div>
          <div>
            <dt>Liquidated</dt>
            <dd className="num up">Keep 100% SALT</dd>
          </div>
          <div>
            <dt>Fee buyback split</dt>
            <dd className="num up">50% burn · 40% ML · 10% ops</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
