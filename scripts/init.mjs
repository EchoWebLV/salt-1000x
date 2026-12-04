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
  SYSVAR_RENT_PUBKEY,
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
const METADATA_PROGRAM_ID = new PublicKey(
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
);
const MAINNET_USDC_MINT = new PublicKey(
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
);

const MARKETS = [
  {
    id: 0,
    symbol: "SOL",
    feedHex: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    maxLeverage: 1000,
  },
  {
    id: 1,
    symbol: "BTC",
    feedHex: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    maxLeverage: 1000,
  },
  {
    id: 2,
    symbol: "ETH",
    feedHex: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    maxLeverage: 500,
  },
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      out[key] = "true";
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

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
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function u64Le(v) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v), 0);
  return b;
}

function u16Le(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(Number(v), 0);
  return b;
}

function u32Le(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(Number(v), 0);
  return b;
}

function borshString(str) {
  const utf8 = Buffer.from(str, "utf8");
  return Buffer.concat([u32Le(utf8.length), utf8]);
}

function symbolBytes8(sym) {
  const b = Buffer.alloc(8);
  b.write(sym.slice(0, 8), "utf8");
  return b;
}

function deriveAta(owner, mint) {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return ata;
}

function withPriorityFees(ix, units = 300_000) {
  return new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 25_000 }),
    ix
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cluster = (args.cluster || process.env.SOLANA_CLUSTER || "mainnet").toLowerCase();
  const defaultRpc =
    cluster === "devnet"
      ? "https://api.devnet.solana.com"
      : "https://api.mainnet-beta.solana.com";
  const rpcUrl = args.rpc || process.env.SOLANA_RPC_URL || defaultRpc;

  const payer = loadKeypair(
    args.keypair || process.env.SOLANA_KEYPAIR || "~/.config/solana/id.json"
  );
  const programKeypair = loadKeypair(
    path.resolve(process.cwd(), "target/deploy/salt_1000x-keypair.json")
  );
  const programId = programKeypair.publicKey;
  const usdcMint = new PublicKey(args["usdc-mint"] || MAINNET_USDC_MINT);
  const opsTreasury = new PublicKey(
    args["ops-treasury"] || process.env.SALT_OPS_TREASURY || payer.publicKey
  );

  const connection = new Connection(rpcUrl, "confirmed");

  const progInfo = await connection.getAccountInfo(programId);
  if (!progInfo || !progInfo.executable) {
    throw new Error(
      `Program ${programId.toBase58()} is not deployed yet on ${rpcUrl}. Deploy first.`
    );
  }

  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], programId);
  const [lpVaultPda] = PublicKey.findProgramAddressSync([Buffer.from("lp_vault")], programId);
  const [feeVaultPda] = PublicKey.findProgramAddressSync([Buffer.from("fee_vault")], programId);

  let saltMintPubkey;
  let motherlodeVaultPubkey;

  const existingConfig = await connection.getAccountInfo(configPda);
  if (existingConfig) {
    saltMintPubkey = new PublicKey(existingConfig.data.subarray(200, 232));
    motherlodeVaultPubkey = new PublicKey(existingConfig.data.subarray(232, 264));
    console.log("GlobalConfig already initialized:", configPda.toBase58());
  } else {
    const saltMint = Keypair.generate();
    saltMintPubkey = saltMint.publicKey;
    motherlodeVaultPubkey = deriveAta(configPda, saltMintPubkey);

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: usdcMint, isSigner: false, isWritable: false },
        { pubkey: configPda, isSigner: false, isWritable: true },
        { pubkey: lpVaultPda, isSigner: false, isWritable: true },
        { pubkey: feeVaultPda, isSigner: false, isWritable: true },
        { pubkey: saltMint.publicKey, isSigner: true, isWritable: true },
        { pubkey: motherlodeVaultPubkey, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([disc("initialize"), opsTreasury.toBuffer()]),
    });

    const sig = await sendAndConfirmTransaction(
      connection,
      withPriorityFees(ix, 350_000),
      [payer, saltMint],
      { commitment: "confirmed" }
    );
    console.log("Initialized SALT 1000x GlobalConfig:", configPda.toBase58());
    console.log("SALT Mint:", saltMintPubkey.toBase58());
    console.log("LP Vault:", lpVaultPda.toBase58());
    console.log("Fee Vault:", feeVaultPda.toBase58());
    console.log("Motherlode Vault:", motherlodeVaultPubkey.toBase58());
    console.log("Tx:", sig);
  }

  if (args["metadata-uri"]) {
    const [metadataPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("metadata"), METADATA_PROGRAM_ID.toBuffer(), saltMintPubkey.toBuffer()],
      METADATA_PROGRAM_ID
    );
    const metaAccount = await connection.getAccountInfo(metadataPda);
    if (!metaAccount) {
      const metaIx = new TransactionInstruction({
        programId,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: configPda, isSigner: false, isWritable: false },
          { pubkey: saltMintPubkey, isSigner: false, isWritable: false },
          { pubkey: metadataPda, isSigner: false, isWritable: true },
          { pubkey: METADATA_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          disc("create_salt_metadata"),
          borshString("SALT 1000x"),
          borshString("SALT"),
          borshString(args["metadata-uri"]),
          Buffer.from([1]),
        ]),
      });
      const sig = await sendAndConfirmTransaction(
        connection,
        withPriorityFees(metaIx),
        [payer],
        { commitment: "confirmed" }
      );
      console.log("Created SALT Metadata PDA:", metadataPda.toBase58(), sig);
    }
  }

  for (const m of MARKETS) {
    const [marketPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("market"), Buffer.from([m.id])],
      programId
    );
    const exists = await connection.getAccountInfo(marketPda);
    if (exists) {
      console.log(`Market ${m.symbol} (${m.id}) already initialized`);
      continue;
    }

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: configPda, isSigner: false, isWritable: false },
        { pubkey: marketPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([
        disc("init_market"),
        Buffer.from([m.id]),
        symbolBytes8(m.symbol),
        Buffer.from(m.feedHex, "hex"),
        u16Le(m.maxLeverage),
      ]),
    });
    const sig = await sendAndConfirmTransaction(
      connection,
      withPriorityFees(ix, 150_000),
      [payer],
      { commitment: "confirmed" }
    );
    console.log(`Initialized market ${m.symbol} (max ${m.maxLeverage}x): ${sig}`);
  }

  const seedLp = Number(args["seed-lp"] || "0");
  if (seedLp > 0) {
    const adminUsdcAta = deriveAta(payer.publicKey, usdcMint);
    const amountRaw = BigInt(Math.round(seedLp * 1_000_000));
    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: configPda, isSigner: false, isWritable: true },
        { pubkey: usdcMint, isSigner: false, isWritable: false },
        { pubkey: lpVaultPda, isSigner: false, isWritable: true },
        { pubkey: adminUsdcAta, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([disc("deposit_lp"), u64Le(amountRaw)]),
    });
    const sig = await sendAndConfirmTransaction(
      connection,
      withPriorityFees(ix, 150_000),
      [payer],
      { commitment: "confirmed" }
    );
    console.log(`Seeded LP vault with $${seedLp} USDC: ${sig}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
