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
  SYSVAR_SLOT_HASHES_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = require("../apps/web/node_modules/@solana/web3.js");

const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
);
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);
const POSITION_SIZE = 222;
const PYTH_SPONSORED_FEEDS = {
  0: {
    symbol: "SOL",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    pda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
  },
  1: {
    symbol: "BTC",
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    pda: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
  },
  2: {
    symbol: "ETH",
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    pda: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
  },
};

function disc(name) {
  return crypto
    .createHash("sha256")
    .update(`global:${name}`)
    .digest()
    .subarray(0, 8);
}

function loadKeypair(filePath) {
  const resolved = filePath.startsWith("~")
    ? path.join(os.homedir(), filePath.slice(1))
    : path.resolve(process.cwd(), filePath);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(resolved, "utf8"))));
}

function deriveAta(owner, mint) {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return ata;
}

function decodePosition(buf) {
  if (buf.length < POSITION_SIZE) return null;
  return {
    owner: new PublicKey(buf.subarray(8, 40)),
    marketId: buf[40],
    isOpen: buf[41] === 1,
    isLong: buf[42] === 1,
    leverage: buf.readUInt16LE(43),
    marginUsdc: Number(buf.readBigUInt64LE(45)) / 1_000_000,
    liqPriceE8: Number(buf.readBigUInt64LE(85)),
  };
}

async function fetchHermesPricesE8() {
  const ids = Object.values(PYTH_SPONSORED_FEEDS)
    .map((m) => `ids[]=0x${m.feedId}`)
    .join("&");
  const res = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?${ids}`);
  if (!res.ok) throw new Error(`Hermes HTTP ${res.status}`);
  const data = await res.json();
  const out = {};
  for (const row of data.parsed || []) {
    const raw = BigInt(row.price.price);
    const expo = Number(row.price.expo);
    const diff = expo + 8;
    const e8 = diff >= 0 ? Number(raw * 10n ** BigInt(diff)) : Number(raw / 10n ** BigInt(-diff));
    out[row.id] = e8;
  }
  return out;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const rpcUrl = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const programId = new PublicKey(
    process.env.NEXT_PUBLIC_SALT_PROGRAM_ID ||
      "8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd"
  );
  const connection = new Connection(rpcUrl, "confirmed");
  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], programId);
  const cfgInfo = await connection.getAccountInfo(configPda);
  if (!cfgInfo) {
    console.log("GlobalConfig not initialized yet.");
    return;
  }

  const usdcMint = new PublicKey(cfgInfo.data.subarray(104, 136));
  const lpVault = new PublicKey(cfgInfo.data.subarray(136, 168));
  const feeVault = new PublicKey(cfgInfo.data.subarray(168, 200));

  const accounts = await connection.getProgramAccounts(programId, {
    filters: [{ dataSize: POSITION_SIZE }],
  });
  const prices = await fetchHermesPricesE8();
  const liquidatable = [];

  for (const acc of accounts) {
    const pos = decodePosition(acc.account.data);
    if (!pos || !pos.isOpen) continue;
    const feed = PYTH_SPONSORED_FEEDS[pos.marketId];
    if (!feed) continue;
    const markE8 = prices[feed.feedId];
    if (!markE8) continue;
    const bust = pos.isLong ? markE8 <= pos.liqPriceE8 : markE8 >= pos.liqPriceE8;
    if (bust) {
      liquidatable.push({ pubkey: acc.pubkey, pos, feed, markE8 });
    }
  }

  console.log(`Scanned ${accounts.length} Position PDAs | Liquidatable: ${liquidatable.length}`);
  if (dryRun || liquidatable.length === 0) return;

  const payer = loadKeypair(process.env.SOLANA_KEYPAIR || "~/.config/solana/id.json");
  const liqUsdcAta = deriveAta(payer.publicKey, usdcMint);

  for (const item of liquidatable) {
    const [marketPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("market"), Buffer.from([item.pos.marketId])],
      programId
    );
    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: configPda, isSigner: false, isWritable: true },
        { pubkey: usdcMint, isSigner: false, isWritable: false },
        { pubkey: marketPda, isSigner: false, isWritable: true },
        { pubkey: item.pubkey, isSigner: false, isWritable: true },
        { pubkey: liqUsdcAta, isSigner: false, isWritable: true },
        { pubkey: lpVault, isSigner: false, isWritable: true },
        { pubkey: feeVault, isSigner: false, isWritable: true },
        { pubkey: item.feed.pda, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([disc("liquidate"), Buffer.from([item.pos.marketId])]),
    });
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 25_000 }),
      ix
    );
    const sig = await sendAndConfirmTransaction(connection, tx, [payer], {
      commitment: "confirmed",
    });
    console.log(
      `Liquidated ${item.pos.owner.toBase58()} on ${item.feed.symbol}: ${sig}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
