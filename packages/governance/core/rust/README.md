# Anarchitects Governance Core for Rust

This development crate exposes the built-in Governance rule pack ID. The
existing TypeScript package supplies the full Governance Core 0.4.4 API.

Use Rust and Cargo 1.100.1. In a Cargo application's manifest, add a path
dependency pointing to this directory in a Community checkout.

```toml
[dependencies]
anarchitects-governance-core = { path = "../anarchitecture-community/packages/governance/core/rust" }
```

```rust
use anarchitects_governance_core::CORE_BUILT_IN_RULE_PACK_ID;

fn main() {
    println!("{CORE_BUILT_IN_RULE_PACK_ID}");
}
```

`cargo run` prints `core`. The crate uses the Rust standard library, has no
optional features and needs no Node installation. The tested development lane
is Apple Silicon macOS. Pin the checkout when sharing builds. This candidate
is available from source and local Cargo archives. Report issues through the
[Community tracker](https://github.com/anarchitects/anarchitecture-community/issues).
The archive includes the Apache-2.0 license and attribution in LICENSE and NOTICE.
