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
const ACC_PRECISION = 1_000_000_000_000n;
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
  const maxSupplyRaw = readU64(data, 264);
  const emissionPerSlotRaw = readU64(data, 272);
  const roundSlotsRaw = readU64(data, 280);
  const minHoldSlotsRaw = readU64(data, 296);
  const motherlodePerRoundRaw = readU64(data, 400);
  const refiningFeeBps = Number(readU64(data, 408));
  const lpLiquidityUsdc = Number(readU64(data, 416)) / USDC_DECIMALS;
  const lockedPayoutUsdc = Number(readU64(data, 424)) / USDC_DECIMALS;
  const lastEmissionSlot = Number(readU64(data, 432));
  const lastRolledRoundRaw = readU64(data, 440);
  const totalAllocatedRaw = readU64(data, 472);
  const motherlodeUnmintedRaw = readU64(data, 504);
  const motherlodeVaultRaw = readU64(data, 512);
  const totalActiveWeightRaw = readU128(data, 520);
  const accEmissionPerWeight = readU128(data, 536);
  const accMlUnmintedPerWeight = readU128(data, 552);
  const accMlVaultPerWeight = readU128(data, 568);

  const emissionPerSlot = Number(emissionPerSlotRaw);
  const roundSlots = Number(roundSlotsRaw);

  return {
    admin: new PublicKey(data.subarray(8, 40)).toBase58(),
    opsTreasury: new PublicKey(data.subarray(72, 104)).toBase58(),
    usdcMint: new PublicKey(data.subarray(104, 136)).toBase58(),
    lpVault: new PublicKey(data.subarray(136, 168)).toBase58(),
    feeVault: new PublicKey(data.subarray(168, 200)).toBase58(),
    saltMint: new PublicKey(data.subarray(200, 232)).toBase58(),
    motherlodeVault: new PublicKey(data.subarray(232, 264)).toBase58(),
    maxSupplySalt: Number(maxSupplyRaw) / SALT_DECIMALS,
    emissionPerMinSalt: (emissionPerSlot * 150) / SALT_DECIMALS,
    roundSlots,
    jackpotOddsDenom: Number(readU64(data, 288)),
    minHoldSlots: Number(minHoldSlotsRaw),
    minMarginUsdc: Number(readU64(data, 352)) / USDC_DECIMALS,
    maxMarginUsdc: Number(readU64(data, 360)) / USDC_DECIMALS,
    motherlodePerRoundSalt: Number(motherlodePerRoundRaw) / SALT_DECIMALS,
    refiningFeeBps,
    lpLiquidityUsdc,
    lockedPayoutUsdc,
    availableLpUsdc: Math.max(0, lpLiquidityUsdc - lockedPayoutUsdc),
    lastRolledRound: Number(lastRolledRoundRaw),
    lastJackpotAmount: Number(readU64(data, 456)) / SALT_DECIMALS,
    motherlodeHits: Number(readU64(data, 464)),
    totalAllocatedSalt: Number(totalAllocatedRaw) / SALT_DECIMALS,
    totalMintedSalt: Number(readU64(data, 480)) / SALT_DECIMALS,
    totalBurnedSalt: Number(readU64(data, 488)) / SALT_DECIMALS,
    motherlodeSalt:
      Number(motherlodeUnmintedRaw + motherlodeVaultRaw) / SALT_DECIMALS,
    totalActiveWeight: Number(totalActiveWeightRaw) / USDC_DECIMALS,
    totalVolumeUsdc: Number(readU128(data, 584)) / USDC_DECIMALS,
    totalTrades: Number(readU64(data, 600)),
    totalLiquidations: Number(readU64(data, 608)),
    minLeverage: data.readUInt16LE(616),
    maxLeverage: data.readUInt16LE(618),
    paused: data[620] === 1,
    // Internal BigInt fields for live MasterChef slot projection (stripped before JSON response)
    _raw: {
      maxSupplyRaw,
      emissionPerSlotRaw,
      roundSlotsRaw,
      minHoldSlotsRaw,
      motherlodePerRoundRaw,
      lastEmissionSlot,
      lastRolledRoundRaw,
      totalAllocatedRaw,
      motherlodeUnmintedRaw,
      motherlodeVaultRaw,
      totalActiveWeightRaw,
      accEmissionPerWeight,
      accMlUnmintedPerWeight,
      accMlVaultPerWeight,
    },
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
    // Internal BigInt fields for live MasterChef slot projection (stripped before JSON response)
    _raw: {
      miningWeightRaw: readU128(data, 93),
      emissionDebt: readU128(data, 125),
      mlUnmintedDebt: readU128(data, 141),
      mlVaultDebt: readU128(data, 157),
    },
  };
}

type DecodedConfig = ReturnType<typeof decodeConfig>;
type DecodedMarket = ReturnType<typeof decodeMarket>;
type DecodedPos = NonNullable<ReturnType<typeof decodePosition>>;

function projectState(
  cfg: DecodedConfig,
  positions: DecodedPos[],
  currentSlot: number
) {
  if (!cfg) {
    return {
      publicConfig: null,
      projectedPositions: positions.map(({ _raw: _drop, ...rest }) => ({
        ...rest,
        claimableNowSalt: rest.unclaimedSalt,
      })),
    };
  }

  const { _raw: raw, ...baseConfig } = cfg;
  const deltaSlots =
    currentSlot > raw.lastEmissionSlot
      ? BigInt(currentSlot - raw.lastEmissionSlot)
      : 0n;
  const remainingCap =
    raw.maxSupplyRaw > raw.totalAllocatedRaw
      ? raw.maxSupplyRaw - raw.totalAllocatedRaw
      : 0n;
  const rawEmitted = deltaSlots * raw.emissionPerSlotRaw;
  const emittedRaw =
    raw.totalActiveWeightRaw > 0n
      ? rawEmitted < remainingCap
        ? rawEmitted
        : remainingCap
      : 0n;
  const projAccEmission =
    raw.totalActiveWeightRaw > 0n
      ? raw.accEmissionPerWeight +
        (emittedRaw * ACC_PRECISION) / raw.totalActiveWeightRaw
      : raw.accEmissionPerWeight;

  const currentRoundBig =
    raw.roundSlotsRaw > 0n ? BigInt(currentSlot) / raw.roundSlotsRaw : 0n;
  const completedRounds =
    currentRoundBig > raw.lastRolledRoundRaw
      ? currentRoundBig - raw.lastRolledRoundRaw
      : 0n;
  const capAfterEm = remainingCap > emittedRaw ? remainingCap - emittedRaw : 0n;
  const rawMl = completedRounds * raw.motherlodePerRoundRaw;
  const mlAddRaw = rawMl < capAfterEm ? rawMl : capAfterEm;

  const publicConfig = {
    ...baseConfig,
    motherlodeSalt:
      Number(raw.motherlodeUnmintedRaw + raw.motherlodeVaultRaw + mlAddRaw) /
      SALT_DECIMALS,
    totalAllocatedSalt:
      Number(raw.totalAllocatedRaw + emittedRaw + mlAddRaw) / SALT_DECIMALS,
  };

  const projectedPositions = positions.map((p) => {
    const { _raw: pRaw, ...rest } = p;
    if (p.isOpen && pRaw.miningWeightRaw > 0n) {
      const liveEm =
        projAccEmission > pRaw.emissionDebt
          ? (pRaw.miningWeightRaw * (projAccEmission - pRaw.emissionDebt)) /
            ACC_PRECISION
          : 0n;
      const liveMlU =
        raw.accMlUnmintedPerWeight > pRaw.mlUnmintedDebt
          ? (pRaw.miningWeightRaw *
              (raw.accMlUnmintedPerWeight - pRaw.mlUnmintedDebt)) /
            ACC_PRECISION
          : 0n;
      const liveMlV =
        raw.accMlVaultPerWeight > pRaw.mlVaultDebt
          ? (pRaw.miningWeightRaw *
              (raw.accMlVaultPerWeight - pRaw.mlVaultDebt)) /
            ACC_PRECISION
          : 0n;
      const roundPendingSalt =
        p.roundPendingSalt + Number(liveEm + liveMlU + liveMlV) / SALT_DECIMALS;
      const vested = currentSlot - p.openedSlot >= cfg.minHoldSlots;
      const claimableNowSalt =
        p.unclaimedSalt + (vested ? roundPendingSalt : 0);
      return {
        ...rest,
        roundPendingSalt,
        claimableNowSalt,
      };
    }

    return {
      ...rest,
      claimableNowSalt: p.unclaimedSalt,
    };
  });

  return { publicConfig, projectedPositions };
}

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
    let rawUserPositions: DecodedPos[] = [];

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
        rawUserPositions = posInfos.value
          .map((i) => (i ? decodePosition(i.data) : null))
          .filter((p): p is DecodedPos => Boolean(p));
      }
    }

    const { publicConfig, projectedPositions: projectedMiners } = projectState(
      base.config,
      base.positions,
      base.slot
    );
    const { projectedPositions: userPositions } = projectState(
      base.config,
      rawUserPositions,
      base.slot
    );

    const roundSlots = publicConfig?.roundSlots || 150;
    const currentRound = Math.floor(base.slot / roundSlots);
    const roundSecondsLeft = Math.max(
      0,
      Math.round((roundSlots - (base.slot % roundSlots)) * 0.4)
    );

    return NextResponse.json({
      deployed: base.deployed,
      initialized: Boolean(publicConfig),
      currentSlot: base.slot,
      currentRound,
      roundSecondsLeft,
      programId: SALT_1000X_PROGRAM_ID.toBase58(),
      config: publicConfig,
      markets: base.markets,
      market: base.markets[marketId] ?? null,
      walletUsdc,
      walletSol,
      userPositions,
      miners: projectedMiners
        .filter((p) => p.marketId === marketId)
        .sort((a, b) => b.notionalUsdc - a.notionalUsdc)
        .slice(0, 12),
      allMiners: [...projectedMiners]
        .sort(
          (a, b) =>
            b.totalClaimedSalt +
            b.claimableNowSalt +
            b.roundPendingSalt -
            (a.totalClaimedSalt + a.claimableNowSalt + a.roundPendingSalt)
        )
        .slice(0, 50),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load state" },
      { status: 500 }
    );
  }
}
