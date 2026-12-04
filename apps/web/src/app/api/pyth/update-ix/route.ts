import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  DEFAULT_SOLANA_RPC_URL,
  PYTH_MARKETS,
} from "@/lib/salt-1000x-tx";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const rl = checkRateLimit(`pyth-ix:${getClientIp(req)}`, 45, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
  }

  try {
    const body = (await req.json()) as { marketId?: number };
    const mkt = PYTH_MARKETS.find((m) => m.id === Number(body.marketId));
    if (!mkt) {
      return NextResponse.json({ error: "Unknown marketId" }, { status: 400 });
    }

    const rpcUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
    const connection = new Connection(rpcUrl, "confirmed");
    const info = await connection.getAccountInfo(mkt.sponsoredPda);

    let publishTime = 0;
    if (info && info.data.length >= 101) {
      const msgOff = info.data[40] === 1 ? 41 : 42;
      publishTime = Number(info.data.readBigInt64LE(msgOff + 52));
    }
    const ageSec = Math.floor(Date.now() / 1000) - publishTime;

    // Sponsored Pyth PDA is directly usable when published within the last 25s
    if (info && ageSec <= 25) {
      return NextResponse.json({
        mode: "sponsored",
        pythPriceUpdate: mkt.sponsoredPda.toBase58(),
        ageSec,
      });
    }

    // Fetch fresh Hermes binary VAA so client/keeper can post a fresh Pyth update if needed
    const hermesRes = await fetch(
      `https://hermes.pyth.network/v2/updates/price/latest?ids[]=0x${mkt.feedId}&encoding=base64`,
      { cache: "no-store", signal: AbortSignal.timeout(4_000) }
    );
    if (!hermesRes.ok) {
      return NextResponse.json({
        mode: "sponsored",
        pythPriceUpdate: new PublicKey(mkt.sponsoredPda).toBase58(),
        ageSec,
      });
    }

    const hermesData = (await hermesRes.json()) as {
      binary?: { data?: string[] };
    };
    return NextResponse.json({
      mode: "hermes-vaa",
      pythPriceUpdate: mkt.sponsoredPda.toBase58(),
      vaaBase64: hermesData.binary?.data?.[0] ?? null,
      ageSec,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to resolve Pyth price update",
      },
      { status: 500 }
    );
  }
}
