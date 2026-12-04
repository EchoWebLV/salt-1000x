import type { NextRequest } from "next/server";

type Bucket = {
  timestamps: number[];
};

const globalBuckets = globalThis as unknown as {
  __saltRateLimitBuckets?: Map<string, Bucket>;
};

export function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; resetMs: number } {
  if (!globalBuckets.__saltRateLimitBuckets) {
    globalBuckets.__saltRateLimitBuckets = new Map();
  }
  const map = globalBuckets.__saltRateLimitBuckets;
  const now = Date.now();
  const cutoff = now - windowMs;

  const bucket = map.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0] ?? now;
    map.set(key, bucket);
    return {
      allowed: false,
      remaining: 0,
      resetMs: Math.max(0, oldest + windowMs - now),
    };
  }

  bucket.timestamps.push(now);
  map.set(key, bucket);

  // Opportunistic cleanup so memory stays bounded
  if (map.size > 5_000) {
    for (const [k, b] of map.entries()) {
      if (b.timestamps.every((t) => t <= cutoff)) {
        map.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - bucket.timestamps.length),
    resetMs: windowMs,
  };
}
