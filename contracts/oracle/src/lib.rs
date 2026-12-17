#![no_std]

//! Price oracle fed by the Juazeiro relayer.
//!
//! v1 emits `("price", round) -> price`.
//! v2 (cargo feature `v2`) emits `("price", round) -> (price, ledger_timestamp)`.
//! The `submit` signature is identical in both versions, so the relayer keeps
//! writing across an in-place upgrade; only the event payload changes.
//!
//! A round is the unix time (seconds) the price was observed at. The contract checks it against
//! the ledger clock, so no value the relayer sends can push the feed out of reach (a far-future
//! round would otherwise make every later round "stale") and an old reading cannot land as new.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, Address,
    BytesN, Env,
};

/// How far ahead of the ledger clock a round may be (clock skew between relayer and network).
pub const MAX_FUTURE_SECS: u64 = 30;
/// How old an observation may be when it lands. Older readings are refused, not backfilled.
pub const MAX_AGE_SECS: u64 = 300;

#[contracttype]
enum DataKey {
    Admin,
    Relayer,
    LastRound,
    LastPrice,
    Paused,
    PendingAdmin,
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
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Relayer, &relayer);
        env.storage().instance().set(&DataKey::LastRound, &0u64);
        env.storage().instance().set(&DataKey::LastPrice, &0i128);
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

        env.storage().instance().set(&DataKey::LastRound, &round);
        env.storage().instance().set(&DataKey::LastPrice, &price);
        env.storage().instance().extend_ttl(50_000, 100_000);

        #[cfg(not(feature = "v2"))]
        env.events().publish((symbol_short!("price"), round), price);
        #[cfg(feature = "v2")]
        env.events().publish(
            (symbol_short!("price"), round),
            (price, env.ledger().timestamp()),
        );
        Ok(())
    }

    pub fn last_round(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::LastRound)
            .unwrap_or(0)
    }

    pub fn latest(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::LastPrice)
            .unwrap_or(0)
    }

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
        RelayerChanged { old, new: new_relayer }.publish(&env);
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
        AdminChanged { old, new: pending }.publish(&env);
        Ok(())
    }

    /// Admin-gated in-place upgrade, called by `ctg upgrade`.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::admin(env.clone()).require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }
}

impl OracleContract {
    fn set_paused(env: Env, paused: bool) {
        Self::admin(env.clone()).require_auth();
        env.storage().instance().set(&DataKey::Paused, &paused);
        PausedChanged { paused }.publish(&env);
    }
}

#[cfg(test)]
mod test {
    use super::*;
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
        let env = Env::default();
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
}
