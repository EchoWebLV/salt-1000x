export const DEFAULT_GLOBAL_EMISSION_SALT_PER_HR = 60.003;
export const MAX_SAFE_OI_BOOST_BPS = 15_000;
export const OPEN_FEE_MARGIN_BPS = 200; // 2% of margin
export const PROFIT_FEE_BPS = 1_000; // 10% of winning PnL
export const MAX_PROFIT_MULT = 10; // 10x net margin profit cap

/** Synced 1-to-1 with `programs/salt-1000x/src/math.rs::leverage_multiplier_bps` */
export function leverageMultiplier(leverage: number): number {
  if (!Number.isFinite(leverage) || leverage <= 10) return 1.0;
  if (leverage <= 50) return 1.0 + ((leverage - 10) * 0.5) / 40;
  if (leverage <= 100) return 1.5 + ((leverage - 50) * 0.5) / 50;
  if (leverage <= 250) return 2.0 + ((leverage - 100) * 1.0) / 150;
  if (leverage <= 500) return 3.0 + ((leverage - 250) * 1.0) / 250;
  if (leverage <= 1000) return 4.0 + ((leverage - 500) * 1.0) / 500;
  return 5.0;
}

/** Synced 1-to-1 with `programs/salt-1000x/src/math.rs::minority_oi_multiplier_bps` */
export function minorityOiMultiplier(
  isLong: boolean,
  totalLongOiUsd: number,
  totalShortOiUsd: number,
  maxBoost = 1.5
): number {
  const cappedMax = Math.min(maxBoost, 1.5);
  const sideOi = isLong ? totalLongOiUsd : totalShortOiUsd;
  const oppOi = isLong ? totalShortOiUsd : totalLongOiUsd;
  const total = sideOi + oppOi;
  if (total <= 0 || sideOi === oppOi) return 1.0;
  if (oppOi > sideOi) {
    return 1.0 + ((cappedMax - 1.0) * (oppOi - sideOi)) / total;
  }
  return Math.max(0.5, 1.0 - (0.5 * (sideOi - oppOi)) / total);
}

/** Liquidation price at 90% loss of net margin (`0.09%` move at 1000x). */
export function computeLiqPrice(
  entryPrice: number,
  isLong: boolean,
  leverage: number
): number {
  if (entryPrice <= 0 || leverage <= 0) return 0;
  const delta = (entryPrice * 0.9) / leverage;
  return isLong ? Math.max(0.0001, entryPrice - delta) : entryPrice + delta;
}

export function computeUnrealizedPnl(
  entryPrice: number,
  markPrice: number,
  notionalUsd: number,
  isLong: boolean,
  netMarginUsd: number
): number {
  if (entryPrice <= 0 || markPrice <= 0 || notionalUsd <= 0) return 0;
  const diff = isLong ? markPrice - entryPrice : entryPrice - markPrice;
  const raw = (notionalUsd * diff) / entryPrice;
  return Math.max(-netMarginUsd, Math.min(netMarginUsd * MAX_PROFIT_MULT, raw));
}

export function estimateSaltPerHour(params: {
  marginUsd: number;
  leverage: number;
  isLong: boolean;
  totalLongOiUsd: number;
  totalShortOiUsd: number;
  totalActiveWeight: number;
  globalEmissionSaltPerHour?: number;
}): {
  weight: number;
  leverageMultiplier: number;
  oiMultiplier: number;
  sharePct: number;
  saltPerHour: number;
} {
  const netMargin = params.marginUsd * (1 - OPEN_FEE_MARGIN_BPS / 10_000);
  const notional = netMargin * params.leverage;
  const levMult = leverageMultiplier(params.leverage);
  const oiMult = minorityOiMultiplier(
    params.isLong,
    params.totalLongOiUsd,
    params.totalShortOiUsd
  );
  const weight = notional * levMult * oiMult;
  const denom =
    params.totalActiveWeight > 0 ? params.totalActiveWeight + weight : weight;
  const share = denom > 0 ? weight / denom : 0;
  const globalRate =
    params.globalEmissionSaltPerHour ?? DEFAULT_GLOBAL_EMISSION_SALT_PER_HR;

  return {
    weight,
    leverageMultiplier: levMult,
    oiMultiplier: oiMult,
    sharePct: share * 100,
    saltPerHour: globalRate * share,
  };
}
