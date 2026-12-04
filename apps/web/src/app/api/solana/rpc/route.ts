import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_SOLANA_RPC_URL } from "@/lib/salt-1000x-tx";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const ALLOWED_RPC_METHODS = new Set([
  "getLatestBlockhash",
  "getBlockHeight",
  "isBlockhashValid",
  "getEpochInfo",
  "getAccountInfo",
  "getMultipleAccounts",
  "sendTransaction",
  "getSignatureStatuses",
  "simulateTransaction",
  "getSlot",
  "getTokenAccountBalance",
  "getBalance",
  "getMinimumBalanceForRentExemption",
  "getFeeForMessage",
  "getRecentPrioritizationFees",
  "getTransaction",
]);

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: unknown;
};

export async function POST(req: NextRequest) {
  const rl = checkRateLimit(`rpc:${getClientIp(req)}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rl.resetMs / 1000)) } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const calls: JsonRpcRequest[] = Array.isArray(body) ? body : [body as JsonRpcRequest];
  if (calls.length === 0 || calls.length > 20) {
    return NextResponse.json({ error: "Invalid batch size" }, { status: 400 });
  }

  for (const call of calls) {
    if (!call || typeof call.method !== "string" || !ALLOWED_RPC_METHODS.has(call.method)) {
      return NextResponse.json(
        { error: `Disallowed RPC method: ${String(call?.method ?? "")}` },
        { status: 403 }
      );
    }
  }

  const upstreamUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
  try {
    const res = await fetch(upstreamUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "RPC proxy error" },
      { status: 502 }
    );
  }
}
