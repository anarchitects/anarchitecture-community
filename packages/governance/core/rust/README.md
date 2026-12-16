# Anarchitects Governance Core for Rust

This development crate normalizes adapter-supplied workspace data using the
published Governance Core 0.4.4 contract. It also exposes the built-in rule
pack ID. The TypeScript package supplies the full Governance Core API.

Use Rust and Cargo 1.100.1. In a Cargo application's manifest, add a path
dependency pointing to this directory in a Community checkout. The example uses
`serde_json` to construct the adapter input.

```toml
[dependencies]
anarchitects-governance-core = { path = "../anarchitecture-community/packages/governance/core/rust" }
serde_json = "1"
```

```rust
use anarchitects_governance_core::normalize_workspace;
use serde_json::json;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let envelope = json!({
        "extensionId": "dbt:catalog",
        "contractVersion": "1",
        "data": {"columns": ["amount", "currency"]}
    });
    let workspace = normalize_workspace(&json!({
        "workspaceId": "shop",
        "nodes": [{"id": "orders", "extensions": {"dbt:catalog": envelope}}],
        "relations": [{"sourceNodeId": "orders", "targetNodeId": "warehouse"}]
    }))?;

    assert_eq!(workspace.nodes[0].kind, "unknown");
    assert_eq!(workspace.nodes[0].provenance.extensions.as_ref().unwrap()["dbt:catalog"], envelope);
    assert_eq!(workspace.relations[0].id, "canonical:orders->warehouse:unknown:0");
    println!("{}", workspace.id.as_str().unwrap());
    Ok(())
}
```

`cargo run` prints `shop`. Normalization retains dangling references and
preserves the first position of a repeated ID with its last value. Optional
wire fields use `Option<Value>` to distinguish an omitted field from an explicit
JSON null. Diagnostics carry the original reference data. To read a declared
reference, deserialize it as `GovernanceRuntimeReference`. Pass digest-bound
evidence as its original text or bytes inside the payload.

The tested development lane is Apple Silicon macOS. Pin the checkout when sharing builds. This candidate
is available from source and local Cargo archives. Report issues through the
[Community tracker](https://github.com/anarchitects/anarchitecture-community/issues).
The archive includes the Apache-2.0 license and attribution in LICENSE and NOTICE.
