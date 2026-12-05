use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    pubkey,
    sysvar::slot_hashes::ID as SLOT_HASHES_SYSVAR_ID,
};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

pub mod error;
pub mod math;
pub mod pyth;
pub mod state;

use error::SaltError;
use math::{
    compute_liquidation_price_e8, compute_pnl_usdc, effective_mining_weight, is_liquidatable,
    is_motherlode_hit, minority_oi_multiplier_bps, BPS_DENOM, MAX_SAFE_OI_BOOST_BPS,
};
use pyth::read_pyth_price_e8;
use state::{GlobalConfig, Market, Position, Round};

declare_id!("8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd");

pub const CONFIG_SEED: &[u8] = b"config";
pub const LP_VAULT_SEED: &[u8] = b"lp_vault";
pub const FEE_VAULT_SEED: &[u8] = b"fee_vault";
pub const MARKET_SEED: &[u8] = b"market";
pub const POSITION_SEED: &[u8] = b"position";
pub const ROUND_SEED: &[u8] = b"round";

/// Fixed `$SALT` emitted per discrete 1-minute (150-slot) ORE block (6 decimals).
pub const BLOCK_REWARD_SALT: u64 = 1_000_000;

pub const METAPLEX_METADATA_PROGRAM_ID: Pubkey =
    pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

#[event]
pub struct MotherlodeHit {
    pub round: u64,
    pub slot: u64,
    pub unminted_salt: u64,
    pub vault_salt: u64,
    pub total_salt: u64,
    pub active_weight: u128,
    pub hit_number: u64,
}

#[event]
pub struct PositionSettled {
    pub owner: Pubkey,
    pub market_id: u8,
    pub is_long: bool,
    pub is_liquidation: bool,
    pub margin_usdc: u64,
    pub leverage: u16,
    pub entry_price_e8: u64,
    pub exit_price_e8: u64,
    pub pnl_usdc: i64,
    pub payout_usdc: u64,
    pub vested_salt: u64,
    pub forfeited_salt: u64,
}

#[program]
pub mod salt_1000x {
    use super::*;

    /// Initializes GlobalConfig, USDC LP & fee vaults, `$SALT` mint (authority = config),
    /// and the Motherlode `$SALT` vault ATA.
    pub fn initialize(ctx: Context<Initialize>, ops_treasury: Pubkey) -> Result<()> {
        require!(
            ops_treasury != Pubkey::default(),
            SaltError::InvalidConfigParam
        );

        let clock = Clock::get()?;
        let cfg = &mut ctx.accounts.config;
        cfg.admin = ctx.accounts.admin.key();
        cfg.pending_admin = Pubkey::default();
        cfg.ops_treasury = ops_treasury;
        cfg.usdc_mint = ctx.accounts.usdc_mint.key();
        cfg.lp_vault = ctx.accounts.lp_vault.key();
        cfg.fee_vault = ctx.accounts.fee_vault.key();
        cfg.salt_mint = ctx.accounts.salt_mint.key();
        cfg.motherlode_vault = ctx.accounts.motherlode_vault.key();

        cfg.max_supply = 3_000_000_000_000; // 3,000,000 $SALT (6 decimals)
        cfg.emission_per_slot = 6_667; // Reference rate (~1.0 SALT/150 slots)
        cfg.round_slots = 150; // ~1m discrete ORE block
        cfg.jackpot_odds_denom = 250; // 1-in-250 chance per round
        cfg.min_hold_slots = 150;
        cfg.early_close_forfeit_bps = 5_000; // 50% forfeit if closed before round end
        cfg.max_oi_boost_bps = MAX_SAFE_OI_BOOST_BPS; // 1.5x minority OI cap
        cfg.open_fee_margin_bps = 200; // 2% of margin on open -> fee_vault
        cfg.profit_fee_bps = 1_000; // 10% of winning PnL -> fee_vault
        cfg.liq_fee_bps = 2_000; // 20% of liquidated margin -> fee_vault
        cfg.liq_bounty_bps = 500; // 5% of liquidated margin -> liquidator
        cfg.min_margin_usdc = 1_000_000; // $1.00 USDC
        cfg.max_margin_usdc = 50_000_000; // $50.00 USDC
        cfg.min_leverage = 500;
        cfg.max_leverage = 1_000;
        cfg.max_profit_mult_bps = 100_000; // 10x margin profit cap
        cfg.max_price_age_secs = 180;
        cfg.default_burn_bps = 5_000; // 50% buyback burned forever
        cfg.default_ops_bps = 1_000; // 10% ops; 40% -> Motherlode vault
        cfg.motherlode_per_round = 200_000; // +0.2 SALT added to Motherlode every active 1m round
        cfg.refining_fee_bps = 1_000; // 10% ORE v3 refining fee on claim -> Motherlode

        cfg.lp_liquidity_usdc = 0;
        cfg.locked_payout_usdc = 0;

        cfg.last_emission_slot = clock.slot;
        cfg.last_rolled_round = clock.slot / cfg.round_slots;
        cfg.last_jackpot_slot = 0;
        cfg.last_jackpot_amount = 0;
        cfg.motherlode_hits = 0;

        cfg.total_allocated_salt = 0;
        cfg.total_minted_salt = 0;
        cfg.total_burned_salt = 0;
        cfg.total_ops_salt = 0;
        cfg.motherlode_unminted_salt = 0;
        cfg.motherlode_vault_salt = 0;

        cfg.total_active_weight = 0;
        cfg.acc_emission_per_weight = 0;
        cfg.acc_ml_unminted_per_weight = 0;
        cfg.acc_ml_vault_per_weight = 0;

        cfg.total_volume_usdc = 0;
        cfg.total_trades = 0;
        cfg.total_liquidations = 0;

        cfg.paused = false;
        cfg.bump = ctx.bumps.config;
        Ok(())
    }

    /// Initializes a Pyth-powered perpetual market (e.g., SOL=0, BTC=1, ETH=2).
    pub fn init_market(
        ctx: Context<InitMarket>,
        market_id: u8,
        symbol: [u8; 8],
        pyth_feed_id: [u8; 32],
        max_leverage: u16,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(
            max_leverage >= cfg.min_leverage && max_leverage <= cfg.max_leverage,
            SaltError::InvalidConfigParam
        );

        let market = &mut ctx.accounts.market;
        market.market_id = market_id;
        market.symbol = symbol;
        market.pyth_feed_id = pyth_feed_id;
        market.max_leverage = max_leverage;
        market.total_long_oi_usdc = 0;
        market.total_short_oi_usdc = 0;
        market.active_positions = 0;
        market.enabled = true;
        market.bump = ctx.bumps.market;
        Ok(())
    }

    /// Seeds USDC into the counter-party LP vault (permissionless so anyone can fund LP).
    pub fn deposit_lp(ctx: Context<DepositLp>, amount_usdc: u64) -> Result<()> {
        require!(amount_usdc > 0, SaltError::InvalidMargin);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.depositor_usdc_ata.to_account_info(),
                    to: ctx.accounts.lp_vault.to_account_info(),
                    authority: ctx.accounts.depositor.to_account_info(),
                },
            ),
            amount_usdc,
        )?;
        let cfg = &mut ctx.accounts.config;
        cfg.lp_liquidity_usdc = cfg
            .lp_liquidity_usdc
            .checked_add(amount_usdc)
            .ok_or(SaltError::MathOverflow)?;
        Ok(())
    }

    /// Withdraws unlocked USDC from the LP vault (admin-only).
    pub fn withdraw_lp(ctx: Context<WithdrawLp>, amount_usdc: u64) -> Result<()> {
        require!(amount_usdc > 0, SaltError::InvalidMargin);
        let cfg = &mut ctx.accounts.config;
        let available = cfg
            .lp_liquidity_usdc
            .saturating_sub(cfg.locked_payout_usdc);
        require!(amount_usdc <= available, SaltError::InsufficientLpLiquidity);
        cfg.lp_liquidity_usdc = cfg.lp_liquidity_usdc.saturating_sub(amount_usdc);

        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[cfg.bump]]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.lp_vault.to_account_info(),
                    to: ctx.accounts.admin_usdc_ata.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer_seeds,
            ),
            amount_usdc,
        )?;
        Ok(())
    }

    /// Opens an isolated 500x–1000x Pyth-oracle position competing in the current 1-minute `$SALT` block.
    /// Anti-spam: strictly at most 1 entry per wallet per market per discrete 1-minute round.
    pub fn open_position(
        ctx: Context<OpenPosition>,
        market_id: u8,
        round_id: u64,
        is_long: bool,
        margin_usdc: u64,
        leverage: u16,
    ) -> Result<()> {
        let clock = Clock::get()?;
        let cfg = &mut ctx.accounts.config;
        let market = &mut ctx.accounts.market;
        let pos = &mut ctx.accounts.position;
        let round = &mut ctx.accounts.round;

        require!(!cfg.paused, SaltError::ProtocolPaused);
        require!(market.enabled, SaltError::MarketDisabled);
        require!(!pos.is_open, SaltError::PositionAlreadyOpen);
        require!(
            margin_usdc >= cfg.min_margin_usdc && margin_usdc <= cfg.max_margin_usdc,
            SaltError::InvalidMargin
        );
        require!(
            leverage >= cfg.min_leverage
                && leverage <= market.max_leverage
                && leverage <= cfg.max_leverage,
            SaltError::InvalidLeverage
        );

        let round_slots = cfg.round_slots.max(1);
        let expected_round = clock.slot / round_slots;
        require!(round_id == expected_round, SaltError::InvalidRound);

        // Anti-spam: max 1 entry per wallet per market per round; prior round must settle first.
        require!(
            pos.pending_round_id != round_id && pos.last_settled_round_id != round_id,
            SaltError::AlreadyEnteredRound
        );
        require!(pos.pending_round_weight == 0, SaltError::UnsettledRoundPending);

        if round.end_slot == 0 {
            round.round_id = round_id;
            round.start_slot = round_id.saturating_mul(round_slots);
            round.end_slot = round.start_slot.saturating_add(round_slots);
            round.bump = ctx.bumps.round;
        }
        require!(round.round_id == round_id, SaltError::InvalidRound);
        require!(
            !round.settled && clock.slot < round.end_slot,
            SaltError::RoundAlreadySettled
        );

        let entry_price_e8 = read_pyth_price_e8(
            &ctx.accounts.pyth_price_update.to_account_info(),
            &market.pyth_feed_id,
            clock.unix_timestamp,
            cfg.max_price_age_secs,
        )?;

        let open_fee = scale_u64(margin_usdc, cfg.open_fee_margin_bps, BPS_DENOM as u64);
        let net_margin_usdc = margin_usdc.saturating_sub(open_fee);
        require!(net_margin_usdc > 0, SaltError::InvalidMargin);

        let notional_usdc = u64::try_from(
            (net_margin_usdc as u128)
                .checked_mul(leverage as u128)
                .ok_or(SaltError::MathOverflow)?,
        )
        .map_err(|_| error!(SaltError::MathOverflow))?;

        let max_profit_usdc = scale_u64(
            net_margin_usdc,
            cfg.max_profit_mult_bps,
            BPS_DENOM as u64,
        );
        let max_payout_usdc = net_margin_usdc
            .checked_add(max_profit_usdc)
            .ok_or(SaltError::MathOverflow)?;

        let free_lp = cfg
            .lp_liquidity_usdc
            .saturating_sub(cfg.locked_payout_usdc);
        require!(max_payout_usdc <= free_lp, SaltError::InsufficientLpLiquidity);

        if open_fee > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.owner_usdc_ata.to_account_info(),
                        to: ctx.accounts.fee_vault.to_account_info(),
                        authority: ctx.accounts.owner.to_account_info(),
                    },
                ),
                open_fee,
            )?;
        }

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.owner_usdc_ata.to_account_info(),
                    to: ctx.accounts.lp_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            net_margin_usdc,
        )?;

        cfg.lp_liquidity_usdc = cfg
            .lp_liquidity_usdc
            .checked_add(net_margin_usdc)
            .ok_or(SaltError::MathOverflow)?;
        cfg.locked_payout_usdc = cfg
            .locked_payout_usdc
            .checked_add(max_payout_usdc)
            .ok_or(SaltError::MathOverflow)?;

        let oi_mult = minority_oi_multiplier_bps(
            is_long,
            market.total_long_oi_usdc,
            market.total_short_oi_usdc,
            cfg.max_oi_boost_bps,
        );
        let weight = effective_mining_weight(notional_usdc, leverage, oi_mult);
        let liq_price_e8 = compute_liquidation_price_e8(entry_price_e8, is_long, leverage);

        if is_long {
            market.total_long_oi_usdc = market
                .total_long_oi_usdc
                .saturating_add(notional_usdc);
        } else {
            market.total_short_oi_usdc = market
                .total_short_oi_usdc
                .saturating_add(notional_usdc);
        }
        market.active_positions = market.active_positions.saturating_add(1);

        cfg.total_active_weight = cfg.total_active_weight.saturating_add(weight);
        cfg.total_volume_usdc = cfg
            .total_volume_usdc
            .saturating_add(notional_usdc as u128);
        cfg.total_trades = cfg.total_trades.saturating_add(1);

        round.total_weight = round.total_weight.saturating_add(weight);
        if is_long {
            round.long_weight = round.long_weight.saturating_add(weight);
        } else {
            round.short_weight = round.short_weight.saturating_add(weight);
        }
        round.miners_count = round.miners_count.saturating_add(1);

        if pos.owner == Pubkey::default() {
            pos.owner = ctx.accounts.owner.key();
            pos.market_id = market_id;
            pos.bump = ctx.bumps.position;
        }
        pos.is_open = true;
        pos.is_long = is_long;
        pos.leverage = leverage;
        pos.margin_usdc = margin_usdc;
        pos.net_margin_usdc = net_margin_usdc;
        pos.notional_usdc = notional_usdc;
        pos.max_payout_usdc = max_payout_usdc;
        pos.entry_price_e8 = entry_price_e8;
        pos.liq_price_e8 = liq_price_e8;
        pos.mining_weight = weight;
        pos.opened_slot = clock.slot;
        pos.opened_ts = clock.unix_timestamp;
        pos.pending_round_weight = weight;
        pos.pending_round_id = round_id;
        pos.pending_round_forfeit_bps = 0;
        pos.round_pending_mint_salt = 0;
        pos.round_pending_vault_salt = 0;

        Ok(())
    }

    /// Closes an open isolated position at current Pyth oracle price.
    /// Closing manually before the entered round ends forfeits 50% of that block's `$SALT` to Motherlode;
    /// hitting bust keeps 100%.
    pub fn close_position(ctx: Context<ClosePosition>, market_id: u8) -> Result<()> {
        let clock = Clock::get()?;
        let cfg = &mut ctx.accounts.config;
        let market = &mut ctx.accounts.market;
        let pos = &mut ctx.accounts.position;

        require!(!cfg.paused, SaltError::ProtocolPaused);
        require!(pos.is_open, SaltError::PositionNotOpen);

        let exit_price_e8 = read_pyth_price_e8(
            &ctx.accounts.pyth_price_update.to_account_info(),
            &market.pyth_feed_id,
            clock.unix_timestamp,
            cfg.max_price_age_secs,
        )?;

        let max_profit_usdc = pos.max_payout_usdc.saturating_sub(pos.net_margin_usdc);
        let is_liq = is_liquidatable(exit_price_e8, pos.liq_price_e8, pos.is_long);

        release_active_trade_stats(cfg, market, pos);

        let (pnl_usdc, owner_payout, fee_payout) = if is_liq {
            cfg.total_liquidations = cfg.total_liquidations.saturating_add(1);
            pos.pending_round_forfeit_bps = 0;
            let liq_fee = scale_u64(pos.net_margin_usdc, cfg.liq_fee_bps, BPS_DENOM as u64)
                .min(pos.net_margin_usdc);
            (-(pos.net_margin_usdc as i64), 0u64, liq_fee)
        } else {
            let round_slots = cfg.round_slots.max(1);
            let round_end = pos
                .pending_round_id
                .saturating_add(1)
                .saturating_mul(round_slots);
            if pos.pending_round_id > 0 && pos.pending_round_weight > 0 && clock.slot < round_end {
                pos.pending_round_forfeit_bps = cfg.early_close_forfeit_bps;
            } else {
                pos.pending_round_forfeit_bps = 0;
            }

            let pnl = compute_pnl_usdc(
                pos.entry_price_e8,
                exit_price_e8,
                pos.notional_usdc,
                pos.is_long,
                pos.net_margin_usdc,
                max_profit_usdc,
            );
            let profit_fee = if pnl > 0 {
                scale_u64(pnl as u64, cfg.profit_fee_bps, BPS_DENOM as u64)
            } else {
                0
            };
            let gross_payout = if pnl >= 0 {
                pos.net_margin_usdc.saturating_add(pnl as u64)
            } else {
                pos.net_margin_usdc.saturating_sub(pnl.unsigned_abs())
            };
            let user_out = gross_payout.saturating_sub(profit_fee);
            (pnl, user_out, profit_fee)
        };

        cfg.locked_payout_usdc = cfg.locked_payout_usdc.saturating_sub(pos.max_payout_usdc);
        let total_out = owner_payout.saturating_add(fee_payout);
        cfg.lp_liquidity_usdc = cfg.lp_liquidity_usdc.saturating_sub(total_out);

        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[cfg.bump]]];

        if owner_payout > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.lp_vault.to_account_info(),
                        to: ctx.accounts.owner_usdc_ata.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                owner_payout,
            )?;
        }

        if fee_payout > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.lp_vault.to_account_info(),
                        to: ctx.accounts.fee_vault.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                fee_payout,
            )?;
        }

        emit!(PositionSettled {
            owner: pos.owner,
            market_id,
            is_long: pos.is_long,
            is_liquidation: is_liq,
            margin_usdc: pos.margin_usdc,
            leverage: pos.leverage,
            entry_price_e8: pos.entry_price_e8,
            exit_price_e8,
            pnl_usdc,
            payout_usdc: owner_payout,
            vested_salt: 0,
            forfeited_salt: 0,
        });

        clear_open_trade_fields(pos);
        Ok(())
    }

    /// Permissionless liquidation when Pyth oracle crosses `pos.liq_price_e8`.
    /// Liquidated traders keep 100% of their 1-minute block `$SALT`; liquidator earns `liq_bounty_bps`.
    pub fn liquidate(ctx: Context<Liquidate>, market_id: u8) -> Result<()> {
        let clock = Clock::get()?;
        let cfg = &mut ctx.accounts.config;
        let market = &mut ctx.accounts.market;
        let pos = &mut ctx.accounts.position;

        require!(!cfg.paused, SaltError::ProtocolPaused);
        require!(pos.is_open, SaltError::PositionNotOpen);

        let mark_e8 = read_pyth_price_e8(
            &ctx.accounts.pyth_price_update.to_account_info(),
            &market.pyth_feed_id,
            clock.unix_timestamp,
            cfg.max_price_age_secs,
        )?;
        require!(
            is_liquidatable(mark_e8, pos.liq_price_e8, pos.is_long),
            SaltError::PositionNotLiquidatable
        );

        release_active_trade_stats(cfg, market, pos);
        pos.pending_round_forfeit_bps = 0; // Rekt insurance: keep 100% of block share
        cfg.total_liquidations = cfg.total_liquidations.saturating_add(1);

        let bounty = scale_u64(pos.net_margin_usdc, cfg.liq_bounty_bps, BPS_DENOM as u64);
        let liq_fee = scale_u64(pos.net_margin_usdc, cfg.liq_fee_bps, BPS_DENOM as u64);
        let total_out = bounty.saturating_add(liq_fee).min(pos.net_margin_usdc);
        let bounty_out = bounty.min(total_out);
        let fee_out = total_out.saturating_sub(bounty_out);

        cfg.locked_payout_usdc = cfg.locked_payout_usdc.saturating_sub(pos.max_payout_usdc);
        cfg.lp_liquidity_usdc = cfg.lp_liquidity_usdc.saturating_sub(total_out);

        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[cfg.bump]]];

        if bounty_out > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.lp_vault.to_account_info(),
                        to: ctx.accounts.liquidator_usdc_ata.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                bounty_out,
            )?;
        }

        if fee_out > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.lp_vault.to_account_info(),
                        to: ctx.accounts.fee_vault.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                fee_out,
            )?;
        }

        emit!(PositionSettled {
            owner: pos.owner,
            market_id,
            is_long: pos.is_long,
            is_liquidation: true,
            margin_usdc: pos.margin_usdc,
            leverage: pos.leverage,
            entry_price_e8: pos.entry_price_e8,
            exit_price_e8: mark_e8,
            pnl_usdc: -(pos.net_margin_usdc as i64),
            payout_usdc: 0,
            vested_salt: 0,
            forfeited_salt: 0,
        });

        clear_open_trade_fields(pos);
        Ok(())
    }

    /// Permissionlessly finalizes a finished 1-minute round block, allocating 1.0 `$SALT` + Motherlode roll.
    pub fn settle_round(ctx: Context<SettleRound>, round_id: u64) -> Result<()> {
        let clock = Clock::get()?;
        let cfg = &mut ctx.accounts.config;
        let round = &mut ctx.accounts.round;

        require!(!cfg.paused, SaltError::ProtocolPaused);
        require!(round.round_id == round_id, SaltError::InvalidRound);

        let slot_hash = read_latest_slot_hash(&ctx.accounts.slot_hashes_sysvar)?;
        finalize_round(cfg, round, clock.slot, &slot_hash)
    }

    /// Permissionlessly credits a fighter's pro-rata slice of a finished 1-minute `$SALT` block into `unclaimed_*`.
    pub fn settle_miner_round(
        ctx: Context<SettleMinerRound>,
        _market_id: u8,
        round_id: u64,
    ) -> Result<()> {
        let clock = Clock::get()?;
        let cfg = &mut ctx.accounts.config;
        let round = &mut ctx.accounts.round;
        let pos = &mut ctx.accounts.position;

        require!(!cfg.paused, SaltError::ProtocolPaused);
        require!(round.round_id == round_id, SaltError::InvalidRound);
        require!(
            pos.pending_round_id == round_id && pos.pending_round_weight > 0,
            SaltError::NothingToClaim
        );

        if !round.settled {
            let slot_hash = read_latest_slot_hash(&ctx.accounts.slot_hashes_sysvar)?;
            finalize_round(cfg, round, clock.slot, &slot_hash)?;
        }

        if round.total_weight > 0 {
            let mint_pool = round.salt_reward.saturating_add(round.ml_unminted_payout);
            let mint_gross = u64::try_from(
                pos.pending_round_weight.saturating_mul(mint_pool as u128) / round.total_weight,
            )
            .unwrap_or(u64::MAX);
            let vault_gross = u64::try_from(
                pos.pending_round_weight
                    .saturating_mul(round.ml_vault_payout as u128)
                    / round.total_weight,
            )
            .unwrap_or(u64::MAX);

            let forfeit_m = scale_u64(
                mint_gross,
                pos.pending_round_forfeit_bps,
                BPS_DENOM as u64,
            );
            let vest_m = mint_gross.saturating_sub(forfeit_m);
            let forfeit_v = scale_u64(
                vault_gross,
                pos.pending_round_forfeit_bps,
                BPS_DENOM as u64,
            );
            let vest_v = vault_gross.saturating_sub(forfeit_v);

            pos.unclaimed_mint_salt = pos.unclaimed_mint_salt.saturating_add(vest_m);
            pos.unclaimed_vault_salt = pos.unclaimed_vault_salt.saturating_add(vest_v);
            pos.total_forfeited_salt = pos
                .total_forfeited_salt
                .saturating_add(forfeit_m)
                .saturating_add(forfeit_v);

            cfg.motherlode_unminted_salt =
                cfg.motherlode_unminted_salt.saturating_add(forfeit_m);
            cfg.motherlode_vault_salt = cfg.motherlode_vault_salt.saturating_add(forfeit_v);
        }

        pos.pending_round_weight = 0;
        pos.pending_round_id = 0;
        pos.pending_round_forfeit_bps = 0;
        pos.last_settled_round_id = round_id;
        Ok(())
    }

    /// Mints settled `$SALT` + transfers Motherlode vault rewards to the trader's ATA (-10% refining tax -> Motherlode).
    pub fn claim_salt(ctx: Context<ClaimSalt>, _market_id: u8) -> Result<()> {
        let cfg = &mut ctx.accounts.config;
        let pos = &mut ctx.accounts.position;

        require!(!cfg.paused, SaltError::ProtocolPaused);

        let mint_payout = pos.unclaimed_mint_salt;
        let vault_payout = pos
            .unclaimed_vault_salt
            .min(ctx.accounts.motherlode_vault.amount);
        let gross_total = mint_payout
            .checked_add(vault_payout)
            .ok_or(SaltError::MathOverflow)?;
        require!(gross_total > 0, SaltError::NothingToClaim);

        // ORE v3 10% refining fee on claim -> redirected into Motherlode
        let mint_fee = scale_u64(mint_payout, cfg.refining_fee_bps, BPS_DENOM as u64);
        let mint_net = mint_payout.saturating_sub(mint_fee);
        let vault_fee = scale_u64(vault_payout, cfg.refining_fee_bps, BPS_DENOM as u64);
        let vault_net = vault_payout.saturating_sub(vault_fee);
        let net_total = mint_net
            .checked_add(vault_net)
            .ok_or(SaltError::MathOverflow)?;
        require!(net_total > 0, SaltError::NothingToClaim);

        let next_minted = cfg
            .total_minted_salt
            .checked_add(mint_net)
            .ok_or(SaltError::MathOverflow)?;
        require!(next_minted <= cfg.max_supply, SaltError::SupplyCapReached);

        pos.unclaimed_mint_salt = 0;
        pos.unclaimed_vault_salt = pos.unclaimed_vault_salt.saturating_sub(vault_payout);
        pos.total_claimed_salt = pos.total_claimed_salt.saturating_add(net_total);
        cfg.total_minted_salt = next_minted;
        cfg.motherlode_unminted_salt = cfg.motherlode_unminted_salt.saturating_add(mint_fee);
        cfg.motherlode_vault_salt = cfg.motherlode_vault_salt.saturating_add(vault_fee);

        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[cfg.bump]]];

        if mint_net > 0 {
            token::mint_to(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    MintTo {
                        mint: ctx.accounts.salt_mint.to_account_info(),
                        to: ctx.accounts.owner_salt_ata.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                mint_net,
            )?;
        }

        if vault_net > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.motherlode_vault.to_account_info(),
                        to: ctx.accounts.owner_salt_ata.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    signer_seeds,
                ),
                vault_net,
            )?;
        }

        Ok(())
    }

    /// Permissionless buyback sink: splits purchased `$SALT` 50% burn / 40% Motherlode / 10% ops.
    pub fn deposit_buyback(
        ctx: Context<DepositBuyback>,
        amount_salt: u64,
        burn_bps_override: Option<u64>,
        ops_bps_override: Option<u64>,
    ) -> Result<()> {
        require!(amount_salt > 0, SaltError::InvalidBuybackAmount);
        let cfg = &mut ctx.accounts.config;
        require!(!cfg.paused, SaltError::ProtocolPaused);

        let burn_bps = burn_bps_override.unwrap_or(cfg.default_burn_bps);
        let ops_bps = ops_bps_override.unwrap_or(cfg.default_ops_bps);
        require!(
            burn_bps.saturating_add(ops_bps) <= BPS_DENOM as u64,
            SaltError::InvalidConfigParam
        );

        let burn_amt = scale_u64(amount_salt, burn_bps, BPS_DENOM as u64);
        let ops_amt = scale_u64(amount_salt, ops_bps, BPS_DENOM as u64);
        let vault_amt = amount_salt
            .saturating_sub(burn_amt)
            .saturating_sub(ops_amt);

        if burn_amt > 0 {
            token::burn(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Burn {
                        mint: ctx.accounts.salt_mint.to_account_info(),
                        from: ctx.accounts.payer_salt_ata.to_account_info(),
                        authority: ctx.accounts.payer.to_account_info(),
                    },
                ),
                burn_amt,
            )?;
            cfg.total_burned_salt = cfg.total_burned_salt.saturating_add(burn_amt);
        }

        if ops_amt > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.payer_salt_ata.to_account_info(),
                        to: ctx.accounts.ops_salt_ata.to_account_info(),
                        authority: ctx.accounts.payer.to_account_info(),
                    },
                ),
                ops_amt,
            )?;
            cfg.total_ops_salt = cfg.total_ops_salt.saturating_add(ops_amt);
        }

        if vault_amt > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.payer_salt_ata.to_account_info(),
                        to: ctx.accounts.motherlode_vault.to_account_info(),
                        authority: ctx.accounts.payer.to_account_info(),
                    },
                ),
                vault_amt,
            )?;
            cfg.motherlode_vault_salt = cfg.motherlode_vault_salt.saturating_add(vault_amt);
        }

        Ok(())
    }

    /// Withdraws accumulated trading fees from `fee_vault` for Jupiter -> `$SALT` buybacks.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount_usdc: u64) -> Result<()> {
        require!(amount_usdc > 0, SaltError::InvalidMargin);
        let cfg = &ctx.accounts.config;
        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[cfg.bump]]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.fee_vault.to_account_info(),
                    to: ctx.accounts.ops_usdc_ata.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer_seeds,
            ),
            amount_usdc,
        )?;
        Ok(())
    }

    pub fn create_salt_metadata(
        ctx: Context<CreateSaltMetadata>,
        name: String,
        symbol: String,
        uri: String,
        is_mutable: bool,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        let data = encode_create_metadata_v3_data(&name, &symbol, &uri, is_mutable);
        let ix = Instruction {
            program_id: METAPLEX_METADATA_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.metadata.key(), false),
                AccountMeta::new_readonly(ctx.accounts.salt_mint.key(), false),
                AccountMeta::new_readonly(cfg.key(), true),
                AccountMeta::new(ctx.accounts.admin.key(), true),
                AccountMeta::new_readonly(ctx.accounts.admin.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
                AccountMeta::new_readonly(ctx.accounts.rent.key(), false),
            ],
            data,
        };
        let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[cfg.bump]]];
        invoke_signed(
            &ix,
            &[
                ctx.accounts.metadata.to_account_info(),
                ctx.accounts.salt_mint.to_account_info(),
                ctx.accounts.config.to_account_info(),
                ctx.accounts.admin.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
                ctx.accounts.rent.to_account_info(),
                ctx.accounts.token_metadata_program.to_account_info(),
            ],
            signer_seeds,
        )?;
        Ok(())
    }

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn update_config(
        ctx: Context<AdminOnly>,
        min_margin_usdc: Option<u64>,
        max_margin_usdc: Option<u64>,
        max_profit_mult_bps: Option<u64>,
        max_price_age_secs: Option<u64>,
        ops_treasury: Option<Pubkey>,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.config;
        if let Some(v) = min_margin_usdc {
            require!(v > 0, SaltError::InvalidConfigParam);
            cfg.min_margin_usdc = v;
        }
        if let Some(v) = max_margin_usdc {
            require!(v >= cfg.min_margin_usdc, SaltError::InvalidConfigParam);
            cfg.max_margin_usdc = v;
        }
        if let Some(v) = max_profit_mult_bps {
            require!(v >= BPS_DENOM as u64, SaltError::InvalidConfigParam);
            cfg.max_profit_mult_bps = v;
        }
        if let Some(v) = max_price_age_secs {
            require!(v >= 5, SaltError::InvalidConfigParam);
            cfg.max_price_age_secs = v;
        }
        if let Some(v) = ops_treasury {
            require!(v != Pubkey::default(), SaltError::InvalidConfigParam);
            cfg.ops_treasury = v;
        }
        Ok(())
    }

    pub fn set_leverage_bounds(
        ctx: Context<AdminOnly>,
        min_leverage: u16,
        max_leverage: u16,
    ) -> Result<()> {
        require!(
            min_leverage >= 1 && min_leverage <= max_leverage && max_leverage <= 1_000,
            SaltError::InvalidConfigParam
        );
        let cfg = &mut ctx.accounts.config;
        cfg.min_leverage = min_leverage;
        cfg.max_leverage = max_leverage;
        Ok(())
    }

    pub fn update_market_leverage(
        ctx: Context<AdminMarket>,
        _market_id: u8,
        max_leverage: u16,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(
            max_leverage >= cfg.min_leverage && max_leverage <= cfg.max_leverage,
            SaltError::InvalidConfigParam
        );
        ctx.accounts.market.max_leverage = max_leverage;
        Ok(())
    }

    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        require!(new_admin != Pubkey::default(), SaltError::InvalidConfigParam);
        ctx.accounts.config.pending_admin = new_admin;
        Ok(())
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let cfg = &mut ctx.accounts.config;
        cfg.admin = ctx.accounts.pending_admin.key();
        cfg.pending_admin = Pubkey::default();
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        init,
        payer = admin,
        seeds = [LP_VAULT_SEED],
        bump,
        token::mint = usdc_mint,
        token::authority = config,
    )]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = admin,
        seeds = [FEE_VAULT_SEED],
        bump,
        token::mint = usdc_mint,
        token::authority = config,
    )]
    pub fee_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = admin,
        mint::decimals = 6,
        mint::authority = config,
    )]
    pub salt_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        associated_token::mint = salt_mint,
        associated_token::authority = config,
    )]
    pub motherlode_vault: Box<Account<'info, TokenAccount>>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

#[derive(Accounts)]
#[instruction(market_id: u8)]
pub struct InitMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SaltError::Unauthorized
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        init,
        payer = admin,
        space = 8 + Market::INIT_SPACE,
        seeds = [MARKET_SEED, &[market_id]],
        bump
    )]
    pub market: Box<Account<'info, Market>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DepositLp<'info> {
    #[account(mut)]
    pub depositor: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = lp_vault @ SaltError::InvalidVault,
        has_one = usdc_mint @ SaltError::InvalidUsdcMint,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = depositor,
    )]
    pub depositor_usdc_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct WithdrawLp<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SaltError::Unauthorized,
        has_one = lp_vault @ SaltError::InvalidVault,
        has_one = usdc_mint @ SaltError::InvalidUsdcMint,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = admin,
    )]
    pub admin_usdc_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(market_id: u8, round_id: u64)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = usdc_mint @ SaltError::InvalidUsdcMint,
        has_one = lp_vault @ SaltError::InvalidVault,
        has_one = fee_vault @ SaltError::InvalidVault,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, &[market_id]],
        bump = market.bump
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, owner.key().as_ref(), &[market_id]],
        bump
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + Round::INIT_SPACE,
        seeds = [ROUND_SEED, &round_id.to_le_bytes()],
        bump
    )]
    pub round: Box<Account<'info, Round>>,
    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = owner,
    )]
    pub owner_usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: Verified in `read_pyth_price_e8`.
    pub pyth_price_update: UncheckedAccount<'info>,
    /// CHECK: Verified against Solana SlotHashes sysvar ID.
    #[account(address = SLOT_HASHES_SYSVAR_ID @ SaltError::InvalidSlotHashesSysvar)]
    pub slot_hashes_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(market_id: u8)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = usdc_mint @ SaltError::InvalidUsdcMint,
        has_one = lp_vault @ SaltError::InvalidVault,
        has_one = fee_vault @ SaltError::InvalidVault,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, &[market_id]],
        bump = market.bump
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, owner.key().as_ref(), &[market_id]],
        bump = position.bump,
        has_one = owner @ SaltError::Unauthorized
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = usdc_mint,
        associated_token::authority = owner,
    )]
    pub owner_usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: Verified in `read_pyth_price_e8`.
    pub pyth_price_update: UncheckedAccount<'info>,
    /// CHECK: Verified against Solana SlotHashes sysvar ID.
    #[account(address = SLOT_HASHES_SYSVAR_ID @ SaltError::InvalidSlotHashesSysvar)]
    pub slot_hashes_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

#[derive(Accounts)]
#[instruction(market_id: u8)]
pub struct Liquidate<'info> {
    #[account(mut)]
    pub liquidator: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = usdc_mint @ SaltError::InvalidUsdcMint,
        has_one = lp_vault @ SaltError::InvalidVault,
        has_one = fee_vault @ SaltError::InvalidVault,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, &[market_id]],
        bump = market.bump
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, position.owner.as_ref(), &[market_id]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        init_if_needed,
        payer = liquidator,
        associated_token::mint = usdc_mint,
        associated_token::authority = liquidator,
    )]
    pub liquidator_usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: Verified in `read_pyth_price_e8`.
    pub pyth_price_update: UncheckedAccount<'info>,
    /// CHECK: Verified against Solana SlotHashes sysvar ID.
    #[account(address = SLOT_HASHES_SYSVAR_ID @ SaltError::InvalidSlotHashesSysvar)]
    pub slot_hashes_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct SettleRound<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [ROUND_SEED, &round_id.to_le_bytes()],
        bump = round.bump
    )]
    pub round: Box<Account<'info, Round>>,
    /// CHECK: Verified against Solana SlotHashes sysvar ID.
    #[account(address = SLOT_HASHES_SYSVAR_ID @ SaltError::InvalidSlotHashesSysvar)]
    pub slot_hashes_sysvar: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(market_id: u8, round_id: u64)]
pub struct SettleMinerRound<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [ROUND_SEED, &round_id.to_le_bytes()],
        bump = round.bump
    )]
    pub round: Box<Account<'info, Round>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, position.owner.as_ref(), &[market_id]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: Verified against Solana SlotHashes sysvar ID.
    #[account(address = SLOT_HASHES_SYSVAR_ID @ SaltError::InvalidSlotHashesSysvar)]
    pub slot_hashes_sysvar: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(market_id: u8)]
pub struct ClaimSalt<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = salt_mint,
        has_one = motherlode_vault @ SaltError::InvalidVault,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, owner.key().as_ref(), &[market_id]],
        bump = position.bump,
        has_one = owner @ SaltError::Unauthorized
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(mut)]
    pub salt_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub motherlode_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = salt_mint,
        associated_token::authority = owner,
    )]
    pub owner_salt_ata: Box<Account<'info, TokenAccount>>,
    /// CHECK: Verified against Solana SlotHashes sysvar ID.
    #[account(address = SLOT_HASHES_SYSVAR_ID @ SaltError::InvalidSlotHashesSysvar)]
    pub slot_hashes_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

#[derive(Accounts)]
pub struct DepositBuyback<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = salt_mint,
        has_one = motherlode_vault @ SaltError::InvalidVault,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(mut)]
    pub salt_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub motherlode_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = salt_mint,
        token::authority = payer,
    )]
    pub payer_salt_ata: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = salt_mint,
        constraint = ops_salt_ata.owner == config.ops_treasury @ SaltError::InvalidOpsTreasury,
    )]
    pub ops_salt_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SaltError::Unauthorized,
        has_one = fee_vault @ SaltError::InvalidVault,
        has_one = usdc_mint @ SaltError::InvalidUsdcMint,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub fee_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = usdc_mint,
        constraint = ops_usdc_ata.owner == config.ops_treasury @ SaltError::InvalidOpsTreasury,
    )]
    pub ops_usdc_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CreateSaltMetadata<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SaltError::Unauthorized,
        has_one = salt_mint,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    pub salt_mint: Box<Account<'info, Mint>>,
    /// CHECK: Validated by Metaplex Token Metadata program during CPI.
    #[account(mut)]
    pub metadata: UncheckedAccount<'info>,
    /// CHECK: Verified against Metaplex Token Metadata program ID.
    #[account(address = METAPLEX_METADATA_PROGRAM_ID @ SaltError::InvalidMetadataProgram)]
    pub token_metadata_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SaltError::Unauthorized
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
}

#[derive(Accounts)]
#[instruction(market_id: u8)]
pub struct AdminMarket<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SaltError::Unauthorized
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, &[market_id]],
        bump = market.bump
    )]
    pub market: Box<Account<'info, Market>>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub pending_admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        constraint = config.pending_admin == pending_admin.key() @ SaltError::Unauthorized
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
}

fn encode_create_metadata_v3_data(
    name: &str,
    symbol: &str,
    uri: &str,
    is_mutable: bool,
) -> Vec<u8> {
    let mut data = Vec::with_capacity(64 + name.len() + symbol.len() + uri.len());
    data.push(33);
    for s in [name, symbol, uri] {
        let bytes = s.as_bytes();
        data.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        data.extend_from_slice(bytes);
    }
    data.extend_from_slice(&0u16.to_le_bytes());
    data.push(0);
    data.push(0);
    data.push(0);
    data.push(u8::from(is_mutable));
    data.push(0);
    data
}

pub(crate) fn read_latest_slot_hash(slot_hashes_info: &AccountInfo) -> Result<[u8; 32]> {
    let data = slot_hashes_info.try_borrow_data()?;
    require!(data.len() >= 48, SaltError::InvalidSlotHashesSysvar);
    let mut hash = [0u8; 32];
    hash.copy_from_slice(&data[16..48]);
    Ok(hash)
}

fn scale_u64(val: u64, num: u64, den: u64) -> u64 {
    if val == 0 || num == 0 || den == 0 {
        return 0;
    }
    ((val as u128).saturating_mul(num as u128) / (den as u128)) as u64
}

pub(crate) fn finalize_round(
    cfg: &mut GlobalConfig,
    round: &mut Round,
    current_slot: u64,
    slot_hash: &[u8; 32],
) -> Result<()> {
    require!(!round.settled, SaltError::RoundAlreadySettled);
    require!(current_slot >= round.end_slot, SaltError::RoundNotEnded);

    if round.total_weight > 0 {
        let cap_before_em = cfg.max_supply.saturating_sub(cfg.total_allocated_salt);
        let salt_reward = BLOCK_REWARD_SALT.min(cap_before_em);
        round.salt_reward = salt_reward;
        cfg.total_allocated_salt = cfg.total_allocated_salt.saturating_add(salt_reward);

        if cfg.motherlode_per_round > 0 {
            let cap_after_em = cfg.max_supply.saturating_sub(cfg.total_allocated_salt);
            let ml_add = cfg.motherlode_per_round.min(cap_after_em);
            if ml_add > 0 {
                cfg.motherlode_unminted_salt = cfg.motherlode_unminted_salt.saturating_add(ml_add);
                cfg.total_allocated_salt = cfg.total_allocated_salt.saturating_add(ml_add);
            }
        }

        if (cfg.motherlode_unminted_salt > 0 || cfg.motherlode_vault_salt > 0)
            && is_motherlode_hit(
                slot_hash,
                round.round_id,
                cfg.motherlode_hits,
                cfg.jackpot_odds_denom,
            )
        {
            let hit_unminted = cfg.motherlode_unminted_salt;
            let hit_vault = cfg.motherlode_vault_salt;
            let total_hit = hit_unminted.saturating_add(hit_vault);
            if total_hit > 0 {
                round.ml_unminted_payout = hit_unminted;
                round.ml_vault_payout = hit_vault;
                cfg.motherlode_unminted_salt = 0;
                cfg.motherlode_vault_salt = 0;
                cfg.motherlode_hits = cfg.motherlode_hits.saturating_add(1);
                cfg.last_jackpot_slot = current_slot;
                cfg.last_jackpot_amount = total_hit;
                emit!(MotherlodeHit {
                    round: round.round_id,
                    slot: current_slot,
                    unminted_salt: hit_unminted,
                    vault_salt: hit_vault,
                    total_salt: total_hit,
                    active_weight: round.total_weight,
                    hit_number: cfg.motherlode_hits,
                });
            }
        }
    }

    round.settled = true;
    cfg.last_rolled_round = cfg.last_rolled_round.max(round.round_id);
    Ok(())
}

fn release_active_trade_stats(cfg: &mut GlobalConfig, market: &mut Market, pos: &Position) {
    cfg.total_active_weight = cfg.total_active_weight.saturating_sub(pos.mining_weight);
    if pos.is_long {
        market.total_long_oi_usdc = market.total_long_oi_usdc.saturating_sub(pos.notional_usdc);
    } else {
        market.total_short_oi_usdc = market.total_short_oi_usdc.saturating_sub(pos.notional_usdc);
    }
    market.active_positions = market.active_positions.saturating_sub(1);
}

fn clear_open_trade_fields(pos: &mut Position) {
    pos.is_open = false;
    pos.leverage = 0;
    pos.margin_usdc = 0;
    pos.net_margin_usdc = 0;
    pos.notional_usdc = 0;
    pos.max_payout_usdc = 0;
    pos.entry_price_e8 = 0;
    pos.liq_price_e8 = 0;
    pos.mining_weight = 0;
    pos.opened_slot = 0;
    pos.opened_ts = 0;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_cfg() -> GlobalConfig {
        GlobalConfig {
            admin: Pubkey::default(),
            pending_admin: Pubkey::default(),
            ops_treasury: Pubkey::default(),
            usdc_mint: Pubkey::default(),
            lp_vault: Pubkey::default(),
            fee_vault: Pubkey::default(),
            salt_mint: Pubkey::default(),
            motherlode_vault: Pubkey::default(),
            max_supply: 3_000_000_000_000,
            emission_per_slot: 6_667,
            round_slots: 150,
            jackpot_odds_denom: 250,
            min_hold_slots: 150,
            early_close_forfeit_bps: 5_000,
            max_oi_boost_bps: MAX_SAFE_OI_BOOST_BPS,
            open_fee_margin_bps: 200,
            profit_fee_bps: 1_000,
            liq_fee_bps: 2_000,
            liq_bounty_bps: 500,
            min_margin_usdc: 1_000_000,
            max_margin_usdc: 50_000_000,
            max_profit_mult_bps: 100_000,
            max_price_age_secs: 180,
            default_burn_bps: 5_000,
            default_ops_bps: 1_000,
            motherlode_per_round: 200_000,
            refining_fee_bps: 1_000,
            lp_liquidity_usdc: 0,
            locked_payout_usdc: 0,
            last_emission_slot: 150,
            last_rolled_round: 1,
            last_jackpot_slot: 0,
            last_jackpot_amount: 0,
            motherlode_hits: 0,
            total_allocated_salt: 0,
            total_minted_salt: 0,
            total_burned_salt: 0,
            total_ops_salt: 0,
            motherlode_unminted_salt: 0,
            motherlode_vault_salt: 0,
            total_active_weight: 0,
            acc_emission_per_weight: 0,
            acc_ml_unminted_per_weight: 0,
            acc_ml_vault_per_weight: 0,
            total_volume_usdc: 0,
            total_trades: 0,
            total_liquidations: 0,
            min_leverage: 500,
            max_leverage: 1_000,
            paused: false,
            bump: 255,
        }
    }

    #[test]
    fn discrete_round_finalizes_1_salt_plus_motherlode() {
        let mut cfg = mock_cfg();
        let hash = [42u8; 32];
        assert!(!is_motherlode_hit(&hash, 10, 0, 250));

        let mut round = Round {
            round_id: 10,
            start_slot: 1500,
            end_slot: 1650,
            total_weight: 4_000_000,
            long_weight: 3_000_000,
            short_weight: 1_000_000,
            miners_count: 2,
            salt_reward: 0,
            ml_unminted_payout: 0,
            ml_vault_payout: 0,
            settled: false,
            bump: 254,
        };

        // Cannot settle before end_slot
        assert!(finalize_round(&mut cfg, &mut round, 1649, &hash).is_err());

        // Settle at end_slot: allocates 1.0 SALT to round + 0.2 SALT to Motherlode
        finalize_round(&mut cfg, &mut round, 1650, &hash).unwrap();
        assert!(round.settled);
        assert_eq!(round.salt_reward, 1_000_000);
        assert_eq!(cfg.motherlode_unminted_salt, 200_000);
        assert_eq!(cfg.total_allocated_salt, 1_200_000);
        assert_eq!(cfg.last_rolled_round, 10);

        // Cannot double-settle
        assert!(finalize_round(&mut cfg, &mut round, 1651, &hash).is_err());
    }

    #[test]
    fn ore_refining_fee_keeps_10_pct_in_motherlode() {
        let payout = 10_000_000u64;
        let fee = scale_u64(payout, 1_000, BPS_DENOM as u64);
        let net = payout - fee;
        assert_eq!(fee, 1_000_000);
        assert_eq!(net, 9_000_000);
    }
}
