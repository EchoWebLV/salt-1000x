import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = require("../apps/web/node_modules/@solana/web3.js");

const PROGRAM_ID = new PublicKey("8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd");
const CONFIG_PDA = new PublicKey("1KH8SaLrtAxjtmkY4tnfwCYT7BxwW121ZQZNJAPuRQq");
const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const SLOT_HASHES_SYSVAR = new PublicKey("SysvarS1otHashes111111111111111111111111111");
const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);

const PYTH_FEEDS = new Map([
  [0, new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE")],
  [1, new PublicKey("GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV")],
  [2, new PublicKey("6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9")],
]);

const POSITION_SIZE = 222;
const POLL_MS = 4_000;

function disc(name) {
  return crypto
    .createHash("sha256")
    .update(`global:${name}`)
    .digest()
    .subarray(0, 8);
}

const ROLL_DISC = disc("roll_motherlode");
const LIQUIDATE_DISC = disc("liquidate");

function loadKeypair() {
  const kpPath = process.env.SOLANA_KEYPAIR || path.join(os.homedir(), ".config/solana/id.json");
  const raw = JSON.parse(fs.readFileSync(kpPath, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function readPythNormalizedE8(info) {
  if (!info || info.data.length < 101) return null;
  const d = info.data;
  const ver = d[40];
  if (ver !== 0 && ver !== 1) return null;
  const msgOff = ver === 1 ? 41 : 42;
  const rawPrice = d.readBigInt64LE(msgOff + 32);
  const expo = d.readInt32LE(msgOff + 48);
  const publishTime = Number(d.readBigInt64LE(msgOff + 52));
  if (rawPrice <= 0n) return null;
  const diff = expo - -8;
  let priceE8 = rawPrice;
  if (diff > 0) {
    priceE8 = rawPrice * 10n ** BigInt(diff);
  } else if (diff < 0) {
    priceE8 = rawPrice / 10n ** BigInt(-diff);
  }
  return { priceE8, publishTime };
}

function deriveAta(owner, mint) {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}

const rpcUrl = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const connection = new Connection(rpcUrl, "confirmed");
const keeper = loadKeypair();
const liquidatorUsdcAta = deriveAta(keeper.publicKey, USDC_MINT);

let ticking = false;
let lastRollTxMs = 0;
const liqCooldown = new Map();

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const pythKeys = [PYTH_FEEDS.get(0), PYTH_FEEDS.get(1), PYTH_FEEDS.get(2)];
    const [currentSlot, accInfos, posAccounts] = await Promise.all([
      connection.getSlot("confirmed"),
      connection.getMultipleAccountsInfo([CONFIG_PDA, ...pythKeys]),
      connection.getProgramAccounts(PROGRAM_ID, {
        filters: [{ dataSize: POSITION_SIZE }],
      }),
    ]);

    const cfgInfo = accInfos[0];
    if (!cfgInfo || cfgInfo.data.length < 622) return;
    const c = cfgInfo.data;
    const paused = c[620] === 1;
    if (paused) return;

    const roundSlots = Number(c.readBigUInt64LE(280)) || 150;
    const maxPriceAgeSecs = Number(c.readBigUInt64LE(376)) || 180;
    const lastRolledRound = Number(c.readBigUInt64LE(440));
    const lpVault = new PublicKey(c.subarray(136, 168));
    const feeVault = new PublicKey(c.subarray(168, 200));

    const currentRound = Math.floor(currentSlot / roundSlots);

    // 1. ORE 1-minute round crank
    if (currentRound > lastRolledRound && Date.now() - lastRollTxMs > 20_000) {
      lastRollTxMs = Date.now();
      try {
        const ix = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
            { pubkey: SLOT_HASHES_SYSVAR, isSigner: false, isWritable: false },
          ],
          data: ROLL_DISC,
        });
        const tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
          ix
        );
        const sig = await sendAndConfirmTransaction(connection, tx, [keeper], {
          commitment: "confirmed",
          skipPreflight: false,
        });
        console.log(`[keeper] Rolled ORE round #${currentRound} -> tx ${sig}`);
      } catch (err) {
        console.error(
          `[keeper] roll_motherlode error:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    // 2. Permissionless Auto-Liquidator
    const nowSec = Math.floor(Date.now() / 1000);
    const pythByMarket = new Map([
      [0, { pubkey: pythKeys[0], parsed: readPythNormalizedE8(accInfos[1]) }],
      [1, { pubkey: pythKeys[1], parsed: readPythNormalizedE8(accInfos[2]) }],
      [2, { pubkey: pythKeys[2], parsed: readPythNormalizedE8(accInfos[3]) }],
    ]);

    for (const acc of posAccounts) {
      const d = acc.account.data;
      if (d.length < POSITION_SIZE) continue;
      if (d[41] !== 1) continue; // not open

      const owner = new PublicKey(d.subarray(8, 40));
      const marketId = d[40];
      const isLong = d[42] === 1;
      const liqPriceE8 = d.readBigUInt64LE(85);

      const pythEntry = pythByMarket.get(marketId);
      if (!pythEntry?.parsed) continue;

      const { priceE8: markE8, publishTime } = pythEntry.parsed;
      if (nowSec - publishTime > Math.max(5, maxPriceAgeSecs - 5)) continue;

      const busted = isLong ? markE8 <= liqPriceE8 : markE8 >= liqPriceE8;
      if (!busted) continue;

      const ownerStr = owner.toBase58();
      const posKey = `${ownerStr}:${marketId}`;
      if (Date.now() - (liqCooldown.get(posKey) ?? 0) <= 15_000) continue;
      liqCooldown.set(posKey, Date.now());

      const [marketPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("market"), Buffer.from([marketId])],
        PROGRAM_ID
      );
      const [positionPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("position"), owner.toBuffer(), Buffer.from([marketId])],
        PROGRAM_ID
      );

      try {
        const ix = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
            { pubkey: USDC_MINT, isSigner: false, isWritable: false },
            { pubkey: marketPda, isSigner: false, isWritable: true },
            { pubkey: positionPda, isSigner: false, isWritable: true },
            { pubkey: liquidatorUsdcAta, isSigner: false, isWritable: true },
            { pubkey: lpVault, isSigner: false, isWritable: true },
            { pubkey: feeVault, isSigner: false, isWritable: true },
            { pubkey: pythEntry.pubkey, isSigner: false, isWritable: false },
            { pubkey: SLOT_HASHES_SYSVAR, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            {
              pubkey: ASSOCIATED_TOKEN_PROGRAM_ID,
              isSigner: false,
              isWritable: false,
            },
          ],
          data: Buffer.concat([LIQUIDATE_DISC, Buffer.from([marketId])]),
        });
        const tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
          ix
        );
        const sig = await sendAndConfirmTransaction(connection, tx, [keeper], {
          commitment: "confirmed",
          skipPreflight: false,
        });
        const cmp = isLong ? "<=" : ">=";
        console.log(
          `[keeper] Liquidated ${ownerStr.slice(0, 4)}..${ownerStr.slice(
            -4
          )} mkt=${marketId} mark=$${(Number(markE8) / 1e8).toFixed(4)} ${cmp} liq=$${(
            Number(liqPriceE8) / 1e8
          ).toFixed(4)} -> tx ${sig}`
        );
      } catch (err) {
        console.error(
          `[keeper] liquidate error (${posKey}):`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  } catch (err) {
    console.error(
      `[keeper] tick error:`,
      err instanceof Error ? err.message : String(err)
    );
  } finally {
    ticking = false;
  }
}

console.log(
  `[keeper] SALT 1000x keeper started (${keeper.publicKey.toBase58()}) polling every ${POLL_MS}ms`
);
void tick();
setInterval(() => void tick(), POLL_MS);
