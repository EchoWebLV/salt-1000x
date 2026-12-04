//! Zero-copy Pyth `PriceUpdateV2` oracle reader (`pyth-solana-receiver`).
//!
//! Verified directly against live Solana Mainnet Pyth accounts (`134` bytes):
//! - `0..8`: Anchor account discriminator `[34, 241, 35, 99, 157, 126, 244, 205]`
//! - `8..40`: `write_authority: Pubkey`
//! - `40`: `VerificationLevel` enum tag:
//!   - `1` (`Full`): `PriceFeedMessage` starts at byte `41`
//!   - `0` (`Partial { num_signatures: u8 }`): `num_signatures` at byte `41`, `PriceFeedMessage` at `42`
//! - Inside `PriceFeedMessage`:
//!   - `+0..+32`: `feed_id: [u8; 32]`
//!   - `+32..+40`: `price: i64`
//!   - `+40..+48`: `conf: u64`
//!   - `+48..+52`: `exponent: i32`
//!   - `+52..+60`: `publish_time: i64`

use anchor_lang::prelude::*;
use anchor_lang::solana_program::pubkey;

use crate::error::SaltError;

pub const PYTH_RECEIVER_PROGRAM_ID: Pubkey =
    pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

pub const PRICE_UPDATE_V2_DISC: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];
pub const MIN_PARTIAL_SIGNATURES: u8 = 5;
pub const PRICE_FEED_MSG_LEN: usize = 84;
pub const TARGET_EXPONENT: i32 = -8;
pub const MAX_FUTURE_PUBLISH_DRIFT_SECS: i64 = 30;

fn read_i64(data: &[u8], off: usize) -> i64 {
    i64::from_le_bytes(data[off..off + 8].try_into().unwrap())
}

fn read_u64(data: &[u8], off: usize) -> u64 {
    u64::from_le_bytes(data[off..off + 8].try_into().unwrap())
}

fn read_i32(data: &[u8], off: usize) -> i32 {
    i32::from_le_bytes(data[off..off + 4].try_into().unwrap())
}

/// Normalizes a Pyth `(price, exponent)` pair into unsigned 8-decimal USD (`price_e8`).
pub fn normalize_price_e8(price: i64, exponent: i32) -> Result<u64> {
    require!(price > 0, SaltError::InvalidPythAccount);
    let raw = price as u128;
    let diff = exponent - TARGET_EXPONENT;
    let scaled = if diff == 0 {
        raw
    } else if diff > 0 {
        let pow = u32::try_from(diff).map_err(|_| error!(SaltError::MathOverflow))?;
        require!(pow <= 12, SaltError::MathOverflow);
        raw.checked_mul(10u128.pow(pow))
            .ok_or_else(|| error!(SaltError::MathOverflow))?
    } else {
        let pow = u32::try_from(-diff).map_err(|_| error!(SaltError::MathOverflow))?;
        require!(pow <= 12, SaltError::MathOverflow);
        raw / 10u128.pow(pow)
    };
    require!(scaled > 0, SaltError::InvalidPythAccount);
    u64::try_from(scaled).map_err(|_| error!(SaltError::MathOverflow))
}

/// Validates a Pyth `PriceUpdateV2` account zero-copy and returns normalized `price_e8`.
pub fn read_pyth_price_e8(
    pyth_info: &AccountInfo,
    expected_feed_id: &[u8; 32],
    current_unix_ts: i64,
    max_age_secs: u64,
) -> Result<u64> {
    require_keys_eq!(
        *pyth_info.owner,
        PYTH_RECEIVER_PROGRAM_ID,
        SaltError::InvalidPythAccount
    );

    let data = pyth_info.try_borrow_data()?;
    require!(data.len() >= 42 + PRICE_FEED_MSG_LEN, SaltError::InvalidPythAccount);
    require!(
        data[0..8] == PRICE_UPDATE_V2_DISC,
        SaltError::InvalidPythAccount
    );

    let msg_offset = match data[40] {
        1 => 41usize,
        0 => {
            require!(
                data[41] >= MIN_PARTIAL_SIGNATURES,
                SaltError::InvalidPythAccount
            );
            42usize
        }
        _ => return err!(SaltError::InvalidPythAccount),
    };

    require!(
        data.len() >= msg_offset + PRICE_FEED_MSG_LEN,
        SaltError::InvalidPythAccount
    );

    let feed_id = &data[msg_offset..msg_offset + 32];
    require!(feed_id == expected_feed_id, SaltError::PythFeedMismatch);

    let price = read_i64(&data, msg_offset + 32);
    let conf = read_u64(&data, msg_offset + 40);
    let exponent = read_i32(&data, msg_offset + 48);
    let publish_time = read_i64(&data, msg_offset + 52);

    require!(price > 0, SaltError::InvalidPythAccount);
    require!(
        publish_time <= current_unix_ts.saturating_add(MAX_FUTURE_PUBLISH_DRIFT_SECS),
        SaltError::StalePythPrice
    );
    require!(
        current_unix_ts.saturating_sub(publish_time) <= max_age_secs as i64,
        SaltError::StalePythPrice
    );
    // Reject abnormally wide oracle confidence (>1% of mark price).
    require!(
        conf.saturating_mul(100) <= price as u64,
        SaltError::PythConfidenceTooWide
    );

    normalize_price_e8(price, exponent)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_mock_price_update(
        feed_id: [u8; 32],
        price: i64,
        conf: u64,
        exponent: i32,
        publish_time: i64,
        full: bool,
        partial_sigs: u8,
    ) -> Vec<u8> {
        let msg_off = if full { 41 } else { 42 };
        let mut buf = vec![0u8; 134];
        buf[0..8].copy_from_slice(&PRICE_UPDATE_V2_DISC);
        buf[40] = if full { 1 } else { 0 };
        if !full {
            buf[41] = partial_sigs;
        }
        buf[msg_off..msg_off + 32].copy_from_slice(&feed_id);
        buf[msg_off + 32..msg_off + 40].copy_from_slice(&price.to_le_bytes());
        buf[msg_off + 40..msg_off + 48].copy_from_slice(&conf.to_le_bytes());
        buf[msg_off + 48..msg_off + 52].copy_from_slice(&exponent.to_le_bytes());
        buf[msg_off + 52..msg_off + 60].copy_from_slice(&publish_time.to_le_bytes());
        buf
    }

    fn parse_with_data(
        owner: Pubkey,
        mut data: Vec<u8>,
        feed_id: &[u8; 32],
        now_ts: i64,
        max_age: u64,
    ) -> Result<u64> {
        let key = Pubkey::new_unique();
        let mut lamports = 1_000_000u64;
        let info = AccountInfo::new(
            &key,
            false,
            false,
            &mut lamports,
            &mut data,
            &owner,
            false,
            0,
        );
        read_pyth_price_e8(&info, feed_id, now_ts, max_age)
    }

    #[test]
    fn parses_full_and_partial_pyth_updates() {
        let feed = [0xABu8; 32];
        let full_data = build_mock_price_update(feed, 6_317_231_178, 2_750_191, -8, 1_000, true, 0);
        let p_full =
            parse_with_data(PYTH_RECEIVER_PROGRAM_ID, full_data, &feed, 1_010, 30).unwrap();
        assert_eq!(p_full, 6_317_231_178);

        let partial_ok = build_mock_price_update(feed, 4_936_373, 1_000, -2, 1_000, false, 5);
        let p_partial =
            parse_with_data(PYTH_RECEIVER_PROGRAM_ID, partial_ok, &feed, 1_005, 30).unwrap();
        assert_eq!(p_partial, 4_936_373_000_000);

        let partial_low = build_mock_price_update(feed, 4_936_373, 1_000, -2, 1_000, false, 4);
        assert!(
            parse_with_data(PYTH_RECEIVER_PROGRAM_ID, partial_low, &feed, 1_005, 30).is_err()
        );
    }

    #[test]
    fn rejects_stale_wrong_feed_wide_conf_and_wrong_owner() {
        let feed = [0x11u8; 32];
        let other = [0x22u8; 32];

        let stale = build_mock_price_update(feed, 6_300_000_000, 1_000, -8, 900, true, 0);
        assert!(parse_with_data(PYTH_RECEIVER_PROGRAM_ID, stale, &feed, 1_000, 30).is_err());

        let wrong_feed = build_mock_price_update(other, 6_300_000_000, 1_000, -8, 995, true, 0);
        assert!(parse_with_data(PYTH_RECEIVER_PROGRAM_ID, wrong_feed, &feed, 1_000, 30).is_err());

        let wide_conf = build_mock_price_update(feed, 100_000_000, 2_000_000, -8, 995, true, 0);
        assert!(parse_with_data(PYTH_RECEIVER_PROGRAM_ID, wide_conf, &feed, 1_000, 30).is_err());

        let good = build_mock_price_update(feed, 100_000_000, 100_000, -8, 995, true, 0);
        assert!(parse_with_data(Pubkey::new_unique(), good, &feed, 1_000, 30).is_err());
    }
}
