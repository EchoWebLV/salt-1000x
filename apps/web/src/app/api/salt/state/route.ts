import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  DEFAULT_SOLANA_RPC_URL,
  MAINNET_USDC_MINT,
  PYTH_MARKETS,
  SALT_1000X_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  derive1000xPdas,
} from "@/lib/salt-1000x-tx";

export const dynamic = "force-dynamic";

const SALT_DECIMALS = 1_000_000;
const USDC_DECIMALS = 1_000_000;
const GLOBAL_CONFIG_SIZE = 622;
const MARKET_SIZE = 73;
const POSITION_SIZE = 222;
const CACHE_TTL_MS = 3_000;

function readU64(buf: Buffer, off: number): bigint {
  return buf.readBigUInt64LE(off);
}
function readI64(buf: Buffer, off: number): bigint {
  return buf.readBigInt64LE(off);
}
function readU128(buf: Buffer, off: number): bigint {
  const lo = buf.readBigUInt64LE(off);
  const hi = buf.readBigUInt64LE(off + 8);
  return (hi << 64n) | lo;
}

function decodeConfig(data: Buffer) {
  if (data.length < GLOBAL_CONFIG_SIZE) return null;
  const emissionPerSlot = Number(readU64(data, 272));
  const roundSlots = Number(readU64(data, 280));
  const motherlodePerRoundSalt = Number(readU64(data, 400)) / SALT_DECIMALS;
  const refiningFeeBps = Number(readU64(data, 408));
  const lpLiquidityUsdc = Number(readU64(data, 416)) / USDC_DECIMALS;
  const lockedPayoutUsdc = Number(readU64(data, 424)) / USDC_DECIMALS;
  const motherlodeUnminted = Number(readU64(data, 504)) / SALT_DECIMALS;
  const motherlodeVault = Number(readU64(data, 512)) / SALT_DECIMALS;

  return {
    admin: new PublicKey(data.subarray(8, 40)).toBase58(),
    opsTreasury: new PublicKey(data.subarray(72, 104)).toBase58(),
    usdcMint: new PublicKey(data.subarray(104, 136)).toBase58(),
    lpVault: new PublicKey(data.subarray(136, 168)).toBase58(),
    feeVault: new PublicKey(data.subarray(168, 200)).toBase58(),
    saltMint: new PublicKey(data.subarray(200, 232)).toBase58(),
    motherlodeVault: new PublicKey(data.subarray(232, 264)).toBase58(),
    maxSupplySalt: Number(readU64(data, 264)) / SALT_DECIMALS,
    emissionPerMinSalt: (emissionPerSlot * 150) / SALT_DECIMALS,
    roundSlots,
    jackpotOddsDenom: Number(readU64(data, 288)),
    minHoldSlots: Number(readU64(data, 296)),
    minMarginUsdc: Number(readU64(data, 352)) / USDC_DECIMALS,
    maxMarginUsdc: Number(readU64(data, 360)) / USDC_DECIMALS,
    motherlodePerRoundSalt,
    refiningFeeBps,
    lpLiquidityUsdc,
    lockedPayoutUsdc,
    availableLpUsdc: Math.max(0, lpLiquidityUsdc - lockedPayoutUsdc),
    lastRolledRound: Number(readU64(data, 440)),
    lastJackpotAmount: Number(readU64(data, 456)) / SALT_DECIMALS,
    motherlodeHits: Number(readU64(data, 464)),
    totalMintedSalt: Number(readU64(data, 480)) / SALT_DECIMALS,
    totalBurnedSalt: Number(readU64(data, 488)) / SALT_DECIMALS,
    motherlodeSalt: motherlodeUnminted + motherlodeVault,
    totalActiveWeight: Number(readU128(data, 520)) / USDC_DECIMALS,
    totalVolumeUsdc: Number(readU128(data, 584)) / USDC_DECIMALS,
    totalTrades: Number(readU64(data, 600)),
    totalLiquidations: Number(readU64(data, 608)),
    minLeverage: data.readUInt16LE(616),
    maxLeverage: data.readUInt16LE(618),
    paused: data[620] === 1,
  };
}

function decodeMarket(data: Buffer) {
  if (data.length < MARKET_SIZE) return null;
  return {
    marketId: data[8],
    maxLeverage: data.readUInt16LE(49),
    totalLongOiUsd: Number(readU64(data, 51)) / USDC_DECIMALS,
    totalShortOiUsd: Number(readU64(data, 59)) / USDC_DECIMALS,
    activePositions: data.readUInt32LE(67),
    enabled: data[71] === 1,
  };
}

function decodePosition(data: Buffer) {
  if (data.length < POSITION_SIZE) return null;
  return {
    owner: new PublicKey(data.subarray(8, 40)).toBase58(),
    marketId: data[40],
    isOpen: data[41] === 1,
    isLong: data[42] === 1,
    leverage: data.readUInt16LE(43),
    marginUsdc: Number(readU64(data, 45)) / USDC_DECIMALS,
    netMarginUsdc: Number(readU64(data, 53)) / USDC_DECIMALS,
    notionalUsdc: Number(readU64(data, 61)) / USDC_DECIMALS,
    entryPrice: Number(readU64(data, 77)) / 1e8,
    liqPrice: Number(readU64(data, 85)) / 1e8,
    openedSlot: Number(readU64(data, 109)),
    openedTs: Number(readI64(data, 117)),
    roundPendingSalt:
      (Number(readU64(data, 173)) + Number(readU64(data, 181))) / SALT_DECIMALS,
    unclaimedSalt:
      (Number(readU64(data, 189)) + Number(readU64(data, 197))) / SALT_DECIMALS,
    totalClaimedSalt: Number(readU64(data, 205)) / SALT_DECIMALS,
  };
}

type DecodedConfig = ReturnType<typeof decodeConfig>;
type DecodedMarket = ReturnType<typeof decodeMarket>;
type DecodedPos = NonNullable<ReturnType<typeof decodePosition>>;

const g = globalThis as unknown as {
  __salt1000xCache?: {
    deployed: boolean;
    slot: number;
    config: DecodedConfig;
    markets: DecodedMarket[];
    positions: DecodedPos[];
    expiresAt: number;
  };
};

export async function GET(req: NextRequest) {
  const ownerParam = req.nextUrl.searchParams.get("owner")?.trim();
  const marketId = Number(req.nextUrl.searchParams.get("marketId") ?? "0");
  let ownerPk: PublicKey | null = null;
  if (ownerParam) {
    try {
      ownerPk = new PublicKey(ownerParam);
    } catch {
      return NextResponse.json({ error: "Invalid owner public key" }, { status: 400 });
    }
  }

  const rpcUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
  const connection = new Connection(rpcUrl, "confirmed");
  const now = Date.now();

  try {
    let base = g.__salt1000xCache;
    if (!base || base.expiresAt <= now) {
      const { configPda } = derive1000xPdas(PublicKey.default, 0);
      const marketPdas = PYTH_MARKETS.map(
        (m) => derive1000xPdas(PublicKey.default, m.id).marketPda
      );
      const [slot, progInfo, cfgInfo, mktInfos, posAccounts] = await Promise.all([
        connection.getSlot("confirmed"),
        connection.getAccountInfo(SALT_1000X_PROGRAM_ID),
        connection.getAccountInfo(configPda),
        connection.getMultipleAccountsInfo(marketPdas),
        connection.getProgramAccounts(SALT_1000X_PROGRAM_ID, {
          filters: [{ dataSize: POSITION_SIZE }],
        }),
      ]);

      const config = cfgInfo ? decodeConfig(cfgInfo.data) : null;
      const markets = mktInfos.map((i) => (i ? decodeMarket(i.data) : null));
      const positions = posAccounts
        .map((a) => decodePosition(a.account.data))
        .filter((p): p is DecodedPos =>
          Boolean(p && (p.isOpen || p.unclaimedSalt > 0 || p.totalClaimedSalt > 0))
        );

      base = {
        deployed: Boolean(progInfo?.executable),
        slot,
        config,
        markets,
        positions,
        expiresAt: now + CACHE_TTL_MS,
      };
      g.__salt1000xCache = base;
    }

    let walletUsdc = 0;
    let walletSol = 0;
    let userPositions: DecodedPos[] = [];

    if (ownerPk) {
      const [usdcAta] = PublicKey.findProgramAddressSync(
        [ownerPk.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), MAINNET_USDC_MINT.toBuffer()],
        ASSOCIATED_TOKEN_PROGRAM_ID
      );
      const posPdas = PYTH_MARKETS.map(
        (m) => derive1000xPdas(ownerPk!, m.id).positionPda
      );
      const [solRes, usdcRes, posInfos] = await Promise.allSettled([
        connection.getBalance(ownerPk),
        connection.getTokenAccountBalance(usdcAta),
        connection.getMultipleAccountsInfo(posPdas),
      ]);
      walletSol = solRes.status === "fulfilled" ? solRes.value / 1e9 : 0;
      walletUsdc =
        usdcRes.status === "fulfilled" ? Number(usdcRes.value.value.uiAmount ?? 0) : 0;
      if (posInfos.status === "fulfilled") {
        userPositions = posInfos.value
          .map((i) => (i ? decodePosition(i.data) : null))
          .filter((p): p is DecodedPos => Boolean(p));
      }
    }

    const roundSlots = base.config?.roundSlots || 150;
    const currentRound = Math.floor(base.slot / roundSlots);
    const roundSecondsLeft = Math.max(
      0,
      Math.round((roundSlots - (base.slot % roundSlots)) * 0.4)
    );

    return NextResponse.json({
      deployed: base.deployed,
      initialized: Boolean(base.config),
      currentSlot: base.slot,
      currentRound,
      roundSecondsLeft,
      programId: SALT_1000X_PROGRAM_ID.toBase58(),
      config: base.config,
      markets: base.markets,
      market: base.markets[marketId] ?? null,
      walletUsdc,
      walletSol,
      userPositions,
      miners: base.positions
        .filter((p) => p.marketId === marketId)
        .sort((a, b) => b.notionalUsdc - a.notionalUsdc)
        .slice(0, 12),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load state" },
      { status: 500 }
    );
  }
}
