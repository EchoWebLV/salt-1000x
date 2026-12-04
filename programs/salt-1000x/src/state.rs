use anchor_lang::prelude::*;

/// Protocol singleton (`seeds = [b"config"]`).
///
/// Account size = `8 + GlobalConfig::INIT_SPACE = 622` bytes.
/// Byte offsets for client decoders:
/// - `8..40`    `admin`
/// - `40..72`   `pending_admin`
/// - `72..104`  `ops_treasury`
/// - `104..136` `usdc_mint`
/// - `136..168` `lp_vault`
/// - `168..200` `fee_vault`
/// - `200..232` `salt_mint`
/// - `232..264` `motherlode_vault`
/// - `264..440` 22 x `u64` config/accounting scalars:
///   - `264` `max_supply`
///   - `272` `emission_per_slot`
///   - `280` `round_slots`
///   - `288` `jackpot_odds_denom`
///   - `296` `min_hold_slots`
///   - `304` `early_close_forfeit_bps`
///   - `312` `max_oi_boost_bps`
///   - `320` `open_fee_margin_bps`
///   - `328` `profit_fee_bps`
///   - `336` `liq_fee_bps`
///   - `344` `liq_bounty_bps`
///   - `352` `min_margin_usdc`
///   - `360` `max_margin_usdc`
///   - `368` `max_profit_mult_bps`
///   - `376` `max_price_age_secs`
///   - `384` `default_burn_bps`
///   - `392` `default_ops_bps`
///   - `400` `motherlode_per_round`
///   - `408` `refining_fee_bps`
///   - `416` `lp_liquidity_usdc`
///   - `424` `locked_payout_usdc`
///   - `432` `last_emission_slot`
/// - `440..448` `last_rolled_round` (`u64`)
/// - `448..456` `last_jackpot_slot` (`u64`)
/// - `456..464` `last_jackpot_amount` (`u64`)
/// - `464..472` `motherlode_hits` (`u64`)
/// - `472..480` `total_allocated_salt` (`u64`)
/// - `480..488` `total_minted_salt` (`u64`)
/// - `488..496` `total_burned_salt` (`u64`)
/// - `496..504` `total_ops_salt` (`u64`)
/// - `504..512` `motherlode_unminted_salt` (`u64`)
/// - `512..520` `motherlode_vault_salt` (`u64`)
/// - `520..536` `total_active_weight` (`u128`)
/// - `536..552` `acc_emission_per_weight` (`u128`)
/// - `552..568` `acc_ml_unminted_per_weight` (`u128`)
/// - `568..584` `acc_ml_vault_per_weight` (`u128`)
/// - `584..600` `total_volume_usdc` (`u128`)
/// - `600..608` `total_trades` (`u64`)
/// - `608..616` `total_liquidations` (`u64`)
/// - `616..618` `min_leverage` (`u16`)
/// - `618..620` `max_leverage` (`u16`)
/// - `620`      `paused` (`bool`)
/// - `621`      `bump` (`u8`)
#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    pub ops_treasury: Pubkey,
    pub usdc_mint: Pubkey,
    pub lp_vault: Pubkey,
    pub fee_vault: Pubkey,
    pub salt_mint: Pubkey,
    pub motherlode_vault: Pubkey,

    pub max_supply: u64,
    pub emission_per_slot: u64,
    pub round_slots: u64,
    pub jackpot_odds_denom: u64,
    pub min_hold_slots: u64,
    pub early_close_forfeit_bps: u64,
    pub max_oi_boost_bps: u64,
    pub open_fee_margin_bps: u64,
    pub profit_fee_bps: u64,
    pub liq_fee_bps: u64,
    pub liq_bounty_bps: u64,
    pub min_margin_usdc: u64,
    pub max_margin_usdc: u64,
    pub max_profit_mult_bps: u64,
    pub max_price_age_secs: u64,
    pub default_burn_bps: u64,
    pub default_ops_bps: u64,
    pub motherlode_per_round: u64,
    pub refining_fee_bps: u64,

    pub lp_liquidity_usdc: u64,
    pub locked_payout_usdc: u64,

    pub last_emission_slot: u64,
    pub last_rolled_round: u64,
    pub last_jackpot_slot: u64,
    pub last_jackpot_amount: u64,
    pub motherlode_hits: u64,

    pub total_allocated_salt: u64,
    pub total_minted_salt: u64,
    pub total_burned_salt: u64,
    pub total_ops_salt: u64,
    pub motherlode_unminted_salt: u64,
    pub motherlode_vault_salt: u64,

    pub total_active_weight: u128,
    pub acc_emission_per_weight: u128,
    pub acc_ml_unminted_per_weight: u128,
    pub acc_ml_vault_per_weight: u128,

    pub total_volume_usdc: u128,
    pub total_trades: u64,
    pub total_liquidations: u64,

    pub min_leverage: u16,
    pub max_leverage: u16,
    pub paused: bool,
    pub bump: u8,
}

/// Per-market Pyth feed & OI tracker (`seeds = [b"market", &[market_id]]`, size = `73` bytes).
#[account]
#[derive(InitSpace)]
pub struct Market {
    pub market_id: u8,
    pub symbol: [u8; 8],
    pub pyth_feed_id: [u8; 32],
    pub max_leverage: u16,
    pub total_long_oi_usdc: u64,
    pub total_short_oi_usdc: u64,
    pub active_positions: u32,
    pub enabled: bool,
    pub bump: u8,
}

/// Persistent per-(owner, market_id) isolated bet + miner (`seeds = [b"position", owner, &[market_id]]`).
/// Size = `222` bytes (`8 + 214`).
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub market_id: u8,
    pub is_open: bool,
    pub is_long: bool,
    pub leverage: u16,
    pub margin_usdc: u64,
    pub net_margin_usdc: u64,
    pub notional_usdc: u64,
    pub max_payout_usdc: u64,
    pub entry_price_e8: u64,
    pub liq_price_e8: u64,
    pub mining_weight: u128,
    pub opened_slot: u64,
    pub opened_ts: i64,
    pub emission_debt: u128,
    pub ml_unminted_debt: u128,
    pub ml_vault_debt: u128,
    pub round_pending_mint_salt: u64,
    pub round_pending_vault_salt: u64,
    pub unclaimed_mint_salt: u64,
    pub unclaimed_vault_salt: u64,
    pub total_claimed_salt: u64,
    pub total_forfeited_salt: u64,
    pub bump: u8,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_sizes_match_client_decoders() {
        assert_eq!(8 + GlobalConfig::INIT_SPACE, 622);
        assert_eq!(8 + Market::INIT_SPACE, 73);
        assert_eq!(8 + Position::INIT_SPACE, 222);
    }
}
