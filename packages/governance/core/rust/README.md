# Anarchitects Governance Core for Rust

This development crate normalizes adapter-supplied workspace data using the
published Governance Core 0.4.4 contract. It evaluates the eight built-in rules
and builds signals, measurements, health, assessments, snapshots and AI handoffs. The TypeScript package supplies the full Governance Core API.

Use Rust and Cargo 1.100.1. In a Cargo application's manifest, add a path
dependency pointing to this directory in a Community checkout. The example uses
`serde_json` to construct the adapter input.

```toml
[dependencies]
anarchitects-governance-core = { path = "../anarchitecture-community/packages/governance/core/rust" }
serde_json = "1"
```

```rust
use anarchitects_governance_core::{assessment::assessment_artifacts, normalize_workspace};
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
    let artifacts = assessment_artifacts(&json!({
        "workspace": workspace,
        "profile": {
            "name": "shop-policy", "layers": [], "allowedDomainDependencies": {},
            "ownership": {"required": true}, "metrics": {},
            "health": {"statusThresholds": {"goodMinScore": 85, "warningMinScore": 70}}
        }
    }))?;
    let findings = artifacts["violations"].as_array().unwrap();
    assert_eq!(findings[0]["ruleId"], "ownership-presence");
    assert_eq!(findings[1]["ruleId"], "documentation-gap");
    assert_eq!(artifacts["assessment"]["health"]["score"], 67);
    assert_eq!(artifacts["measurements"].as_array().unwrap().len(), 6);
    println!("{} findings", findings.len());
    Ok(())
}
```

`cargo run` prints `2 findings`. Normalization retains dangling references and
preserves the first position of a repeated ID with its last value. Optional
wire fields use `Option<Value>` to distinguish an omitted field from an explicit
JSON null. Diagnostics carry the original reference data. To read a declared
reference, deserialize it as `GovernanceRuntimeReference`. Pass digest-bound
evidence as its original text or bytes inside the payload.

Use `assessment::assessment_artifacts` with a canonical `workspace` or a
`workspaceAdapterResult`. Pass `graphSnapshot.extractedAt` and `asOf` as UTC
timestamps for reproducible signal IDs and exception lifecycle evaluation.
`policy::evaluate_policies` and `policy::evaluate_builtin_pack` expose the
released policy and registered-pack ownership applicability, respectively.
The assessment includes active findings, suppressed and reactivated findings,
signals, measurements, recommendations and health. Inspect findings and
measurement metadata when evaluating missing evidence. The `snapshot` module
builds and compares metric snapshots. The `handoff` module scopes root-cause,
drift and scorecard requests and packages caller-supplied analysis.

The tested development lane is Apple Silicon macOS. Pin the checkout when sharing builds. This candidate
is available from source and local Cargo archives. Report issues through the
[Community tracker](https://github.com/anarchitects/anarchitecture-community/issues).
The archive includes the Apache-2.0 license and attribution in LICENSE and NOTICE.
