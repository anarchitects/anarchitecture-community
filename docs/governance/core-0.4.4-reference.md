# Governance Core 0.4.4 behavior reference

**Historical record.** Run these checks only in the [original snapshot](https://github.com/anarchitects/anarchitecture-community/tree/9285dc5d9a8e96aa9554b7a58e82225b6163e37b). For current use see [Core support](../../packages/governance/core/README.md).

The reference implementation is the JavaScript and declarations shipped in
`@anarchitects/governance-core@0.4.4`. Its npm `gitHead` matches the
`governance-core@0.4.4` release tag. The downloaded archive matched npm's
SHA-512. Community source and consumers were inspected at `d812b763` for the
concurrent architecture-governance work. Between the release commit and that
revision, the Core package changed Nx test and TypeScript configuration only.
Use a new fixture version for separately accepted contract evolution.
[Release and source identities](https://github.com/anarchitects/anarchitecture-community/blob/9285dc5d9a8e96aa9554b7a58e82225b6163e37b/packages/governance/core/tests/conformance/v1/release.json)

## Replay the reference

From the repository root with its Yarn dependencies installed, Node 24.24.0 and
`tar`, download the archive or use an existing local copy. Verification is
offline once the archive is present.

```sh
curl -fLo /tmp/governance-core-0.4.4.tgz https://registry.npmjs.org/@anarchitects/governance-core/-/governance-core-0.4.4.tgz
node tools/fixtures/verify-governance-core-reference.mjs /tmp/governance-core-0.4.4.tgz
NX_NO_CLOUD=true yarn nx run governance-core:test
```

The first check hashes the archive, imports the package by its public name in a
temporary consumer, follows the released root declarations, and replays the
cases. The Nx test exercises the same cases against the checkout. This
distinction matters because the Community lock resolves Core through the
workspace. The expected release result is 330 named exports and 43 cases.
The native crate replays nine normalization cases and 29 policy, assessment,
snapshot and handoff cases. Five cases exercise host registration and capabilities.

## Public surface and migration boundary

The [export inventory](https://github.com/anarchitects/anarchitecture-community/blob/9285dc5d9a8e96aa9554b7a58e82225b6163e37b/packages/governance/core/tests/conformance/v1/exports.json)
lists every root name grouped by its defining declaration file. The groups are
lookup keys for the table below. Consumers import from the package root.
`values` lists the 120 runtime exports, including classes usable as types.
`types` lists the 210 type-only names. The manifest also exposes
`./package.json`. The unmodified declarations, including signatures, overloads,
generic constraints and optional fields, are available in the pinned archive.

| Declaration group                                                         | Behavior to preserve in the port or host                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/model`, `core/adapter`, `core/graph`                                | Portable workspace, node, relation, reference, evidence and normalization contracts. Preserve alias exports, defaults, input precedence, generated relation IDs and duplicate handling. Hosts implement adapter `probe` and `loadWorkspace`.                                                                                           |
| `core/evaluation/profile`, `documentation`, `built-in-*`                  | Portable defaults, layer/domain allowlists, applicability, built-in pack identity, ordered violations, references and recommendations. Preserve both call forms of `evaluateGovernancePolicies`.                                                                                                                                       |
| `core/evaluation/rules`, `rule-engine`                                    | Rule context, findings and conformance/drift outputs are portable. The TypeScript host must support executable rules and packs, await callbacks in order and propagate their failures.                                                                                                                                                 |
| `core/evaluation/signals`, `signal-builders`                              | Portable graph, conformance and policy signals. Preserve ordering, deduplication, timestamp normalization and the exact UTF-8 bytes consumed for identity hashes.                                                                                                                                                                      |
| `core/evaluation/metrics`, `health`, `assessment`, `assessment-artifacts` | Portable measurements, score rounding, thresholds, explainability, exceptions and assessment assembly. Preserve the asynchronous artifact entry point and its optional extension dispatch. Hosts supply runtime context and time where supported.                                                                                      |
| `core/diagnostics`                                                        | Portable exception matching and lifecycle, snapshot metadata, drift deltas, delivery impact and report data. Hosts persist snapshots, choose the reference clock and render reports.                                                                                                                                                   |
| `core/ai`                                                                 | Preserve scope, ranking, truncation, summaries and handoff payloads. Some request constructors stamp the current clock. Test their timestamp separately from deterministic content. Provider invocation and credentials belong to the host. A caller-supplied comparator in `sliceGovernancePayloadItems` is executable host behavior. |
| `extensions/capabilities`, `diagnostics`, `model-expansions`              | Preserve registry order and duplicate errors, structured diagnostics, qualified IDs and versioned opaque payloads. Each extension owns the interpretation of its data.                                                                                                                                                                 |
| `extensions/contracts`, `runtime`                                         | Preserve the TypeScript registration and invocation contracts, callback lifetimes, ordered results, rejection propagation and diagnostic-bearing errors. The host resolves modules. `GovernanceExtensionHost` is a root type; the runtime host class is internal.                                                                      |

[ADR 0001](../adr/0001-governance-package-boundaries.md) keeps Nx, discovery and
CLI I/O outside Core. [ADR 0002](../adr/0002-governance-core-multi-technology-canonical-model.md)
establishes the technology-neutral graph and describes a phased compatibility
period. [The later removal](https://github.com/anarchitects/anarchitecture-community/commit/df6a66a63bfe8fee6a56bd2d6fc6aa8c71c88d83)
and the released declarations establish the 0.4.4 surface. It uses nodes and
relations; the former project/dependency input types are absent.
[ADR 0003](../adr/0003-governance-core-adapter-extension-host-boundaries.md)
assigns canonical semantics to Core, extraction to adapters, interpretation to
extensions, and configuration routing to hosts. Governance owns its graph.
[The Modeling reuse decision](https://github.com/anarchitects/anarchitecture-community/issues/780)
covers any proposed change of that ownership or dependency.

## Reading the conformance cases

Each [v1 case](https://github.com/anarchitects/anarchitecture-community/blob/9285dc5d9a8e96aa9554b7a58e82225b6163e37b/packages/governance/core/tests/conformance/v1/cases.json)
has a stable ID, an operation, positional JSON arguments and either an expected
JSON value or an error. Compare arrays in order, retain explicit nulls, and
compare object members by name. JavaScript properties with value `undefined`
are omitted on the JSON boundary. Inputs outside declared TypeScript types
record observable JavaScript behavior separately from the supported type shape.

Most operations call the named public export directly. `listCapabilities`
constructs a registry from the first argument and calls `list()`.
`registeredRulePacks` registers one async rule pack per supplied ID, calls
`evaluateGovernanceRulePacks` and uses the boolean argument to request a rejected
callback. The fixtures store its outputs and structured errors as data. `evaluateCorePack`
invokes the shipped `coreBuiltInRulePack` through `evaluateRulePack`. Assessment
cases encode the host's optional `asOf` date as an ISO timestamp.

The cases capture the following release behavior.

- Repeated node and relation IDs replace the stored value at the first insertion
  position. A missing target survives normalization. Optional fields distinguish
  explicit null from omission, and extension payloads retain unknown data.
- The policy case reports missing ownership and documentation separately. An empty
  inventory produces six measurements and a health score of 67 in this release.
  Preserve these observations without treating them as proof of compliance.
- Equal-weight scores of 70 and 71 round to 71. Offset timestamps normalize to UTC;
  the selected invalid timestamp maps to the Unix epoch. Snapshot comparisons
  preserve fractional deltas.
- `signalIdentityUtf8` holds the exact text to encode as UTF-8, including JSON
  quotes and Unicode when present. SHA-256 over these bytes yields the first
  twelve hex digits of the signal ID. Reformatting a parsed object can change
  the ID even when values compare equal.
- A duplicate extension ID rejects with structured diagnostics, a rejected rule
  propagates its original error type, and successful custom findings retain pack
  order and attribution. A handoff preserves supplied analysis and metadata;
  a mismatched request kind fails explicitly.

## Consumer revisions

| Source revision                                      | Consumers and declared Core dependency                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Community `d812b7634e259ef63a5dc1de68dd595032fea6a8` | CLI 0.6.3, TypeScript adapter 0.4.4 and extension 0.2.4, dbt adapter 0.1.10, extension 0.1.11 and runtime 0.1.8 each declare `^0.4.4`.     |
| Plugins `3d7e9cd41b382f1345361e0acf994b4224d92125`   | Nx Governance host 0.13.0, Nx adapter 0.3.0 and Nx extension 0.2.0 each pin Core exactly at 0.4.1. The Plugins lock resolves that version. |

These are consumer source baselines. Packed Rust-backed consumer qualification
belongs to [#807](https://github.com/anarchitects/anarchitecture-community/issues/807).
The Python/dbt host reaches composition through its process contract.

## Lessons from Modeling's published artifacts

Modeling verified independent installs, release digests, binding payloads and
rollback to a known prior lock on its admitted lanes. Its recovery evidence
distinguishes equivalent decoded values from exact serialized checkpoint bytes.
Governance can reuse that method for comparison and rollback. It needs its own
evidence for executable JS extensions, signal digest inputs and the supported
consumer versions above. Modeling’s native, Node and browser results establish
only the lanes and artifacts it actually exercised. Python/dbt needs its own
end-to-end installation and execution proof.
[Published results and recovery](https://github.com/anarchitects/anarchitecture-modeling/issues/209) ·
[Governance handoff](https://github.com/anarchitects/anarchitecture-community/issues/780#issuecomment-7773098746)

For subsequent release work, retain the separate Cargo and npm identities, use
Nx for version intent and Cargo for crate packaging, and verify documentation
and payloads from the actual archives. Modeling found a crate README stub in
the published archive and a delay between npm availability and its provenance
response. Verify the served documentation and reconcile delayed attestations
through read-only checks. Community’s release and adoption decisions stay with
their respective owners.
[Modeling Cargo release route](https://github.com/anarchitects/anarchitecture-modeling/blob/6ee2fc57f90860162492f72c697939b663375409/docs/cargo-release.md)
