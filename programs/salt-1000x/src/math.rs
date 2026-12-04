pub const ACC_PRECISION: u128 = 1_000_000_000_000;
pub const BPS_DENOM: u128 = 10_000;
pub const MAX_SAFE_OI_BOOST_BPS: u64 = 15_000;

/// Piecewise-linear leverage mining multiplier (`10_000 = 1.0x`):
/// - `<= 10x` -> `1.00x`
/// - `50x`    -> `1.50x`
/// - `100x`   -> `2.00x`
/// - `250x`   -> `3.00x`
/// - `500x`   -> `4.00x`
/// - `1000x`  -> `5.00x`
pub fn leverage_multiplier_bps(leverage: u16) -> u64 {
    let lev = leverage as u64;
    if lev <= 10 {
        10_000
    } else if lev <= 50 {
        10_000 + (lev - 10) * 5_000 / 40
    } else if lev <= 100 {
        15_000 + (lev - 50) * 5_000 / 50
    } else if lev <= 250 {
        20_000 + (lev - 100) * 10_000 / 150
    } else if lev <= 500 {
        30_000 + (lev - 250) * 10_000 / 250
    } else if lev <= 1_000 {
        40_000 + (lev - 500) * 10_000 / 500
    } else {
        50_000
    }
}

/// Minority OI boost capped safely to prevent wash-trading split farming:
/// - balanced -> `1.0x` (`10_000`)
/// - minority -> up to `max_oi_boost_bps` (`15_000` = `1.5x`)
/// - majority -> down to `0.5x` (`5_000`)
pub fn minority_oi_multiplier_bps(
    is_long: bool,
    total_long_oi: u64,
    total_short_oi: u64,
    max_oi_boost_bps: u64,
) -> u64 {
    let capped_max = max_oi_boost_bps.min(MAX_SAFE_OI_BOOST_BPS);
    let side_oi = if is_long { total_long_oi } else { total_short_oi } as u128;
    let opp_oi = if is_long { total_short_oi } else { total_long_oi } as u128;
    let total = side_oi.saturating_add(opp_oi);
    if total == 0 || side_oi == opp_oi {
        return BPS_DENOM as u64;
    }

    if opp_oi > side_oi {
        let extra = (capped_max as u128).saturating_sub(BPS_DENOM);
        let boost = extra.saturating_mul(opp_oi - side_oi) / total;
        BPS_DENOM.saturating_add(boost) as u64
    } else {
        let penalty = 5_000u128.saturating_mul(side_oi - opp_oi) / total;
        BPS_DENOM.saturating_sub(penalty).max(5_000) as u64
    }
}

pub fn effective_mining_weight(
    notional_usdc: u64,
    leverage: u16,
    oi_mult_bps: u64,
) -> u128 {
    if notional_usdc == 0 || leverage == 0 {
        return 0;
    }
    let lev_mult_bps = leverage_multiplier_bps(leverage) as u128;
    (notional_usdc as u128)
        .saturating_mul(lev_mult_bps)
        .saturating_mul(oi_mult_bps as u128)
        / (BPS_DENOM * BPS_DENOM)
}

/// Isolated liquidation price at 90% loss of net margin.
/// Example at 1000x: `0.09%` adverse move liquidates. At 500x: `0.18%`.
pub fn compute_liquidation_price_e8(entry_e8: u64, is_long: bool, leverage: u16) -> u64 {
    if entry_e8 == 0 || leverage == 0 {
        return 0;
    }
    let delta = ((entry_e8 as u128) * 9 / (10 * leverage as u128)).max(1) as u64;
    if is_long {
        entry_e8.saturating_sub(delta).max(1)
    } else {
        entry_e8.saturating_add(delta)
    }
}

pub fn is_liquidatable(mark_e8: u64, liq_e8: u64, is_long: bool) -> bool {
    if is_long {
        mark_e8 <= liq_e8
    } else {
        mark_e8 >= liq_e8
    }
}

/// Signed USDC PnL (6 decimals), clamped to `[-net_margin_usdc, max_profit_usdc]`.
pub fn compute_pnl_usdc(
    entry_e8: u64,
    exit_e8: u64,
    notional_usdc: u64,
    is_long: bool,
    net_margin_usdc: u64,
    max_profit_usdc: u64,
) -> i64 {
    if entry_e8 == 0 || notional_usdc == 0 {
        return 0;
    }
    let diff = (exit_e8 as i128) - (entry_e8 as i128);
    let signed_diff = if is_long { diff } else { -diff };
    let raw_pnl = (notional_usdc as i128) * signed_diff / (entry_e8 as i128);
    let min_pnl = -(net_margin_usdc as i128);
    let max_pnl = max_profit_usdc as i128;
    raw_pnl.clamp(min_pnl, max_pnl) as i64
}

pub fn compute_accumulator_delta(emitted_salt: u64, total_active_weight: u128) -> u128 {
    if emitted_salt == 0 || total_active_weight == 0 {
        return 0;
    }
    (emitted_salt as u128).saturating_mul(ACC_PRECISION) / total_active_weight
}

pub fn earned_from_accumulator(
    weight: u128,
    acc_per_weight: u128,
    debt: u128,
) -> u64 {
    if weight == 0 || acc_per_weight <= debt {
        return 0;
    }
    let delta = acc_per_weight - debt;
    let earned = weight.saturating_mul(delta) / ACC_PRECISION;
    u64::try_from(earned).unwrap_or(u64::MAX)
}

/// Voluntary closes under `min_hold_slots` forfeit `early_close_forfeit_bps` (50%) to Motherlode;
/// liquidated positions keep 100% of mined SALT.
pub fn settle_close_salt(
    pending_salt: u64,
    hold_slots: u64,
    min_hold_slots: u64,
    early_close_forfeit_bps: u64,
    is_liquidation: bool,
) -> (u64, u64) {
    if pending_salt == 0 {
        return (0, 0);
    }
    if is_liquidation || hold_slots >= min_hold_slots {
        return (pending_salt, 0);
    }
    let forfeited =
        ((pending_salt as u128).saturating_mul(early_close_forfeit_bps as u128) / BPS_DENOM) as u64;
    let kept = pending_salt.saturating_sub(forfeited);
    (kept, forfeited)
}

/// Deterministic SplitMix64 jackpot draw (`1 in jackpot_odds_denom`) using `SlotHashes`.
pub fn is_motherlode_hit(
    slot_hash: &[u8; 32],
    round: u64,
    previous_hits: u64,
    jackpot_odds_denom: u64,
) -> bool {
    if jackpot_odds_denom == 0 {
        return false;
    }
    let a = u64::from_le_bytes(slot_hash[0..8].try_into().unwrap());
    let b = u64::from_le_bytes(slot_hash[8..16].try_into().unwrap());
    let c = u64::from_le_bytes(slot_hash[16..24].try_into().unwrap());
    let d = u64::from_le_bytes(slot_hash[24..32].try_into().unwrap());

    let mut x = a ^ b.rotate_left(17) ^ c.rotate_left(33) ^ d.rotate_left(49) ^ round ^ previous_hits;
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;

    (x % jackpot_odds_denom) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leverage_curve_scales_1x_to_5x() {
        assert_eq!(leverage_multiplier_bps(10), 10_000);
        assert_eq!(leverage_multiplier_bps(50), 15_000);
        assert_eq!(leverage_multiplier_bps(100), 20_000);
        assert_eq!(leverage_multiplier_bps(250), 30_000);
        assert_eq!(leverage_multiplier_bps(500), 40_000);
        assert_eq!(leverage_multiplier_bps(1_000), 50_000);
    }

    #[test]
    fn liquidation_and_pnl_math_at_1000x() {
        let entry = 100_0000_0000u64; // $100.00000000
        let liq_long = compute_liquidation_price_e8(entry, true, 1_000);
        assert_eq!(liq_long, 99_9100_0000); // -0.09% -> $99.91
        assert!(!is_liquidatable(99_9200_0000, liq_long, true));
        assert!(is_liquidatable(99_9100_0000, liq_long, true));

        let liq_short = compute_liquidation_price_e8(entry, false, 1_000);
        assert_eq!(liq_short, 100_0900_0000); // +0.09% -> $100.09
        assert!(is_liquidatable(100_0900_0000, liq_short, false));

        // $10 net margin at 1000x ($10,000 notional), +0.05% gain = +$5.00 profit
        let pnl_win = compute_pnl_usdc(
            entry,
            100_0500_0000,
            10_000_000_000,
            true,
            10_000_000,
            100_000_000,
        );
        assert_eq!(pnl_win, 5_000_000);

        // Extreme +5% wick caps profit at max_profit_usdc ($100)
        let pnl_capped = compute_pnl_usdc(
            entry,
            105_0000_0000,
            10_000_000_000,
            true,
            10_000_000,
            100_000_000,
        );
        assert_eq!(pnl_capped, 100_000_000);
    }

    #[test]
    fn early_close_forfeits_half_while_liquidation_keeps_all() {
        assert_eq!(settle_close_salt(1_000, 10, 150, 5_000, false), (500, 500));
        assert_eq!(settle_close_salt(1_000, 10, 150, 5_000, true), (1_000, 0));
        assert_eq!(settle_close_salt(1_000, 150, 150, 5_000, false), (1_000, 0));
    }

    #[test]
    fn motherlode_probability_near_1_in_250() {
        let mut hits = 0u64;
        let hash = [7u8; 32];
        for r in 0..25_000u64 {
            if is_motherlode_hit(&hash, r, 0, 250) {
                hits += 1;
            }
        }
        assert!(hits > 60 && hits < 150, "unexpected hit rate: {hits}");
    }
}
