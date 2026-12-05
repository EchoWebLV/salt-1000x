import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

export const SALT_1000X_PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_SALT_PROGRAM_ID ??
    "8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd"
);

export const MAINNET_USDC_MINT = new PublicKey(
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
);

export const DEFAULT_SOLANA_RPC_URL =
  process.env.NEXT_PUBLIC_SOLANA_RPC_URL ??
  "https://api.mainnet-beta.solana.com";

export function getClientRpcUrl(): string {
  if (typeof window !== "undefined") {
    return `${window.location.origin}/api/solana/rpc`;
  }
  return DEFAULT_SOLANA_RPC_URL;
}

export const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
);
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);
export const SYSVAR_SLOT_HASHES_PUBKEY = new PublicKey(
  "SysvarS1otHashes111111111111111111111111111"
);

export const PYTH_MARKETS = [
  {
    id: 0,
    symbol: "SOL",
    displayName: "Solana",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    sponsoredPda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
    maxLeverage: 1000,
    fallbackPrice: 63.2,
  },
  {
    id: 1,
    symbol: "BTC",
    displayName: "Bitcoin",
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    sponsoredPda: new PublicKey("GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV"),
    maxLeverage: 1000,
    fallbackPrice: 49360,
  },
  {
    id: 2,
    symbol: "ETH",
    displayName: "Ethereum",
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    sponsoredPda: new PublicKey("6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9"),
    maxLeverage: 1000,
    fallbackPrice: 1550,
  },
] as const;

const enc = new TextEncoder();
const CONFIG_SEED = enc.encode("config");
const LP_VAULT_SEED = enc.encode("lp_vault");
const FEE_VAULT_SEED = enc.encode("fee_vault");
const MARKET_SEED = enc.encode("market");
const POSITION_SEED = enc.encode("position");
const ROUND_SEED = enc.encode("round");

// sha256("global:<ix>")[0..8]
const OPEN_POSITION_DISC = new Uint8Array([135, 128, 47, 77, 15, 152, 240, 49]);
const CLOSE_POSITION_DISC = new Uint8Array([123, 134, 81, 0, 49, 68, 98, 98]);
const CLAIM_SALT_DISC = new Uint8Array([191, 54, 68, 197, 172, 6, 128, 142]);
const DEPOSIT_LP_DISC = new Uint8Array([83, 107, 16, 26, 26, 20, 130, 56]);
const SETTLE_MINER_ROUND_DISC = new Uint8Array([158, 69, 57, 8, 88, 114, 229, 182]);

export interface SerializedIx {
  programId: string;
  keys: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  dataBase64: string;
}

export function deserializeIx(ix: SerializedIx): TransactionInstruction {
  const bin = atob(ix.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({
      pubkey: new PublicKey(k.pubkey),
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    data: bytes as unknown as Buffer,
  });
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function concatBytes(...chunks: Uint8Array[]): Buffer {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out as unknown as Buffer;
}

function u64Le(v: bigint | number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(v), true);
  return out;
}

function u16Le(v: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, v, true);
  return out;
}

export function deriveAta(owner: PublicKey, mint: PublicKey): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return ata;
}

export function derive1000xPdas(owner: PublicKey, marketId: number) {
  const marketIdBytes = new Uint8Array([marketId & 0xff]);
  const [configPda] = PublicKey.findProgramAddressSync(
    [CONFIG_SEED],
    SALT_1000X_PROGRAM_ID
  );
  const [lpVaultPda] = PublicKey.findProgramAddressSync(
    [LP_VAULT_SEED],
    SALT_1000X_PROGRAM_ID
  );
  const [feeVaultPda] = PublicKey.findProgramAddressSync(
    [FEE_VAULT_SEED],
    SALT_1000X_PROGRAM_ID
  );
  const [marketPda] = PublicKey.findProgramAddressSync(
    [MARKET_SEED, marketIdBytes],
    SALT_1000X_PROGRAM_ID
  );
  const [positionPda] = PublicKey.findProgramAddressSync(
    [POSITION_SEED, owner.toBuffer(), marketIdBytes],
    SALT_1000X_PROGRAM_ID
  );
  return { configPda, lpVaultPda, feeVaultPda, marketPda, positionPda };
}

export function deriveRoundPda(roundId: bigint | number): PublicKey {
  const [roundPda] = PublicKey.findProgramAddressSync(
    [ROUND_SEED, u64Le(roundId)],
    SALT_1000X_PROGRAM_ID
  );
  return roundPda;
}

export function withPriorityFee(
  tx: Transaction,
  units = 350_000,
  microLamports = 25_000
): Transaction {
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports })
  );
  return tx;
}

export function buildDepositLpIx(params: {
  depositor: PublicKey;
  usdcMint: PublicKey;
  amountUsdcRaw: bigint;
}): TransactionInstruction {
  const { configPda, lpVaultPda } = derive1000xPdas(params.depositor, 0);
  const depositorUsdcAta = deriveAta(params.depositor, params.usdcMint);
  return new TransactionInstruction({
    programId: SALT_1000X_PROGRAM_ID,
    keys: [
      { pubkey: params.depositor, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: params.usdcMint, isSigner: false, isWritable: false },
      { pubkey: lpVaultPda, isSigner: false, isWritable: true },
      { pubkey: depositorUsdcAta, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: concatBytes(DEPOSIT_LP_DISC, u64Le(params.amountUsdcRaw)),
  });
}

export function buildOpenPositionIx(params: {
  owner: PublicKey;
  usdcMint: PublicKey;
  marketId: number;
  roundId: bigint | number;
  isLong: boolean;
  marginUsdcRaw: bigint;
  leverage: number;
  pythPriceUpdate: PublicKey;
}): TransactionInstruction {
  const { configPda, lpVaultPda, feeVaultPda, marketPda, positionPda } =
    derive1000xPdas(params.owner, params.marketId);
  const roundPda = deriveRoundPda(params.roundId);
  const ownerUsdcAta = deriveAta(params.owner, params.usdcMint);

  return new TransactionInstruction({
    programId: SALT_1000X_PROGRAM_ID,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: params.usdcMint, isSigner: false, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: positionPda, isSigner: false, isWritable: true },
      { pubkey: roundPda, isSigner: false, isWritable: true },
      { pubkey: ownerUsdcAta, isSigner: false, isWritable: true },
      { pubkey: lpVaultPda, isSigner: false, isWritable: true },
      { pubkey: feeVaultPda, isSigner: false, isWritable: true },
      { pubkey: params.pythPriceUpdate, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      OPEN_POSITION_DISC,
      new Uint8Array([params.marketId & 0xff]),
      u64Le(params.roundId),
      new Uint8Array([params.isLong ? 1 : 0]),
      u64Le(params.marginUsdcRaw),
      u16Le(params.leverage)
    ),
  });
}

export function buildClosePositionIx(params: {
  owner: PublicKey;
  usdcMint: PublicKey;
  marketId: number;
  pythPriceUpdate: PublicKey;
}): TransactionInstruction {
  const { configPda, lpVaultPda, feeVaultPda, marketPda, positionPda } =
    derive1000xPdas(params.owner, params.marketId);
  const ownerUsdcAta = deriveAta(params.owner, params.usdcMint);

  return new TransactionInstruction({
    programId: SALT_1000X_PROGRAM_ID,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: params.usdcMint, isSigner: false, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: positionPda, isSigner: false, isWritable: true },
      { pubkey: ownerUsdcAta, isSigner: false, isWritable: true },
      { pubkey: lpVaultPda, isSigner: false, isWritable: true },
      { pubkey: feeVaultPda, isSigner: false, isWritable: true },
      { pubkey: params.pythPriceUpdate, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      CLOSE_POSITION_DISC,
      new Uint8Array([params.marketId & 0xff])
    ),
  });
}

export function buildClaimSaltIx(params: {
  owner: PublicKey;
  marketId: number;
  saltMint: PublicKey;
  motherlodeVault?: PublicKey;
}): TransactionInstruction {
  const { configPda, positionPda } = derive1000xPdas(
    params.owner,
    params.marketId
  );
  const motherlodeVault =
    params.motherlodeVault ?? deriveAta(configPda, params.saltMint);
  const ownerSaltAta = deriveAta(params.owner, params.saltMint);

  return new TransactionInstruction({
    programId: SALT_1000X_PROGRAM_ID,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: positionPda, isSigner: false, isWritable: true },
      { pubkey: params.saltMint, isSigner: false, isWritable: true },
      { pubkey: motherlodeVault, isSigner: false, isWritable: true },
      { pubkey: ownerSaltAta, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: concatBytes(CLAIM_SALT_DISC, new Uint8Array([params.marketId & 0xff])),
  });
}

export function buildSettleMinerRoundIx(params: {
  owner: PublicKey;
  marketId: number;
  roundId: bigint | number;
}): TransactionInstruction {
  const { configPda, positionPda } = derive1000xPdas(
    params.owner,
    params.marketId
  );
  const roundPda = deriveRoundPda(params.roundId);
  return new TransactionInstruction({
    programId: SALT_1000X_PROGRAM_ID,
    keys: [
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: roundPda, isSigner: false, isWritable: true },
      { pubkey: positionPda, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      SETTLE_MINER_ROUND_DISC,
      new Uint8Array([params.marketId & 0xff]),
      u64Le(params.roundId)
    ),
  });
}

export async function confirmSignatureHttp(
  connection: Connection,
  signature: string,
  lastValidBlockHeight?: number,
  timeoutMs = 45_000
): Promise<void> {
  const start = Date.now();
  let poll = 0;

  while (Date.now() - start <= timeoutMs) {
    try {
      const res = await connection.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      });
      const status = res.value[0];
      if (status?.err) {
        throw new Error(
          `Transaction failed on-chain: ${JSON.stringify(status.err)}`
        );
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return;
      }

      poll += 1;
      if (lastValidBlockHeight && poll % 5 === 0) {
        const bh = await connection.getBlockHeight("confirmed");
        if (bh > lastValidBlockHeight) {
          const finalCheck = await connection.getSignatureStatuses(
            [signature],
            { searchTransactionHistory: true }
          );
          const finalStatus = finalCheck.value[0];
          if (
            finalStatus?.confirmationStatus === "confirmed" ||
            finalStatus?.confirmationStatus === "finalized"
          ) {
            return;
          }
          throw new Error(
            `Transaction ${signature} expired before confirmation.`
          );
        }
      }
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.startsWith("Transaction failed on-chain") ||
          err.message.endsWith("expired before confirmation."))
      ) {
        throw err;
      }
    }
    await new Promise((r) => setTimeout(r, 750));
  }

  throw new Error(`Timed out confirming ${signature}. Check Solscan.`);
}
