import Link from "next/link";
import SiteNav from "@/components/SiteNav";
import { CHARACTERS } from "@/lib/characters";

export const metadata = {
  title: "About · SALT 1000x",
  description:
    "Proof of Skin in the Game: 3,000,000 $SALT hard cap, discrete 1-minute ORE blocks, Motherlode jackpots, and 500x–1000x isolated perps.",
};

const LORE: Record<(typeof CHARACTERS)[number]["name"], string> = {
  "Old Salt":
    "Veteran of every leverage cycle. Holds through 0.09% whipsaws to collect the full 1-minute round.",
  Rekt:
    "Got liquidated in 4 seconds at 1000x — lost the $1 margin, still walked away with 100% of mined $SALT.",
  Digger:
    "Always farms the minority side OI boost and lets unrefined $SALT compound toward Motherlode hits.",
};

const SOLSCAN = "https://solscan.io/account";

export default function AboutPage() {
  return (
    <main className="page">
      <SiteNav />

      <div className="page-body prose">
        <div className="hero">
        <div>
          <h1>Proof of Skin in the Game</h1>
          <p>
            Fair-launch $SALT mined exclusively by fighting in discrete 1-minute
            500x–1000x blocks on Solana Mainnet. Zero premine. Zero insider allocation.
          </p>
        </div>
        <Link href="/" className="btn-link">
          Start Mining →
        </Link>
      </div>

      <section className="card">
        <h2>1. Fair Launch &amp; Hard Supply Cap</h2>
        <p className="prose-body">
          <strong>3,000,000 $SALT</strong> is the immutable maximum supply enforced
          by the Solana smart contract. Nobody can mint pre-allocated tokens:
          every unit of $SALT enters circulation strictly through active leveraged
          positions during discrete 1-minute rounds.
        </p>
      </section>

      <section className="card">
        <h2>2. Discrete 1-Minute ORE Blocks</h2>
        <p className="prose-body">
          Every <strong>150 slots (~1 minute)</strong> is an independent{" "}
          <strong>1.0 $SALT block</strong>. Opening a 500x–1000x position enters
          only that current minute&apos;s block — with zero passive carryover into
          future minutes — weighted by{" "}
          <code>notional × leverage boost × minority OI boost</code>:
        </p>
        <div className="kv">
          <div className="kv-row">
            <span className="muted">Leverage Boost</span>
            <span className="num">500x (1.0x) → 750x (1.5x) → 1000x (2.0x)</span>
          </div>
          <div className="kv-row">
            <span className="muted">Anti-Spam Cap</span>
            <span className="num">Strict max 1 entry per wallet per market per minute</span>
          </div>
          <div className="kv-row">
            <span className="muted">Minority OI Boost</span>
            <span className="num">Up to 1.5x for balancing against crowded side</span>
          </div>
        </div>
      </section>

      <section className="card">
        <h2>3. Motherlode &amp; 10% Refining</h2>
        <p className="prose-body">
          Whenever at least one fighter enters a 1-minute block,{" "}
          <strong>+0.2 $SALT</strong> accrues into the Motherlode and rolls{" "}
          <strong>1-in-250</strong> via Solana <code>SlotHashes</code> at round
          close — hitting blasts 100% of the Motherlode pool pro-rata to that
          block&apos;s fighters.
        </p>
        <p className="prose-body">
          Claiming settled $SALT incurs an ORE v3 <strong>10% refining tax</strong>{" "}
          recycled straight back into the Motherlode pool. Closing manually before{" "}
          the entered 1-minute round finishes forfeits 50% of that block&apos;s
          share to the Motherlode.
        </p>
      </section>

      <section className="card">
        <h2>4. Rekt Insurance &amp; 1000x Mechanics</h2>
        <p className="prose-body">
          Positions use isolated margin between <strong>$1 and $50 USDC</strong>{" "}
          with profits capped at <strong>10x net margin</strong>. Liquidation triggers
          at 90% margin loss (a <strong>0.09% price move at 1000x</strong>). If you
          get liquidated, <strong>you keep 100% of the $SALT</strong> mined by that
          trade — instantly vested with zero early-close penalty.
        </p>
      </section>

      <section className="card">
        <h2>5. Protocol Parameters &amp; Buybacks</h2>
        <div className="kv">
          <div className="kv-row">
            <span className="muted">Open / Profit Fee</span>
            <span className="num">2% margin open · 10% winning PnL</span>
          </div>
          <div className="kv-row">
            <span className="muted">Liquidation Split</span>
            <span className="num">20% fee vault · 5% keeper bounty · remainder to LP</span>
          </div>
          <div className="kv-row">
            <span className="muted">Buyback Loop</span>
            <span className="num">50% burned forever · 40% Motherlode · 10% Ops</span>
          </div>
          <div className="kv-row">
            <span className="muted">Program ID</span>
            <a
              href={`${SOLSCAN}/8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd`}
              target="_blank"
              rel="noreferrer"
              className="num"
            >
              8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd
            </a>
          </div>
          <div className="kv-row">
            <span className="muted">$SALT Mint</span>
            <a
              href={`${SOLSCAN}/7Sgy8GpK7WtgePv5DkfXMeZRe9ZjDmsqPTW1c6nduVpi`}
              target="_blank"
              rel="noreferrer"
              className="num"
            >
              7Sgy8GpK7WtgePv5DkfXMeZRe9ZjDmsqPTW1c6nduVpi
            </a>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="row">
          <h2>Salt Characters</h2>
          <span className="fine">Deterministic wallet PFPs</span>
        </div>
        <div className="chargrid">
          {CHARACTERS.map((c) => (
            <div className="charcard" key={c.name}>
              <div className="charhead">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className="avatar"
                  src={c.src}
                  width={48}
                  height={48}
                  alt={c.name}
                />
                <b>{c.name}</b>
              </div>
              <p className="fine">{LORE[c.name]}</p>
            </div>
          ))}
        </div>
      </section>
      </div>
    </main>
  );
}
