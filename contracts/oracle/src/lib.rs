#![no_std]

//! Price oracle fed by the Juazeiro relayer.
//!
//! v1 emits `("price", round) -> price`.
//! v2 (cargo feature `v2`) emits `("price", round) -> (price, ledger_timestamp)`.
//! The `submit` signature is identical in both versions, so the relayer keeps
//! writing across an in-place upgrade; only the event payload changes.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env,
};

#[contracttype]
enum DataKey {
    Admin,
    Relayer,
    LastRound,
    LastPrice,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OracleError {
    /// `round` is not greater than the last accepted round (replay or stale submit).
    StaleRound = 1,
    /// Price must be positive.
    InvalidPrice = 2,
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

    /// Publishes `price` for `round`. Rounds must strictly increase, which makes a
    /// resubmitted transaction a no-op failure instead of a duplicate write.
    pub fn submit(env: Env, round: u64, price: i128) -> Result<(), OracleError> {
        let relayer: Address = env.storage().instance().get(&DataKey::Relayer).unwrap();
        relayer.require_auth();

        if price <= 0 {
            return Err(OracleError::InvalidPrice);
        }
        let last: u64 = env
            .storage()
            .instance()
            .get(&DataKey::LastRound)
            .unwrap_or(0);
        if round <= last {
            return Err(OracleError::StaleRound);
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

    /// Admin-gated in-place upgrade, called by `ctg upgrade`.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    fn setup() -> (Env, OracleContractClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let relayer = Address::generate(&env);
        let id = env.register(OracleContract, (admin, relayer));
        let client = OracleContractClient::new(&env, &id);
        (env, client)
    }

    #[test]
    fn submit_updates_latest() {
        let (_env, client) = setup();
        client.submit(&1, &1_234);
        assert_eq!(client.latest(), 1_234);
        assert_eq!(client.last_round(), 1);
    }

    #[test]
    fn replayed_round_is_rejected() {
        let (_env, client) = setup();
        client.submit(&1, &1_234);
        assert_eq!(
            client.try_submit(&1, &9_999),
            Err(Ok(OracleError::StaleRound))
        );
        assert_eq!(client.latest(), 1_234);
    }

    #[test]
    fn non_positive_price_is_rejected() {
        let (_env, client) = setup();
        assert_eq!(
            client.try_submit(&1, &0),
            Err(Ok(OracleError::InvalidPrice))
        );
    }
}
