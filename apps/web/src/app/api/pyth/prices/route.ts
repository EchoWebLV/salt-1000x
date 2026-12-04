import { NextResponse } from "next/server";
import { PYTH_MARKETS } from "@/lib/salt-1000x-tx";

export const dynamic = "force-dynamic";

export interface PythMarketPrice {
  id: number;
  symbol: string;
  displayName: string;
  price: number;
  conf: number;
  publishTime: number;
  maxLeverage: number;
  source: "hermes-live" | "fallback";
}

const CACHE_TTL_MS = 500;
const g = globalThis as unknown as {
  __pythPriceCache?: { prices: PythMarketPrice[]; expiresAt: number };
};

export async function GET() {
  const now = Date.now();
  if (g.__pythPriceCache && g.__pythPriceCache.expiresAt > now) {
    return NextResponse.json({
      source: "hermes-live",
      markets: g.__pythPriceCache.prices,
    });
  }

  try {
    const query = PYTH_MARKETS.map((m) => `ids[]=0x${m.feedId}`).join("&");
    const res = await fetch(
      `https://hermes.pyth.network/v2/updates/price/latest?${query}`,
      { cache: "no-store", signal: AbortSignal.timeout(3_000) }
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

    const markets: PythMarketPrice[] = PYTH_MARKETS.map((m) => {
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

    g.__pythPriceCache = { prices: markets, expiresAt: now + CACHE_TTL_MS };
    return NextResponse.json({ source: "hermes-live", markets });
  } catch {
    const markets: PythMarketPrice[] = PYTH_MARKETS.map((m) => ({
      id: m.id,
      symbol: m.symbol,
      displayName: m.displayName,
      price: m.fallbackPrice,
      conf: 0,
      publishTime: Math.floor(now / 1000),
      maxLeverage: m.maxLeverage,
      source: "fallback",
    }));
    return NextResponse.json({ source: "fallback", markets });
  }
}
