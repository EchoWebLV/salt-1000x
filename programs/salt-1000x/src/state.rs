use anchor_lang::prelude::*;

/// Protocol singleton (`seeds = [b"config"]`).
///
/// Account size = `8 + GlobalConfig::INIT_SPACE = 622` bytes.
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

/// Discrete 1-minute ORE-style mining block (`seeds = [b"round", &round_id.to_le_bytes()]`, size = `110` bytes).
///
/// Offsets:
/// - `8..16`    `round_id` (`u64`)
/// - `16..24`   `start_slot` (`u64`)
/// - `24..32`   `end_slot` (`u64`)
/// - `32..48`   `total_weight` (`u128`)
/// - `48..64`   `long_weight` (`u128`)
/// - `64..80`   `short_weight` (`u128`)
/// - `80..84`   `miners_count` (`u32`)
/// - `84..92`   `salt_reward` (`u64`)
/// - `92..100`  `ml_unminted_payout` (`u64`)
/// - `100..108` `ml_vault_payout` (`u64`)
/// - `108`      `settled` (`bool`)
/// - `109`      `bump` (`u8`)
#[account]
#[derive(InitSpace)]
pub struct Round {
    pub round_id: u64,
    pub start_slot: u64,
    pub end_slot: u64,
    pub total_weight: u128,
    pub long_weight: u128,
    pub short_weight: u128,
    pub miners_count: u32,
    pub salt_reward: u64,
    pub ml_unminted_payout: u64,
    pub ml_vault_payout: u64,
    pub settled: bool,
    pub bump: u8,
}

/// Persistent per-(owner, market_id) isolated bet + 1-round miner (`seeds = [b"position", owner, &[market_id]]`).
/// Size = `222` bytes (`8 + 214`). Offsets `125..173` store discrete round participation & anti-spam guards.
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,                    // 8..40
    pub market_id: u8,                    // 40
    pub is_open: bool,                    // 41
    pub is_long: bool,                    // 42
    pub leverage: u16,                    // 43..45
    pub margin_usdc: u64,                 // 45..53
    pub net_margin_usdc: u64,             // 53..61
    pub notional_usdc: u64,               // 61..69
    pub max_payout_usdc: u64,             // 69..77
    pub entry_price_e8: u64,              // 77..85
    pub liq_price_e8: u64,                // 85..93
    pub mining_weight: u128,              // 93..109
    pub opened_slot: u64,                 // 109..117
    pub opened_ts: i64,                   // 117..125
    pub pending_round_weight: u128,       // 125..141
    pub pending_round_id: u64,            // 141..149
    pub pending_round_forfeit_bps: u64,   // 149..157
    pub last_settled_round_id: u64,       // 157..165
    pub reserved_round_u64: u64,          // 165..173
    pub round_pending_mint_salt: u64,     // 173..181
    pub round_pending_vault_salt: u64,    // 181..189
    pub unclaimed_mint_salt: u64,         // 189..197
    pub unclaimed_vault_salt: u64,        // 197..205
    pub total_claimed_salt: u64,          // 205..213
    pub total_forfeited_salt: u64,        // 213..221
    pub bump: u8,                         // 221
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_sizes_match_client_decoders() {
        assert_eq!(8 + GlobalConfig::INIT_SPACE, 622);
        assert_eq!(8 + Market::INIT_SPACE, 73);
        assert_eq!(8 + Position::INIT_SPACE, 222);
        assert_eq!(8 + Round::INIT_SPACE, 110);
    }
}
