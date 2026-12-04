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
  { who: "7xKpQ2mVd8sLr4TbWn6cYhJ3Fae", tag: "1000x Short · $10k", saltMin: 0.65 },
  { who: "you", tag: "Active position", saltMin: 0 },
  { who: "9QeRf5HkTz2wMa7NpXc4vBuLw2", tag: "Busted 500x · kept 100%", saltMin: 0.35 },
];

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export default function SaltMining({
  you,
  mode,
  onChainInitialized,
  currentRound,
  roundSecondsLeft,
  miners,
  active,
  holdSec,
  minHoldSec,
  ratePerMin,
  levBoost,
  oiBoost,
  pendingSalt,
  unclaimedSalt,
  claimedSalt,
  motherlodeSalt,
  motherlodePerRoundSalt,
  refiningFeeBps,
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
  currentRound: number;
  roundSecondsLeft: number;
  miners: Miner1000xRow[];
  active: boolean;
  holdSec: number;
  minHoldSec: number;
  ratePerMin: number;
  levBoost: number;
  oiBoost: number;
  pendingSalt: number;
  unclaimedSalt: number;
  claimedSalt: number;
  motherlodeSalt: number;
  motherlodePerRoundSalt: number;
  refiningFeeBps: number;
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
  const roundPct = Math.min(100, Math.max(0, ((60 - roundSecondsLeft) / 60) * 100));
  const vested = active && holdSec >= minHoldSec;
  const secStr = String(Math.max(0, Math.min(59, roundSecondsLeft))).padStart(2, "0");

  return (
    <>
      <section className="round" aria-label="ORE-style Round Mining">
        <div className="row">
          <h2>Round #{currentRound.toLocaleString("en-US")}</h2>
          <span className="num">
            00:{secStr} · {emissionPerMinSalt.toFixed(1)} SALT/m
          </span>
        </div>

        <div className="bar" aria-hidden title="1-minute ORE round progress">
          <span style={{ width: `${roundPct}%` }} />
        </div>

        <dl className="sum">
          <div>
            <dt>Your round share</dt>
            <dd className="num">
              {active ? `${ratePerMin.toFixed(3)} SALT / min` : "Flat"}
            </dd>
          </div>
          <div>
            <dt>Round pending</dt>
            <dd className="num">{pendingSalt.toFixed(4)} SALT</dd>
          </div>
          <div>
            <dt>Claimable now ({100 - Math.round(refiningFeeBps / 100)}% net)</dt>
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
          {syncing
            ? "Claiming…"
            : canClaim
            ? `Claim ${(unclaimedSalt * (1 - refiningFeeBps / 10_000)).toFixed(3)} SALT`
            : `Claim SALT (-${Math.round(refiningFeeBps / 100)}% to ML)`}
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
                  <span className="num">{m.roundPendingSalt.toFixed(3)} SALT</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="fine">
              No active miners this round yet. Open 10x–1000x to split{" "}
              {emissionPerMinSalt.toFixed(1)} SALT/min.
            </p>
          )
        ) : mode === "live" ? (
          <p className="fine">
            Contract deploying — switch to Sim or refresh in a moment.
          </p>
        ) : (
          <ul className="miners">
            {DEMO_MINERS.map((m) => {
              const who = m.who === "you" ? me : m.who;
              const minRate = m.who === "you" ? ratePerMin : m.saltMin;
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
                  <span className="num">{minRate.toFixed(2)}/m</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Motherlode">
        <div className="row">
          <h2>Motherlode</h2>
          <span className="fine num">
            +{motherlodePerRoundSalt.toFixed(1)}/min · 1 in {jackpotOddsDenom}
          </span>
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
          ORE v3 rules: +{motherlodePerRoundSalt.toFixed(1)} SALT added every
          1-min round + {Math.round(refiningFeeBps / 100)}% claim refining tax.
          1-in-{jackpotOddsDenom} blasts 100% to active miners!
        </p>
      </section>

      <section aria-label="Rules">
        <div className="row">
          <h2>Rules</h2>
          <span className="fine">0% premine · ORE v3</span>
        </div>
        <dl className="sum">
          <div>
            <dt>Round emission</dt>
            <dd className="num">
              {emissionPerMinSalt.toFixed(1)} SALT + {motherlodePerRoundSalt.toFixed(1)} ML / min
            </dd>
          </div>
          <div>
            <dt>Leverage boost</dt>
            <dd className="num">10x (1x) → 1000x (5x)</dd>
          </div>
          <div>
            <dt>Claim refining tax</dt>
            <dd className="num">{Math.round(refiningFeeBps / 100)}% → Motherlode</dd>
          </div>
          <div>
            <dt>Early close (&lt;{minHoldSec}s)</dt>
            <dd className="num down">50% → Motherlode</dd>
          </div>
          <div>
            <dt>Liquidated</dt>
            <dd className="num up">Keep 100% SALT</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
