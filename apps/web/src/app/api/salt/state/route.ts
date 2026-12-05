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
  deriveRoundPda,
} from "@/lib/salt-1000x-tx";

export const dynamic = "force-dynamic";

const SALT_DECIMALS = 1_000_000;
const USDC_DECIMALS = 1_000_000;
const BLOCK_REWARD_SALT_RAW = 1_000_000n;
const GLOBAL_CONFIG_SIZE = 622;
const MARKET_SIZE = 73;
const POSITION_SIZE = 222;
const ROUND_SIZE = 110;
const BASE_CACHE_TTL_MS = 5_000;
const POS_SCAN_TTL_MS = 20_000;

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
  const roundSlotsRaw = readU64(data, 280);
  const motherlodePerRoundRaw = readU64(data, 400);
  const refiningFeeBps = Number(readU64(data, 408));
  const lpLiquidityUsdc = Number(readU64(data, 416)) / USDC_DECIMALS;
  const lockedPayoutUsdc = Number(readU64(data, 424)) / USDC_DECIMALS;
  const totalAllocatedRaw = readU64(data, 472);
  const motherlodeUnmintedRaw = readU64(data, 504);
  const motherlodeVaultRaw = readU64(data, 512);
  const totalActiveWeightRaw = readU128(data, 520);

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
    emissionPerMinSalt: 1.0,
    roundSlots,
    jackpotOddsDenom: Number(readU64(data, 288)),
    minHoldSlots: Number(readU64(data, 296)),
    minMarginUsdc: Number(readU64(data, 352)) / USDC_DECIMALS,
    maxMarginUsdc: Number(readU64(data, 360)) / USDC_DECIMALS,
    motherlodePerRoundSalt: Number(motherlodePerRoundRaw) / SALT_DECIMALS,
    refiningFeeBps,
    lpLiquidityUsdc,
    lockedPayoutUsdc,
    availableLpUsdc: Math.max(0, lpLiquidityUsdc - lockedPayoutUsdc),
    lastRolledRound: Number(readU64(data, 440)),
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
    _raw: {
      maxSupplyRaw,
      motherlodePerRoundRaw,
      totalAllocatedRaw,
      motherlodeUnmintedRaw,
      motherlodeVaultRaw,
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

function decodeRound(data: Buffer) {
  if (data.length < ROUND_SIZE) return null;
  return {
    roundId: Number(readU64(data, 8)),
    startSlot: Number(readU64(data, 16)),
    endSlot: Number(readU64(data, 24)),
    totalWeightRaw: readU128(data, 32),
    longWeightRaw: readU128(data, 48),
    shortWeightRaw: readU128(data, 64),
    minersCount: data.readUInt32LE(80),
    saltRewardRaw: readU64(data, 84),
    mlUnmintedPayoutRaw: readU64(data, 92),
    mlVaultPayoutRaw: readU64(data, 100),
    settled: data[108] === 1,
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
    pendingRoundWeightRaw: readU128(data, 125),
    pendingRoundId: Number(readU64(data, 141)),
    pendingRoundForfeitBpsRaw: readU64(data, 149),
    lastSettledRoundId: Number(readU64(data, 157)),
    unclaimedSalt:
      (Number(readU64(data, 189)) + Number(readU64(data, 197))) / SALT_DECIMALS,
    totalClaimedSalt: Number(readU64(data, 205)) / SALT_DECIMALS,
  };
}

type DecodedConfig = ReturnType<typeof decodeConfig>;
type DecodedMarket = ReturnType<typeof decodeMarket>;
type DecodedRound = NonNullable<ReturnType<typeof decodeRound>>;
type DecodedPos = NonNullable<ReturnType<typeof decodePosition>>;

type CachedBase = {
  deployed: boolean;
  slot: number;
  config: DecodedConfig;
  markets: DecodedMarket[];
  positions: DecodedPos[];
  rounds: DecodedRound[];
  expiresAt: number;
  positionsScannedAt: number;
};

function projectState(
  cfg: DecodedConfig,
  positions: DecodedPos[],
  rounds: DecodedRound[],
  currentSlot: number
) {
  const roundSlots = cfg?.roundSlots || 150;
  const currentRound = Math.floor(currentSlot / roundSlots);
  const roundsById = new Map<number, DecodedRound>();
  for (const r of rounds) roundsById.set(r.roundId, r);

  const unsettledEndedActiveCount = rounds.filter(
    (r) => !r.settled && currentSlot >= r.endSlot && r.totalWeightRaw > 0n
  ).length;

  let publicConfig: Omit<NonNullable<DecodedConfig>, "_raw"> | null = null;
  if (cfg) {
    const { _raw: raw, ...baseConfig } = cfg;
    const remainingCap =
      raw.maxSupplyRaw > raw.totalAllocatedRaw
        ? raw.maxSupplyRaw - raw.totalAllocatedRaw
        : 0n;
    const pendingEmRaw =
      BigInt(unsettledEndedActiveCount) * BLOCK_REWARD_SALT_RAW;
    const allocEmRaw = pendingEmRaw < remainingCap ? pendingEmRaw : remainingCap;
    const capAfterEm = remainingCap - allocEmRaw;
    const pendingMlRaw =
      BigInt(unsettledEndedActiveCount) * raw.motherlodePerRoundRaw;
    const allocMlRaw = pendingMlRaw < capAfterEm ? pendingMlRaw : capAfterEm;

    publicConfig = {
      ...baseConfig,
      motherlodeSalt:
        Number(raw.motherlodeUnmintedRaw + raw.motherlodeVaultRaw + allocMlRaw) /
        SALT_DECIMALS,
      totalAllocatedSalt:
        Number(raw.totalAllocatedRaw + allocEmRaw + allocMlRaw) / SALT_DECIMALS,
    };
  }

  const projectedPositions = positions.map((p) => {
    const round =
      p.pendingRoundId > 0 ? roundsById.get(p.pendingRoundId) : undefined;
    let roundPendingSalt = 0;
    let roundSharePct = 0;
    const pendingRoundEnded =
      p.pendingRoundId > 0 &&
      currentSlot >= (p.pendingRoundId + 1) * roundSlots;

    if (
      p.pendingRoundId > 0 &&
      p.pendingRoundWeightRaw > 0n &&
      round &&
      round.totalWeightRaw > 0n
    ) {
      const poolRaw = round.settled
        ? round.saltRewardRaw + round.mlUnmintedPayoutRaw + round.mlVaultPayoutRaw
        : BLOCK_REWARD_SALT_RAW;
      const grossRaw = (p.pendingRoundWeightRaw * poolRaw) / round.totalWeightRaw;
      const forfeitRaw =
        (grossRaw * p.pendingRoundForfeitBpsRaw) / 10_000n;
      roundPendingSalt = Number(grossRaw - forfeitRaw) / SALT_DECIMALS;
      roundSharePct =
        Number((p.pendingRoundWeightRaw * 10_000n) / round.totalWeightRaw) / 100;
    }

    const needsRoundSettlement = Boolean(
      p.pendingRoundId > 0 && p.pendingRoundWeightRaw > 0n && pendingRoundEnded
    );
    const claimableNowSalt =
      p.unclaimedSalt + (pendingRoundEnded ? roundPendingSalt : 0);

    return {
      owner: p.owner,
      marketId: p.marketId,
      isOpen: p.isOpen,
      isLong: p.isLong,
      leverage: p.leverage,
      marginUsdc: p.marginUsdc,
      netMarginUsdc: p.netMarginUsdc,
      notionalUsdc: p.notionalUsdc,
      entryPrice: p.entryPrice,
      liqPrice: p.liqPrice,
      openedSlot: p.openedSlot,
      openedTs: p.openedTs,
      pendingRoundId: p.pendingRoundId,
      pendingRoundWeight: Number(p.pendingRoundWeightRaw) / USDC_DECIMALS,
      pendingRoundEnded,
      needsRoundSettlement,
      roundSharePct,
      lastSettledRoundId: p.lastSettledRoundId,
      roundPendingSalt,
      unclaimedSalt: p.unclaimedSalt,
      claimableNowSalt,
      totalClaimedSalt: p.totalClaimedSalt,
    };
  });

  const curRaw = roundsById.get(currentRound);
  const currentRoundData = curRaw
    ? {
        roundId: curRaw.roundId,
        startSlot: curRaw.startSlot,
        endSlot: curRaw.endSlot,
        totalWeight: Number(curRaw.totalWeightRaw) / USDC_DECIMALS,
        longWeight: Number(curRaw.longWeightRaw) / USDC_DECIMALS,
        shortWeight: Number(curRaw.shortWeightRaw) / USDC_DECIMALS,
        minersCount: curRaw.minersCount,
        blockRewardSalt: curRaw.settled
          ? Number(
              curRaw.saltRewardRaw +
                curRaw.mlUnmintedPayoutRaw +
                curRaw.mlVaultPayoutRaw
            ) / SALT_DECIMALS
          : 1.0,
        settled: curRaw.settled,
      }
    : {
        roundId: currentRound,
        startSlot: currentRound * roundSlots,
        endSlot: (currentRound + 1) * roundSlots,
        totalWeight: 0,
        longWeight: 0,
        shortWeight: 0,
        minersCount: 0,
        blockRewardSalt: 1.0,
        settled: false,
      };

  const recentRounds = [...rounds]
    .sort((a, b) => b.roundId - a.roundId)
    .slice(0, 8)
    .map((r) => ({
      roundId: r.roundId,
      minersCount: r.minersCount,
      totalWeight: Number(r.totalWeightRaw) / USDC_DECIMALS,
      longWeight: Number(r.longWeightRaw) / USDC_DECIMALS,
      shortWeight: Number(r.shortWeightRaw) / USDC_DECIMALS,
      saltReward: Number(r.saltRewardRaw) / SALT_DECIMALS,
      motherlodePayout:
        Number(r.mlUnmintedPayoutRaw + r.mlVaultPayoutRaw) / SALT_DECIMALS,
      settled: r.settled,
    }));

  return {
    publicConfig,
    projectedPositions,
    currentRound,
    currentRoundData,
    recentRounds,
  };
}

const g = globalThis as unknown as {
  __salt1000xCache?: CachedBase;
  __salt1000xInflight?: Promise<CachedBase>;
};

async function refreshBase(
  connection: Connection,
  forceFresh: boolean
): Promise<CachedBase> {
  const now = Date.now();
  const prev = g.__salt1000xCache;

  const slot = await connection.getSlot("confirmed");
  const { configPda } = derive1000xPdas(PublicKey.default, 0);
  const marketPdas = PYTH_MARKETS.map(
    (m) => derive1000xPdas(PublicKey.default, m.id).marketPda
  );
  const estRound = Math.floor(slot / 150);
  const roundPdas: PublicKey[] = [];
  for (let i = 0; i < 8; i++) {
    if (estRound >= i) roundPdas.push(deriveRoundPda(estRound - i));
  }

  const batchKeys = [configPda, ...marketPdas, ...roundPdas];
  const infos = await connection.getMultipleAccountsInfo(batchKeys);

  const config = infos[0] ? decodeConfig(infos[0].data) : prev?.config ?? null;
  const markets = infos
    .slice(1, 1 + marketPdas.length)
    .map((i, idx) => (i ? decodeMarket(i.data) : prev?.markets[idx] ?? null));
  const rounds = infos
    .slice(1 + marketPdas.length)
    .map((i) => (i ? decodeRound(i.data) : null))
    .filter((r): r is DecodedRound => Boolean(r));

  let positions = prev?.positions ?? [];
  let positionsScannedAt = prev?.positionsScannedAt ?? 0;

  if (!forceFresh && (!prev || now - positionsScannedAt >= POS_SCAN_TTL_MS)) {
    try {
      const posAccounts = await connection.getProgramAccounts(
        SALT_1000X_PROGRAM_ID,
        { filters: [{ dataSize: POSITION_SIZE }] }
      );
      positions = posAccounts
        .map((a) => decodePosition(a.account.data))
        .filter((p): p is DecodedPos =>
          Boolean(
            p &&
              (p.isOpen ||
                p.unclaimedSalt > 0 ||
                p.totalClaimedSalt > 0 ||
                p.pendingRoundWeightRaw > 0n)
          )
        );
      positionsScannedAt = now;
    } catch {
      // Keep prior scanned positions if public RPC rate-limits getProgramAccounts
    }
  }

  const next: CachedBase = {
    deployed: Boolean(config) || Boolean(prev?.deployed),
    slot,
    config,
    markets,
    positions,
    rounds,
    expiresAt: now + BASE_CACHE_TTL_MS,
    positionsScannedAt,
  };
  g.__salt1000xCache = next;
  return next;
}

export async function GET(req: NextRequest) {
  const ownerParam = req.nextUrl.searchParams.get("owner")?.trim();
  const marketId = Number(req.nextUrl.searchParams.get("marketId") ?? "0");
  const forceFresh = req.nextUrl.searchParams.get("fresh") === "1";
  let ownerPk: PublicKey | null = null;
  if (ownerParam) {
    try {
      ownerPk = new PublicKey(ownerParam);
    } catch {
      return NextResponse.json({ error: "Invalid owner public key" }, { status: 400 });
    }
  }

  const rpcUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
  const connection = new Connection(rpcUrl, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  });
  const now = Date.now();

  try {
    let base: CachedBase;
    if (forceFresh) {
      base = await refreshBase(connection, true);
    } else if (g.__salt1000xCache && g.__salt1000xCache.expiresAt > now) {
      base = g.__salt1000xCache;
    } else {
      if (!g.__salt1000xInflight) {
        g.__salt1000xInflight = refreshBase(connection, false).finally(() => {
          g.__salt1000xInflight = undefined;
        });
      }
      try {
        base = await g.__salt1000xInflight;
      } catch (err) {
        if (g.__salt1000xCache) {
          base = g.__salt1000xCache;
        } else {
          throw err;
        }
      }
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

    // Fetch any user pendingRound PDAs that might be older than 8 rounds
    const extraRoundIds = new Set<number>();
    const cachedRoundIds = new Set(base.rounds.map((r) => r.roundId));
    for (const p of [...base.positions, ...rawUserPositions]) {
      if (p.pendingRoundId > 0 && !cachedRoundIds.has(p.pendingRoundId)) {
        extraRoundIds.add(p.pendingRoundId);
      }
    }
    let allRounds = base.rounds;
    if (extraRoundIds.size > 0) {
      try {
        const extraInfos = await connection.getMultipleAccountsInfo(
          [...extraRoundIds].map((id) => deriveRoundPda(id))
        );
        const extras = extraInfos
          .map((i) => (i ? decodeRound(i.data) : null))
          .filter((r): r is DecodedRound => Boolean(r));
        if (extras.length) allRounds = [...base.rounds, ...extras];
      } catch {
        // Keep base rounds on rate limit
      }
    }

    const {
      publicConfig,
      projectedPositions: projectedMiners,
      currentRound,
      currentRoundData,
      recentRounds,
    } = projectState(base.config, base.positions, allRounds, base.slot);

    const { projectedPositions: userPositions } = projectState(
      base.config,
      rawUserPositions,
      allRounds,
      base.slot
    );

    const roundSlots = publicConfig?.roundSlots || 150;
    const roundSecondsLeft = Math.max(
      0,
      Math.round((roundSlots - (base.slot % roundSlots)) * 0.4)
    );

    const currentRoundFighters = projectedMiners
      .filter((p) => p.pendingRoundId === currentRound)
      .sort((a, b) => b.pendingRoundWeight - a.pendingRoundWeight)
      .slice(0, 12);

    return NextResponse.json({
      deployed: base.deployed,
      initialized: Boolean(publicConfig),
      currentSlot: base.slot,
      currentRound,
      roundSecondsLeft,
      currentRoundData,
      recentRounds,
      programId: SALT_1000X_PROGRAM_ID.toBase58(),
      config: publicConfig,
      markets: base.markets,
      market: base.markets[marketId] ?? null,
      walletUsdc,
      walletSol,
      userPositions,
      miners: currentRoundFighters.length
        ? currentRoundFighters
        : projectedMiners
            .filter((p) => p.marketId === marketId)
            .sort((a, b) => b.totalClaimedSalt - a.totalClaimedSalt)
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
