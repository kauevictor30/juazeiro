#![no_std]

//! Price oracle fed by the Juazeiro relayer, exposing the SEP-40 read interface.
//!
//! The price event keeps the topics `("price", round)`; only its data changed between versions:
//! - payload v1 (default build): `price`
//! - payload v2 (WASM deployed before the event moved to `#[contractevent]`): `(price, ledger_timestamp)`
//! - payload v3 (cargo feature `v2`): `{ price, ledger_timestamp }`
//!
//! The `submit` signature is identical in every version, so the relayer keeps writing across an
//! in-place upgrade; the indexer decodes all three payloads into one series.
//!
//! A round is the unix time (seconds) the price was observed at. The contract checks it against
//! the ledger clock, so no value the relayer sends can push the feed out of reach (a far-future
//! round would otherwise make every later round "stale") and an old reading cannot land as new.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, Address,
    BytesN, Env, Symbol, Vec,
};

/// How far ahead of the ledger clock a round may be (clock skew between relayer and network).
pub const MAX_FUTURE_SECS: u64 = 30;
/// How old an observation may be when it lands. Older readings are refused, not backfilled.
pub const MAX_AGE_SECS: u64 = 300;
/// SEP-40 `decimals`: prices are integers with 7 decimals (1 USD = 10_000_000).
pub const DECIMALS: u32 = 7;
/// SEP-40 `resolution`, in seconds: the longest a published price stays current. The relayer's
/// heartbeat must publish more often than this (see docs/ARCHITECTURE.md).
pub const RESOLUTION_SECS: u32 = 300;
/// Rounds kept for `price` and `prices`. At one round per `RESOLUTION_SECS` that is 5h20m.
pub const HISTORY_LEN: u32 = 64;

/// Ledgers close about every 5 s, so one day is about 17 280 ledgers.
const DAY_IN_LEDGERS: u32 = 17_280;
/// Every write that finds less than 7 days of TTL left extends it to 30 days, so the instance
/// (state + price history) outlives a pause of up to 30 days without any call.
const TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;

#[contracttype]
enum DataKey {
    Admin,
    Relayer,
    LastRound,
    LastPrice,
    Paused,
    PendingAdmin,
    Decimals,
    Resolution,
    History,
}

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record. `timestamp` is the round: the unix time the price was observed at.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OracleError {
    /// `round` is not greater than the last accepted round (replay or stale submit).
    StaleRound = 1,
    /// Price must be positive.
    InvalidPrice = 2,
    /// `round` is more than `MAX_FUTURE_SECS` ahead of the ledger clock.
    RoundInFuture = 3,
    /// `round` is more than `MAX_AGE_SECS` behind the ledger clock.
    ObservationTooOld = 4,
    /// Submissions are paused by the admin.
    Paused = 5,
    /// `accept_admin` was called with no transfer proposed.
    NoPendingAdmin = 6,
    /// `correct_last_price` named a round that is not the latest one (or there is none yet).
    NotLastRound = 7,
}

/// Payload v1: topics `("price", round)`, data `price`.
#[cfg(not(feature = "v2"))]
#[contractevent(topics = ["price"], data_format = "single-value")]
pub struct PricePublished {
    #[topic]
    pub round: u64,
    pub price: i128,
}

/// Payload v3: topics `("price", round)`, data `{ price, ledger_timestamp }`.
#[cfg(feature = "v2")]
#[contractevent(topics = ["price"], data_format = "map")]
pub struct PricePublished {
    #[topic]
    pub round: u64,
    pub price: i128,
    pub ledger_timestamp: u64,
}

/// Topics `("price_corrected", round)`: the admin replaced the price of the latest round.
#[contractevent]
pub struct PriceCorrected {
    #[topic]
    pub round: u64,
    pub old_price: i128,
    pub new_price: i128,
}

#[contractevent]
pub struct RelayerChanged {
    pub old: Address,
    pub new: Address,
}

#[contractevent]
pub struct PausedChanged {
    pub paused: bool,
}

#[contractevent]
pub struct AdminProposed {
    pub admin: Address,
    pub proposed: Address,
}

#[contractevent]
pub struct AdminChanged {
    pub old: Address,
    pub new: Address,
}

#[cfg(not(feature = "v2"))]
const VERSION: u32 = 1;
#[cfg(feature = "v2")]
const VERSION: u32 = 2;

#[contract]
pub struct OracleContract;

#[contractimpl]
impl OracleContract {
    pub fn __constructor(env: Env, admin: Address, relayer: Address) {
        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::Relayer, &relayer);
        storage.set(&DataKey::LastRound, &0u64);
        storage.set(&DataKey::LastPrice, &0i128);
        // Fixed here and never written again, so an upgrade cannot change what consumers read.
        storage.set(&DataKey::Decimals, &DECIMALS);
        storage.set(&DataKey::Resolution, &RESOLUTION_SECS);
        extend_ttl(&env);
    }

    /// Publishes `price` observed at unix time `round`. Rounds must strictly increase, which makes
    /// a resubmitted transaction a no-op failure instead of a duplicate write.
    pub fn submit(env: Env, round: u64, price: i128) -> Result<(), OracleError> {
        Self::relayer(env.clone()).require_auth();

        if Self::paused(env.clone()) {
            return Err(OracleError::Paused);
        }
        if price <= 0 {
            return Err(OracleError::InvalidPrice);
        }
        // Replay first: a round that already landed must still read as "already applied",
        // however old it is by now.
        if round <= Self::last_round(env.clone()) {
            return Err(OracleError::StaleRound);
        }
        let now = env.ledger().timestamp();
        if round > now.saturating_add(MAX_FUTURE_SECS) {
            return Err(OracleError::RoundInFuture);
        }
        if round < now.saturating_sub(MAX_AGE_SECS) {
            return Err(OracleError::ObservationTooOld);
        }

        let mut history = history(&env);
        history.push_back(PriceData {
            price,
            timestamp: round,
        });
        if history.len() > HISTORY_LEN {
            history.pop_front();
        }
        let storage = env.storage().instance();
        storage.set(&DataKey::LastRound, &round);
        storage.set(&DataKey::LastPrice, &price);
        storage.set(&DataKey::History, &history);
        extend_ttl(&env);

        #[cfg(not(feature = "v2"))]
        PricePublished { round, price }.publish(&env);
        #[cfg(feature = "v2")]
        PricePublished {
            round,
            price,
            ledger_timestamp: now,
        }
        .publish(&env);
        Ok(())
    }

    /// Kept for the relayer and indexer; SEP-40 consumers should use `lastprice`.
    pub fn last_round(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::LastRound)
            .unwrap_or(0)
    }

    /// Kept for the relayer and indexer; returns `0` before the first round. SEP-40 consumers
    /// should use `lastprice`, which tells a missing price apart.
    pub fn latest(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::LastPrice)
            .unwrap_or(0)
    }

    // --- SEP-40 ---

    /// Quote asset: prices are in USD.
    pub fn base(_env: Env) -> Asset {
        Asset::Other(symbol_short!("USD"))
    }

    /// Assets this oracle prices: only XLM.
    pub fn assets(env: Env) -> Vec<Asset> {
        Vec::from_array(&env, [xlm()])
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::Decimals)
            .unwrap_or(DECIMALS)
    }

    pub fn resolution(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::Resolution)
            .unwrap_or(RESOLUTION_SECS)
    }

    /// Newest price, or `None` before the first round or for an asset this oracle does not price.
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if asset != xlm() {
            return None;
        }
        last(&env)
    }

    /// The price that was current at `timestamp`: the newest round at or before it, if that round
    /// was less than `resolution` seconds old then. `None` before the kept history, in a gap longer
    /// than `resolution`, or for a timestamp still in the future.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        if asset != xlm() || timestamp > env.ledger().timestamp() {
            return None;
        }
        let resolution = u64::from(Self::resolution(env.clone()));
        let found = history(&env)
            .iter()
            .rev()
            .find(|p| p.timestamp <= timestamp)?;
        (timestamp - found.timestamp < resolution).then_some(found)
    }

    /// Up to `records` rounds, newest first (at most `HISTORY_LEN`). `None` when there is none.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        if asset != xlm() {
            return None;
        }
        let mut out = Vec::new(&env);
        for p in history(&env).iter().rev().take(records as usize) {
            out.push_back(p);
        }
        (!out.is_empty()).then_some(out)
    }

    // --- administration ---

    pub fn version(_env: Env) -> u32 {
        VERSION
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn relayer(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Relayer).unwrap()
    }

    pub fn paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    /// Rotates the relayer key in place: same contract address, no upgrade.
    pub fn set_relayer(env: Env, new_relayer: Address) {
        Self::admin(env.clone()).require_auth();
        let old = Self::relayer(env.clone());
        env.storage().instance().set(&DataKey::Relayer, &new_relayer);
        extend_ttl(&env);
        RelayerChanged {
            old,
            new: new_relayer,
        }
        .publish(&env);
    }

    /// Emergency stop for `submit`. Takes effect in the next ledger; reads keep working.
    pub fn pause(env: Env) {
        Self::set_paused(env, true);
    }

    pub fn unpause(env: Env) {
        Self::set_paused(env, false);
    }

    /// First step of an admin transfer. The current admin stays in charge until the proposed
    /// account accepts, so a typo in the address cannot lock the contract.
    pub fn propose_admin(env: Env, new_admin: Address) {
        let admin = Self::admin(env.clone());
        admin.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        extend_ttl(&env);
        AdminProposed {
            admin,
            proposed: new_admin,
        }
        .publish(&env);
    }

    pub fn accept_admin(env: Env) -> Result<(), OracleError> {
        let pending: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(OracleError::NoPendingAdmin)?;
        pending.require_auth();
        let old = Self::admin(env.clone());
        env.storage().instance().set(&DataKey::Admin, &pending);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        extend_ttl(&env);
        AdminChanged { old, new: pending }.publish(&env);
        Ok(())
    }

    /// Replaces the price of the latest round when the relayer published a wrong one. Only the admin, only
    /// the latest round, and only while it is at most `MAX_AGE_SECS` old: past that window consumers have
    /// already acted on it, and a newer round is the fix. Allowed while paused (pause, correct, resume).
    pub fn correct_last_price(env: Env, round: u64, price: i128) -> Result<(), OracleError> {
        Self::admin(env.clone()).require_auth();

        if price <= 0 {
            return Err(OracleError::InvalidPrice);
        }
        let last = Self::last_round(env.clone());
        if last == 0 || round != last {
            return Err(OracleError::NotLastRound);
        }
        if round < env.ledger().timestamp().saturating_sub(MAX_AGE_SECS) {
            return Err(OracleError::ObservationTooOld);
        }

        let old_price = Self::latest(env.clone());
        let mut history = history(&env);
        if let Some(i) = history.len().checked_sub(1) {
            history.set(
                i,
                PriceData {
                    price,
                    timestamp: round,
                },
            );
        }
        let storage = env.storage().instance();
        storage.set(&DataKey::LastPrice, &price);
        storage.set(&DataKey::History, &history);
        extend_ttl(&env);

        PriceCorrected {
            round,
            old_price,
            new_price: price,
        }
        .publish(&env);
        Ok(())
    }

    /// Admin-gated in-place upgrade, called by `ctg upgrade`.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::admin(env.clone()).require_auth();
        extend_ttl(&env);
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }
}

impl OracleContract {
    fn set_paused(env: Env, paused: bool) {
        Self::admin(env.clone()).require_auth();
        env.storage().instance().set(&DataKey::Paused, &paused);
        extend_ttl(&env);
        PausedChanged { paused }.publish(&env);
    }
}

/// The instance holds all state, history included, so one extension keeps everything alive.
fn extend_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn xlm() -> Asset {
    Asset::Other(symbol_short!("XLM"))
}

fn last(env: &Env) -> Option<PriceData> {
    let timestamp = OracleContract::last_round(env.clone());
    (timestamp > 0).then(|| PriceData {
        price: OracleContract::latest(env.clone()),
        timestamp,
    })
}

/// Rounds oldest first. An instance upgraded from a version without history starts from its last round.
fn history(env: &Env) -> Vec<PriceData> {
    env.storage()
        .instance()
        .get(&DataKey::History)
        .unwrap_or_else(|| {
            let mut seeded = Vec::new(env);
            if let Some(p) = last(env) {
                seeded.push_back(p);
            }
            seeded
        })
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::*;
    use soroban_sdk::testutils::storage::Instance as _;
    use soroban_sdk::testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke};
    use soroban_sdk::{IntoVal, Val, Vec};

    const NOW: u64 = 1_800_000_000;

    struct Setup {
        env: Env,
        client: OracleContractClient<'static>,
        admin: Address,
        relayer: Address,
    }

    fn setup() -> Setup {
        setup_in(Env::default())
    }

    /// For property tests: hundreds of cases, so no snapshot file per case.
    fn setup_without_snapshot() -> Setup {
        setup_in(Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
            capture_snapshot_at_drop: false,
        }))
    }

    fn setup_in(env: Env) -> Setup {
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = NOW);
        let admin = Address::generate(&env);
        let relayer = Address::generate(&env);
        let id = env.register(OracleContract, (admin.clone(), relayer.clone()));
        let client = OracleContractClient::new(&env, &id);
        Setup {
            env,
            client,
            admin,
            relayer,
        }
    }

    /// Only `who` signs the next call: `require_auth` for anyone else fails.
    fn signed_by(s: &Setup, who: &Address, fn_name: &str, args: Vec<Val>) {
        s.env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &s.client.address,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    #[test]
    fn submit_updates_latest() {
        let s = setup();
        s.client.submit(&NOW, &1_234);
        assert_eq!(s.client.latest(), 1_234);
        assert_eq!(s.client.last_round(), NOW);
    }

    #[test]
    fn replayed_round_is_rejected() {
        let s = setup();
        s.client.submit(&NOW, &1_234);
        assert_eq!(
            s.client.try_submit(&NOW, &9_999),
            Err(Ok(OracleError::StaleRound))
        );
        assert_eq!(s.client.latest(), 1_234);
    }

    #[test]
    fn replay_reads_as_stale_even_after_it_is_too_old() {
        let s = setup();
        s.client.submit(&NOW, &1_234);
        s.env.ledger().with_mut(|l| l.timestamp = NOW + 10 * MAX_AGE_SECS);
        assert_eq!(
            s.client.try_submit(&NOW, &1_234),
            Err(Ok(OracleError::StaleRound))
        );
    }

    #[test]
    fn non_positive_price_is_rejected() {
        let s = setup();
        assert_eq!(
            s.client.try_submit(&NOW, &0),
            Err(Ok(OracleError::InvalidPrice))
        );
    }

    #[test]
    fn max_round_cannot_freeze_the_feed() {
        let s = setup();
        assert_eq!(
            s.client.try_submit(&u64::MAX, &1_234),
            Err(Ok(OracleError::RoundInFuture))
        );
        s.client.submit(&NOW, &1_234); // normal rounds still land
        assert_eq!(s.client.last_round(), NOW);
    }

    #[test]
    fn round_window_follows_the_ledger_clock() {
        let s = setup();
        assert_eq!(
            s.client.try_submit(&(NOW + MAX_FUTURE_SECS + 1), &1),
            Err(Ok(OracleError::RoundInFuture))
        );
        assert_eq!(
            s.client.try_submit(&(NOW - MAX_AGE_SECS - 1), &1),
            Err(Ok(OracleError::ObservationTooOld))
        );
        s.client.submit(&(NOW - MAX_AGE_SECS), &1); // edges are inclusive
        s.client.submit(&(NOW + MAX_FUTURE_SECS), &2);
        assert_eq!(s.client.latest(), 2);
    }

    #[test]
    fn only_the_relayer_can_submit() {
        let s = setup();
        let attacker = Address::generate(&s.env);
        signed_by(&s, &attacker, "submit", (NOW, 1_234i128).into_val(&s.env));
        assert!(s.client.try_submit(&NOW, &1_234).is_err());
        assert_eq!(s.client.last_round(), 0);

        signed_by(&s, &s.relayer, "submit", (NOW, 1_234i128).into_val(&s.env));
        s.client.submit(&NOW, &1_234);
        assert_eq!(s.client.latest(), 1_234);
    }

    #[test]
    fn admin_entrypoints_refuse_other_signers() {
        let s = setup();
        let attacker = Address::generate(&s.env);
        let none = Vec::new(&s.env);

        signed_by(&s, &s.relayer, "pause", none.clone());
        assert!(s.client.try_pause().is_err());
        signed_by(&s, &s.relayer, "set_relayer", (attacker.clone(),).into_val(&s.env));
        assert!(s.client.try_set_relayer(&attacker).is_err());
        signed_by(&s, &attacker, "propose_admin", (attacker.clone(),).into_val(&s.env));
        assert!(s.client.try_propose_admin(&attacker).is_err());
        let hash = BytesN::from_array(&s.env, &[0; 32]);
        signed_by(&s, &s.relayer, "upgrade", (hash.clone(),).into_val(&s.env));
        assert!(s.client.try_upgrade(&hash).is_err());

        assert!(!s.client.paused());
        assert_eq!(s.client.relayer(), s.relayer);
        assert_eq!(s.client.admin(), s.admin);
    }

    #[test]
    fn pause_blocks_submit_until_unpaused() {
        let s = setup();
        s.client.pause();
        assert!(s.client.paused());
        assert_eq!(
            s.client.try_submit(&NOW, &1_234),
            Err(Ok(OracleError::Paused))
        );
        s.client.unpause();
        s.client.submit(&NOW, &1_234);
        assert_eq!(s.client.latest(), 1_234);
    }

    #[test]
    fn relayer_rotates_in_place() {
        let s = setup();
        let next = Address::generate(&s.env);
        s.client.set_relayer(&next);
        assert_eq!(s.client.relayer(), next);

        signed_by(&s, &s.relayer, "submit", (NOW, 1i128).into_val(&s.env));
        assert!(s.client.try_submit(&NOW, &1).is_err()); // old key is out
        signed_by(&s, &next, "submit", (NOW, 1i128).into_val(&s.env));
        s.client.submit(&NOW, &1); // same contract address, new key
    }

    #[test]
    fn admin_transfer_needs_acceptance() {
        let s = setup();
        let next = Address::generate(&s.env);
        assert_eq!(
            s.client.try_accept_admin(),
            Err(Ok(OracleError::NoPendingAdmin))
        );

        s.client.propose_admin(&next);
        assert_eq!(s.client.admin(), s.admin); // still the old admin until accepted

        signed_by(&s, &s.admin, "accept_admin", Vec::new(&s.env));
        assert!(s.client.try_accept_admin().is_err()); // only the proposed account accepts
        signed_by(&s, &next, "accept_admin", Vec::new(&s.env));
        s.client.accept_admin();
        assert_eq!(s.client.admin(), next);

        signed_by(&s, &s.admin, "pause", Vec::new(&s.env));
        assert!(s.client.try_pause().is_err()); // old admin lost its rights
    }

    fn xlm_asset() -> Asset {
        Asset::Other(symbol_short!("XLM"))
    }

    /// Submits `price` at round `ts`, with the ledger clock at `ts`.
    fn submit_at(s: &Setup, ts: u64, price: i128) {
        s.env.ledger().with_mut(|l| l.timestamp = ts);
        s.client.submit(&ts, &price);
    }

    #[test]
    fn sep40_metadata_is_fixed() {
        let s = setup();
        assert_eq!(s.client.base(), Asset::Other(symbol_short!("USD")));
        assert_eq!(s.client.assets(), Vec::from_array(&s.env, [xlm_asset()]));
        assert_eq!(s.client.decimals(), DECIMALS);
        assert_eq!(s.client.resolution(), RESOLUTION_SECS);
    }

    #[test]
    fn sep40_empty_feed_returns_none() {
        let s = setup();
        assert_eq!(s.client.lastprice(&xlm_asset()), None);
        assert_eq!(s.client.price(&xlm_asset(), &NOW), None);
        assert_eq!(s.client.prices(&xlm_asset(), &10), None);
    }

    #[test]
    fn sep40_lastprice_and_prices_newest_first() {
        let s = setup();
        submit_at(&s, NOW, 100);
        submit_at(&s, NOW + 30, 110);
        submit_at(&s, NOW + 60, 120);
        let p = |price, timestamp| PriceData { price, timestamp };

        assert_eq!(s.client.lastprice(&xlm_asset()), Some(p(120, NOW + 60)));
        assert_eq!(
            s.client.prices(&xlm_asset(), &2),
            Some(Vec::from_array(&s.env, [p(120, NOW + 60), p(110, NOW + 30)]))
        );
        assert_eq!(s.client.prices(&xlm_asset(), &99).unwrap().len(), 3);
        assert_eq!(s.client.prices(&xlm_asset(), &0), None);

        let other = Asset::Other(symbol_short!("BTC"));
        assert_eq!(s.client.lastprice(&other), None);
        assert_eq!(s.client.prices(&other, &2), None);
        assert_eq!(s.client.price(&other, &(NOW + 60)), None);
    }

    #[test]
    fn sep40_price_at_a_timestamp() {
        let s = setup();
        let res = u64::from(RESOLUTION_SECS);
        submit_at(&s, NOW, 100);
        submit_at(&s, NOW + 30, 110);
        submit_at(&s, NOW + 30 + 2 * res, 120); // a gap longer than the resolution
        let at = |t: u64| s.client.price(&xlm_asset(), &t).map(|p| p.price);

        assert_eq!(at(NOW - 1), None); // before the first round
        assert_eq!(at(NOW), Some(100));
        assert_eq!(at(NOW + 29), Some(100));
        assert_eq!(at(NOW + 30 + res - 1), Some(110)); // still within the resolution
        assert_eq!(at(NOW + 30 + res), None); // timestamp with no current round
        assert_eq!(at(NOW + 30 + 2 * res), Some(120));
        assert_eq!(at(NOW + 30 + 2 * res + 1), None); // the future is unknown
    }

    #[test]
    fn sep40_history_is_bounded() {
        let s = setup();
        for i in 0..u64::from(HISTORY_LEN) + 5 {
            submit_at(&s, NOW + i * 30, 100 + i as i128);
        }
        let all = s.client.prices(&xlm_asset(), &u32::MAX).unwrap();
        assert_eq!(all.len(), HISTORY_LEN);
        assert_eq!(all.last().unwrap().price, 105); // the 5 oldest rounds were dropped
        assert_eq!(s.client.price(&xlm_asset(), &NOW), None);
    }

    #[test]
    fn state_survives_a_long_pause() {
        let s = setup();
        s.client.submit(&NOW, &1_234);
        s.client.pause();
        let ttl = || {
            s.env
                .as_contract(&s.client.address, || s.env.storage().instance().get_ttl())
        };
        assert!(ttl() >= TTL_EXTEND_TO - 1);

        // 29 days without a single call: nothing is archived.
        s.env.ledger().with_mut(|l| {
            l.sequence_number += 29 * DAY_IN_LEDGERS;
            l.timestamp += 29 * 86_400;
        });
        assert!(s.client.paused());
        assert_eq!(s.client.latest(), 1_234);
        assert_eq!(s.client.lastprice(&xlm_asset()).unwrap().price, 1_234);

        // Any admin call while paused pushes the TTL back to 30 days.
        s.client.set_relayer(&s.relayer);
        assert!(ttl() >= TTL_EXTEND_TO - 1);
    }

    /// WASM built by `npm run build:test-wasm` (v1 = default build, v2 = `--features v2`).
    #[cfg(not(feature = "v2"))]
    fn test_wasm(version: &str) -> std::vec::Vec<u8> {
        let path = std::format!(
            "{}/target/upgrade-test/{version}/wasm32v1-none/release/oracle.wasm",
            env!("CARGO_MANIFEST_DIR")
        );
        std::fs::read(&path)
            .unwrap_or_else(|_| panic!("{path} is missing: run `npm run build:test-wasm` first"))
    }

    #[cfg(not(feature = "v2"))]
    #[test]
    fn in_place_upgrade_keeps_state() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = NOW);
        let admin = Address::generate(&env);
        let relayer = Address::generate(&env);
        let id = env.register(test_wasm("v1").as_slice(), (admin.clone(), relayer.clone()));
        let client = OracleContractClient::new(&env, &id);
        client.submit(&(NOW - 30), &1_000);
        client.submit(&NOW, &1_234);
        client.pause();
        assert_eq!(client.version(), 1);

        let v2 = env
            .deployer()
            .upload_contract_wasm(soroban_sdk::Bytes::from_slice(&env, &test_wasm("v2")));

        // Only the admin can upgrade.
        env.mock_auths(&[MockAuth {
            address: &relayer,
            invoke: &MockAuthInvoke {
                contract: &id,
                fn_name: "upgrade",
                args: (v2.clone(),).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        assert!(client.try_upgrade(&v2).is_err());
        assert_eq!(client.version(), 1);

        env.mock_all_auths();
        client.upgrade(&v2);
        assert_eq!(client.version(), 2);
        assert_eq!(client.admin(), admin);
        assert_eq!(client.relayer(), relayer);
        assert!(client.paused());
        assert_eq!(client.last_round(), NOW);
        assert_eq!(client.latest(), 1_234);
        assert_eq!(client.prices(&xlm_asset(), &10).unwrap().len(), 2);

        // The relayer keeps writing to the same address after the upgrade.
        client.unpause();
        env.ledger().with_mut(|l| l.timestamp = NOW + 30);
        client.submit(&(NOW + 30), &1_300);
        assert_eq!(client.latest(), 1_300);
    }

    #[test]
    fn admin_corrects_the_latest_round() {
        let s = setup();
        submit_at(&s, NOW, 100);
        submit_at(&s, NOW + 30, 999); // the wrong one
        s.client.correct_last_price(&(NOW + 30), &110);

        let p = |price, timestamp| PriceData { price, timestamp };
        assert_eq!(s.client.latest(), 110);
        assert_eq!(s.client.last_round(), NOW + 30);
        assert_eq!(s.client.lastprice(&xlm_asset()), Some(p(110, NOW + 30)));
        assert_eq!(
            s.client.prices(&xlm_asset(), &5),
            Some(Vec::from_array(&s.env, [p(110, NOW + 30), p(100, NOW)]))
        );
        assert_eq!(s.client.price(&xlm_asset(), &(NOW + 30)), Some(p(110, NOW + 30)));

        // The relayer keeps going after the correction: rounds still only move forward.
        submit_at(&s, NOW + 60, 120);
        assert_eq!(s.client.latest(), 120);
    }

    #[test]
    fn correction_refuses_anything_but_a_recent_latest_round() {
        let s = setup();
        assert_eq!(
            s.client.try_correct_last_price(&NOW, &1),
            Err(Ok(OracleError::NotLastRound)) // nothing published yet
        );
        submit_at(&s, NOW, 100);
        submit_at(&s, NOW + 30, 200);
        assert_eq!(
            s.client.try_correct_last_price(&NOW, &150),
            Err(Ok(OracleError::NotLastRound)) // an older round
        );
        assert_eq!(
            s.client.try_correct_last_price(&(NOW + 30), &0),
            Err(Ok(OracleError::InvalidPrice))
        );
        s.env
            .ledger()
            .with_mut(|l| l.timestamp = NOW + 30 + MAX_AGE_SECS + 1);
        assert_eq!(
            s.client.try_correct_last_price(&(NOW + 30), &150),
            Err(Ok(OracleError::ObservationTooOld)) // consumers already acted on it
        );
        assert_eq!(s.client.latest(), 200);
    }

    #[test]
    fn only_the_admin_corrects_even_while_paused() {
        let s = setup();
        submit_at(&s, NOW, 999);
        s.client.pause();

        signed_by(&s, &s.relayer, "correct_last_price", (NOW, 100i128).into_val(&s.env));
        assert!(s.client.try_correct_last_price(&NOW, &100).is_err());
        assert_eq!(s.client.latest(), 999);

        signed_by(&s, &s.admin, "correct_last_price", (NOW, 100i128).into_val(&s.env));
        s.client.correct_last_price(&NOW, &100); // pause, correct, resume
        assert_eq!(s.client.latest(), 100);
    }

    /// The rules `submit` must follow, written independently of the contract code.
    fn expected(paused: bool, last: u64, now: u64, round: u64, price: i128) -> Result<(), OracleError> {
        if paused {
            Err(OracleError::Paused)
        } else if price <= 0 {
            Err(OracleError::InvalidPrice)
        } else if round <= last {
            Err(OracleError::StaleRound)
        } else if round > now.saturating_add(MAX_FUTURE_SECS) {
            Err(OracleError::RoundInFuture)
        } else if round < now.saturating_sub(MAX_AGE_SECS) {
            Err(OracleError::ObservationTooOld)
        } else {
            Ok(())
        }
    }

    /// Rounds near the edges of the window, plus anything in u64.
    fn round_near(now: u64) -> impl proptest::strategy::Strategy<Value = u64> {
        use proptest::prelude::*;
        prop_oneof![
            (-400i64..100).prop_map(move |d| now.saturating_add_signed(d)),
            any::<u64>(),
        ]
    }

    proptest::proptest! {
        #![proptest_config(proptest::prelude::ProptestConfig::with_cases(256))]

        #[test]
        fn prop_submit_follows_the_round_and_price_rules(
            prior in proptest::option::of(-300i64..0),
            paused in proptest::bool::weighted(0.1),
            round in round_near(NOW),
            price in proptest::prelude::any::<i128>(),
        ) {
            let s = setup_without_snapshot();
            let last = match prior {
                Some(d) => {
                    let r = NOW.saturating_add_signed(d);
                    s.client.submit(&r, &1_000);
                    r
                }
                None => 0,
            };
            if paused {
                s.client.pause();
            }

            let got = s.client.try_submit(&round, &price).map(|_| ()).map_err(|e| e.unwrap());
            proptest::prop_assert_eq!(got, expected(paused, last, NOW, round, price));
            if got.is_ok() {
                proptest::prop_assert_eq!(s.client.last_round(), round);
                proptest::prop_assert_eq!(s.client.latest(), price);
            } else {
                proptest::prop_assert_eq!(s.client.last_round(), last); // a refused submit changes nothing
            }
        }

        #[test]
        fn prop_an_accepted_round_can_never_land_again(
            offset in -300i64..=30,
            price in 1i128..i128::MAX,
            replay_price in proptest::prelude::any::<i128>(),
            later in 0u64..10_000,
        ) {
            let s = setup_without_snapshot();
            let round = NOW.saturating_add_signed(offset);
            s.client.submit(&round, &price);
            s.env.ledger().with_mut(|l| l.timestamp = NOW + later);
            let replay = s.client.try_submit(&round, &replay_price).map(|_| ()).map_err(|e| e.unwrap());
            if replay_price > 0 {
                proptest::prop_assert_eq!(replay, Err(OracleError::StaleRound));
            } else {
                proptest::prop_assert_eq!(replay, Err(OracleError::InvalidPrice));
            }
            proptest::prop_assert_eq!(s.client.latest(), price);
        }
    }
}
