import { NextResponse } from "next/server";
import { Connection } from "@solana/web3.js";
import {
  DEFAULT_SOLANA_RPC_URL,
  SALT_1000X_PROGRAM_ID,
  derive1000xPdas,
} from "@/lib/salt-1000x-tx";
import { PublicKey } from "@solana/web3.js";

export const dynamic = "force-dynamic";

export async function GET() {
  const rpcUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
  const cluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER || "mainnet-beta";
  const connection = new Connection(rpcUrl, "confirmed");

  try {
    const { configPda } = derive1000xPdas(PublicKey.default, 0);
    const [progInfo, cfgInfo] = await Promise.all([
      connection.getAccountInfo(SALT_1000X_PROGRAM_ID),
      connection.getAccountInfo(configPda),
    ]);
    return NextResponse.json({
      ok: true,
      cluster,
      programId: SALT_1000X_PROGRAM_ID.toBase58(),
      deployed: Boolean(progInfo?.executable),
      initialized: Boolean(cfgInfo && cfgInfo.data.length >= 606),
      paused: cfgInfo && cfgInfo.data.length >= 606 ? cfgInfo.data[604] === 1 : false,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        cluster,
        programId: SALT_1000X_PROGRAM_ID.toBase58(),
        error: err instanceof Error ? err.message : "Health check failed",
      },
      { status: 503 }
    );
  }
}
