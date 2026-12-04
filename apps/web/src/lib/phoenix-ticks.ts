export interface Tick {
  t: number;
  p: number;
}

type Listener = (symbol: string, tick: Tick) => void;

const KEEP = 1_500;
const ticks = new Map<string, Tick[]>();
const listeners = new Set<Listener>();

export const clock = () =>
  typeof performance !== "undefined"
    ? performance.timeOrigin + performance.now()
    : Date.now();

export function pushTick(symbol: string, price: number) {
  if (!Number.isFinite(price) || price <= 0) return;
  const key = symbol.toUpperCase();
  const k = { t: clock(), p: price };
  const arr = ticks.get(key) ?? [];
  arr.push(k);
  if (arr.length > KEEP) {
    ticks.set(key, arr.slice(-KEEP));
  } else if (!ticks.has(key)) {
    ticks.set(key, arr);
  }
  listeners.forEach((fn) => fn(key, k));
}

export function history(symbol: string): readonly Tick[] {
  return ticks.get(symbol.toUpperCase()) ?? [];
}

export function onTick(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
