import { defineConfig } from "@caatinga/core";

// Public addresses only (G...). Secrets stay in the Stellar CLI keystore / secret manager.
const ADMIN = "GCD7NLFT3JATASZ56VZW7E43JZHT2SOYQCAJZVR3SQR3LP5SXJTLHFHJ"; // identity: deployer
const RELAYER = "GDNAHXDGXQW2DDKGAWM6SSZEW6LNDEZCKZDDZUIFXL7B3ZUQKOZYYY3F"; // identity: backend-server

export default defineConfig({
  project: "juazeiro",
  defaultNetwork: "testnet",
  contracts: {
    oracle: {
      path: "./contracts/oracle",
      wasm: "./contracts/oracle/target/wasm32v1-none/release/oracle.wasm",
      // buildFeatures takes raw `stellar contract build` flags. Set ["--features", "v2"] and run `ctg upgrade oracle` to ship v2 in place.
      buildFeatures: ["--features", "v2"],
      deployArgs: { admin: ADMIN, relayer: RELAYER }
    }
  },
  smoke: {
    reads: [
      { contract: "oracle", method: "version", expect: "2" },
      { contract: "oracle", method: "last_round", expect: { matcher: "reachable" } }
    ]
  },
  networks: {
    testnet: {
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015"
    }
  }
});
