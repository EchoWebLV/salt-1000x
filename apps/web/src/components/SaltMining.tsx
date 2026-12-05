"use client";

import Avatar from "./Avatar";
import { PYTH_MARKETS } from "@/lib/salt-1000x-tx";

export interface Miner1000xRow {
  owner: string;
  marketId?: number;
  notionalUsdc: number;
  isLong: boolean;
  leverage: number;
  roundPendingSalt: number;
  roundSharePct?: number;
  pendingRoundId?: number;
}

const DEMO_MINERS = [
  { who: "7xKpQ2mVd8sLr4TbWn6cYhJ3Fae", tag: "1000x Short · Block #", saltMin: 0.65 },
  { who: "you", tag: "In this block", saltMin: 0 },
  { who: "9QeRf5HkTz2wMa7NpXc4vBuLw2", tag: "Busted 500x · keeps 100%", saltMin: 0.35 },
];

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export default function SaltMining({
  you,
  mode,
  onChainInitialized,
  currentRound,
  roundSecondsLeft,
  fightersCount,
  longWeight,
  shortWeight,
  miners,
  inThisRound,
  enteredRoundId,
  estSharePct,
  estBlockSalt,
  levBoost,
  oiBoost,
  claimableSalt,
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
  blockRewardSalt,
  canClaim,
  syncing,
  onClaim,
}: {
  you?: string;
  mode: "live" | "sim";
  onChainInitialized: boolean;
  currentRound: number;
  roundSecondsLeft: number;
  fightersCount: number;
  longWeight: number;
  shortWeight: number;
  miners: Miner1000xRow[];
  inThisRound: boolean;
  enteredRoundId: number;
  estSharePct: number;
  estBlockSalt: number;
  levBoost: number;
  oiBoost: number;
  claimableSalt: number;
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
  blockRewardSalt: number;
  canClaim: boolean;
  syncing: boolean;
  onClaim: () => void;
}) {
  const me = you ?? "Cm34u8TfWq2XnHd5LrVb7KsmMxr";
  const roundPct = Math.min(100, Math.max(0, ((60 - roundSecondsLeft) / 60) * 100));
  const secStr = String(Math.max(0, Math.min(59, roundSecondsLeft))).padStart(2, "0");
  const totalSideWeight = longWeight + shortWeight;
  const longPct = totalSideWeight > 0 ? Math.round((longWeight / totalSideWeight) * 100) : 50;

  return (
    <>
      <section className="round" aria-label="ORE 1-Minute Block Battle">
        <div className="row">
          <h2>Block #{currentRound.toLocaleString("en-US")}</h2>
          <span className="num">
            00:{secStr} · {blockRewardSalt.toFixed(1)} SALT prize
          </span>
        </div>

        <div className="bar" aria-hidden title="Discrete 1-minute ORE block timer">
          <span style={{ width: `${roundPct}%` }} />
        </div>

        {totalSideWeight > 0 && (
          <div className="row fine num">
            <span className="up">Long {longPct}%</span>
            <span>{fightersCount} {fightersCount === 1 ? "fighter" : "fighters"}</span>
            <span className="down">Short {100 - longPct}%</span>
          </div>
        )}

        <dl className="sum">
          <div>
            <dt>This minute&apos;s block</dt>
            <dd className="num">
              {inThisRound
                ? `In #${enteredRoundId.toLocaleString("en-US")} (${estSharePct.toFixed(1)}%)`
                : "Not entered yet"}
            </dd>
          </div>
          <div>
            <dt>Your slice this min</dt>
            <dd className="num up">
              {inThisRound ? `~${estBlockSalt.toFixed(4)} SALT` : "0.0000 SALT"}
            </dd>
          </div>
          <div>
            <dt>Ready to claim ({100 - Math.round(refiningFeeBps / 100)}% net)</dt>
            <dd className="num">{claimableSalt.toFixed(4)} SALT</dd>
          </div>
          <div>
            <dt>Claimed balance</dt>
            <dd className="num up">{claimedSalt.toFixed(4)} SALT</dd>
          </div>
          <div>
            <dt>Lev × OI boost</dt>
            <dd className="num">
              {levBoost.toFixed(2)}x × {oiBoost.toFixed(2)}x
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
            ? `Claim ${(claimableSalt * (1 - refiningFeeBps / 10_000)).toFixed(3)} SALT`
            : `Claim SALT (-${Math.round(refiningFeeBps / 100)}% to ML)`}
        </button>

        {mode === "live" && onChainInitialized ? (
          miners.length ? (
            <ul className="miners">
              {miners.map((m) => {
                const sym =
                  m.marketId !== undefined
                    ? PYTH_MARKETS.find((x) => x.id === m.marketId)?.symbol ?? ""
                    : "";
                const inRound = m.pendingRoundId === currentRound;
                return (
                  <li key={`${m.owner}-${m.marketId ?? 0}`}>
                    <Avatar address={m.owner} />
                    <div>
                      <b className="num">
                        {shortAddr(m.owner)}
                        {you && m.owner === you ? " (you)" : ""}
                      </b>
                      <span className="muted">
                        {inRound
                          ? `${m.leverage}x ${m.isLong ? "Long" : "Short"} ${sym} · ${
                              m.roundSharePct?.toFixed(1) ?? "0.0"
                            }%`
                          : "Prior block miner"}
                      </span>
                    </div>
                    <span className="num">
                      {inRound ? `${m.roundPendingSalt.toFixed(3)} SALT` : "Settled"}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="fine">
              No fighters in Block #{currentRound.toLocaleString("en-US")} yet. Open
              500x–1000x to claim this minute&apos;s {blockRewardSalt.toFixed(1)} SALT block.
            </p>
          )
        ) : mode === "live" ? (
          <p className="fine">
            Contract syncing — switch to Sim or refresh in a moment.
          </p>
        ) : (
          <ul className="miners">
            {DEMO_MINERS.map((m) => {
              const who = m.who === "you" ? me : m.who;
              const minRate = m.who === "you" ? estBlockSalt : m.saltMin;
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
                        ? inThisRound
                          ? `Block #${currentRound} · ${estSharePct.toFixed(1)}%`
                          : "Not entered"
                        : m.tag}
                    </span>
                  </div>
                  <span className="num">{minRate.toFixed(2)} SALT</span>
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
          Discrete 1-min ORE blocks: each position fights for 1.0 SALT in that minute
          only (+{motherlodePerRoundSalt.toFixed(1)} SALT to Motherlode; 1-in-
          {jackpotOddsDenom} blasts 100%).
        </p>
      </section>

      <section aria-label="Rules">
        <div className="row">
          <h2>Rules</h2>
          <span className="fine">500x–1000x · ORE v3</span>
        </div>
        <dl className="sum">
          <div>
            <dt>1-min block prize</dt>
            <dd className="num">
              {blockRewardSalt.toFixed(1)} SALT split pro-rata
            </dd>
          </div>
          <div>
            <dt>Anti-spam cap</dt>
            <dd className="num">1 entry / market / min</dd>
          </div>
          <div>
            <dt>Leverage &amp; boost</dt>
            <dd className="num">500x (1x) → 1000x (2x)</dd>
          </div>
          <div>
            <dt>Early close / Claim tax</dt>
            <dd className="num down">
              50% early · {Math.round(refiningFeeBps / 100)}% claim → ML
            </dd>
          </div>
          <div>
            <dt>Liquidated (0.09% bust)</dt>
            <dd className="num up">Keep 100% block share</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
