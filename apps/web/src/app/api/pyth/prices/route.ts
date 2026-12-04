import { NextResponse } from "next/server";
import { Connection } from "@solana/web3.js";
import { DEFAULT_SOLANA_RPC_URL, PYTH_MARKETS } from "@/lib/salt-1000x-tx";

export const dynamic = "force-dynamic";

export interface PythMarketPrice {
  id: number;
  symbol: string;
  displayName: string;
  price: number;
  conf: number;
  publishTime: number;
  maxLeverage: number;
  source: "hermes-live" | "onchain-pyth" | "fallback";
}

const CACHE_TTL_MS = 2_500;
const g = globalThis as unknown as {
  __pythPriceCache?: {
    source: PythMarketPrice["source"];
    prices: PythMarketPrice[];
    expiresAt: number;
  };
  __pythPriceInflight?: Promise<{
    source: PythMarketPrice["source"];
    markets: PythMarketPrice[];
  }>;
};

function buildFallbackMarkets(now: number): PythMarketPrice[] {
  return PYTH_MARKETS.map((m) => ({
    id: m.id,
    symbol: m.symbol,
    displayName: m.displayName,
    price: m.fallbackPrice,
    conf: 0,
    publishTime: Math.floor(now / 1000),
    maxLeverage: m.maxLeverage,
    source: "fallback",
  }));
}

async function fetchFromHermes(
  apiKey: string,
  now: number
): Promise<PythMarketPrice[]> {
  const query = PYTH_MARKETS.map((m) => `ids[]=0x${m.feedId}`).join("&");
  const res = await fetch(
    `https://hermes.pyth.network/v2/updates/price/latest?${query}`,
    {
      cache: "no-store",
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(3_000),
    }
  );
  if (!res.ok) throw new Error(`Hermes HTTP ${res.status}`);
  const payload = (await res.json()) as {
    parsed?: Array<{
      id: string;
      price: { price: string; conf: string; expo: number; publish_time: number };
    }>;
  };

  const byFeed = new Map(
    (payload.parsed ?? []).map((row) => [row.id.toLowerCase(), row.price])
  );

  return PYTH_MARKETS.map((m) => {
    const entry = byFeed.get(m.feedId.toLowerCase());
    if (!entry) {
      return {
        id: m.id,
        symbol: m.symbol,
        displayName: m.displayName,
        price: m.fallbackPrice,
        conf: 0,
        publishTime: Math.floor(now / 1000),
        maxLeverage: m.maxLeverage,
        source: "fallback",
      };
    }
    const scale = 10 ** entry.expo;
    return {
      id: m.id,
      symbol: m.symbol,
      displayName: m.displayName,
      price: Number(entry.price) * scale,
      conf: Number(entry.conf) * scale,
      publishTime: entry.publish_time,
      maxLeverage: m.maxLeverage,
      source: "hermes-live",
    };
  });
}

async function fetchFromOnChain(now: number): Promise<PythMarketPrice[]> {
  const rpcUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
  const connection = new Connection(rpcUrl, "confirmed");
  const infos = await connection.getMultipleAccountsInfo(
    PYTH_MARKETS.map((m) => m.sponsoredPda)
  );

  return PYTH_MARKETS.map((m, idx) => {
    const info = infos[idx];
    if (!info || info.data.length < 101) {
      return {
        id: m.id,
        symbol: m.symbol,
        displayName: m.displayName,
        price: m.fallbackPrice,
        conf: 0,
        publishTime: Math.floor(now / 1000),
        maxLeverage: m.maxLeverage,
        source: "fallback",
      };
    }
    const d = info.data;
    const msgOff = d[40] === 1 ? 41 : 42;
    const expo = d.readInt32LE(msgOff + 48);
    const scale = 10 ** expo;
    const price = Number(d.readBigInt64LE(msgOff + 32)) * scale;
    const conf = Number(d.readBigUInt64LE(msgOff + 40)) * scale;
    const publishTime = Number(d.readBigInt64LE(msgOff + 52));
    return {
      id: m.id,
      symbol: m.symbol,
      displayName: m.displayName,
      price,
      conf,
      publishTime,
      maxLeverage: m.maxLeverage,
      source: "onchain-pyth",
    };
  });
}

async function loadPrices(): Promise<{
  source: PythMarketPrice["source"];
  markets: PythMarketPrice[];
}> {
  const now = Date.now();
  const apiKey = process.env.PYTH_API_KEY?.trim();

  if (apiKey) {
    try {
      const markets = await fetchFromHermes(apiKey, now);
      if (markets.some((m) => m.source === "hermes-live")) {
        g.__pythPriceCache = {
          source: "hermes-live",
          prices: markets,
          expiresAt: now + CACHE_TTL_MS,
        };
        return { source: "hermes-live", markets };
      }
    } catch {
      // Fall through to on-chain Pyth accounts
    }
  }

  try {
    const markets = await fetchFromOnChain(now);
    const hasLive = markets.some((m) => m.source === "onchain-pyth");
    if (hasLive) {
      g.__pythPriceCache = {
        source: "onchain-pyth",
        prices: markets,
        expiresAt: now + CACHE_TTL_MS,
      };
      return { source: "onchain-pyth", markets };
    }
  } catch {
    if (g.__pythPriceCache?.prices.length) {
      return {
        source: g.__pythPriceCache.source,
        markets: g.__pythPriceCache.prices,
      };
    }
  }

  if (g.__pythPriceCache?.prices.length) {
    return {
      source: g.__pythPriceCache.source,
      markets: g.__pythPriceCache.prices,
    };
  }
  return { source: "fallback", markets: buildFallbackMarkets(now) };
}

export async function GET() {
  const now = Date.now();
  if (g.__pythPriceCache && g.__pythPriceCache.expiresAt > now) {
    return NextResponse.json({
      source: g.__pythPriceCache.source,
      markets: g.__pythPriceCache.prices,
    });
  }

  if (!g.__pythPriceInflight) {
    g.__pythPriceInflight = loadPrices().finally(() => {
      g.__pythPriceInflight = undefined;
    });
  }

  const result = await g.__pythPriceInflight;
  return NextResponse.json(result);
}
