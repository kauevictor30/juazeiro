# juazeiro

Minimal Caatinga project with a Soroban contract stub (no frontend template).

## Workflow

```bash
npm install
npm test
npx ctg doctor
npx ctg build app
npx ctg deploy app --source <identity>
npx ctg read app.version
npx ctg read app.hello
```

## Tests

Run the Rust contract tests from the project root:

```bash
npm test
# or directly:
cargo test --manifest-path contracts/app/Cargo.toml
```

## Contract

- `hello()` — read-only; returns Soroban Symbol `hello`
- `version()` — read-only; returns `1`

Use `ctg read` for read-only methods. Use `ctg invoke` only after you add state-changing methods to the contract.

## TypeScript bindings (optional)

This scaffold has no frontend, so `ctg generate` is not configured. To generate a typed
client for the contract, add a `frontend` section to `caatinga.config.ts`:

```ts
  frontend: {
    bindingsOutput: "./src/contracts/generated"
  }
```

Then run `npx ctg generate app`.

Soroban `Symbol` parameters are generated as TypeScript `string` values with host-specific restrictions — see the Caatinga docs on [Soroban types](https://github.com/caatinga/caatinga/blob/main/docs/soroban-types.md).

Edit `contracts/app/src/lib.rs` to customize the contract. Add a frontend later with `@caatinga/client` and your chosen UI stack.
