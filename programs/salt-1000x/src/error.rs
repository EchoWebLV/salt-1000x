use anchor_lang::prelude::*;

#[error_code]
pub enum SaltError {
    #[msg("Unauthorized caller.")]
    Unauthorized,
    #[msg("Protocol is paused.")]
    ProtocolPaused,
    #[msg("Market is disabled.")]
    MarketDisabled,
    #[msg("Invalid protocol configuration parameter.")]
    InvalidConfigParam,
    #[msg("Margin outside allowed bounds.")]
    InvalidMargin,
    #[msg("Leverage outside allowed bounds for this market.")]
    InvalidLeverage,
    #[msg("A position is already open in this market.")]
    PositionAlreadyOpen,
    #[msg("No open position found in this market.")]
    PositionNotOpen,
    #[msg("Position has not crossed liquidation price.")]
    PositionNotLiquidatable,
    #[msg("Insufficient LP vault liquidity to cover max payout.")]
    InsufficientLpLiquidity,
    #[msg("Invalid Pyth PriceUpdateV2 account.")]
    InvalidPythAccount,
    #[msg("Pyth feed ID does not match this market.")]
    PythFeedMismatch,
    #[msg("Pyth oracle price is stale.")]
    StalePythPrice,
    #[msg("Pyth oracle confidence interval is too wide.")]
    PythConfidenceTooWide,
    #[msg("Invalid Solana SlotHashes sysvar account.")]
    InvalidSlotHashesSysvar,
    #[msg("Invalid Metaplex token metadata program.")]
    InvalidMetadataProgram,
    #[msg("Nothing to claim yet.")]
    NothingToClaim,
    #[msg("SALT maximum supply cap reached.")]
    SupplyCapReached,
    #[msg("Buyback SALT amount must be positive.")]
    InvalidBuybackAmount,
    #[msg("Arithmetic overflow.")]
    MathOverflow,
    #[msg("Vault account does not match config.")]
    InvalidVault,
    #[msg("Ops treasury token account does not match config.ops_treasury.")]
    InvalidOpsTreasury,
    #[msg("Mint does not match config.usdc_mint.")]
    InvalidUsdcMint,
    #[msg("Provided round_id does not match current Solana slot round.")]
    InvalidRound,
    #[msg("Round has not ended yet.")]
    RoundNotEnded,
    #[msg("Round is already settled.")]
    RoundAlreadySettled,
    #[msg("Wallet already entered this market in the current 1-minute round.")]
    AlreadyEnteredRound,
    #[msg("Settle your prior round reward before opening a new round position.")]
    UnsettledRoundPending,
}
