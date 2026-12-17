# Governance Core Cargo workspace

Cargo resolves, compiles, tests and packages the native library from the
repository root. The private Node-API adapter links that library. Nx tracks
those projects and their relationship to the existing npm build.

| Nx project             | Project root under `packages/governance/core` | Identity and output                                                                                                           |
| ---------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `governance-core-rust` | `rust`                                        | Cargo candidate `anarchitects-governance-core`; release rlib in `dist/native/` and versioned crate archive in `dist/package/` |
| `governance-core-napi` | `bindings/napi`                               | Private `anarchitects-governance-core-napi`; loadable `dist/native/governance-core.node`                                      |
| `governance-core`      | `.`                                           | Existing `@anarchitects/governance-core@0.4.4`; JavaScript and declarations in `dist/`                                        |

The crate name returned 404 from crates.io on 16 December 2026. Recheck
availability before publication. Each Cargo manifest disables publication.
The native library normalizes adapter results, evaluates the built-in rule
pack and assembles assessment artifacts. The private binding exposes the pack ID and the assessment stages used by the
Node host. The npm package continues to ship its TypeScript implementation. The [compatibility baseline](core-0.4.4-reference.md)
defines the behavior for the semantic port.

## Local development

Use Rust and Cargo 1.100.1. Workspace defaults select only the native library.
Its default feature set is empty. The private binding pins Node-API v10.
For a first workspace build, fetch the locked dependencies. Subsequent
commands below run offline. The standalone application example uses Cargo and `serde_json` to normalize
a workspace with a technology-owned extension. [Rust crate README](../../packages/governance/core/rust/README.md)

```sh
cargo fetch --locked
cargo metadata --frozen --format-version 1
cargo build --frozen
cargo test --frozen
cargo package --frozen -p anarchitects-governance-core
```

Local changes require `--allow-dirty` for a development archive. Cargo
verifies the packaged crate by compiling it. Dev and release builds disable
incremental compilation, tests inherit the dev profile, and the release
profile uses optimization level 3.

The Nx development lane uses Apple Silicon macOS, the macOS SDK, Python
3.11+ and the pinned Rust toolchain. The Node smoke check was exercised on
Node 24.24.0 with the repository's Yarn install. Run from the repository root.

```sh
export NX_NO_CLOUD=true
yarn nx run governance-core-rust:cargo-metadata
yarn nx run-many -p governance-core-rust,governance-core \
  -t cargo-test,cargo-package,test-native-binding --parallel=3
```

`test-native-binding` requires the ordinary npm build and the private
`cargo-build`, which requires the native `cargo-build`. Ordinary npm builds
and consumer tests retain their existing prerequisites. The two build targets
materialize only their release libraries. Each Cargo invocation owns a
temporary target directory and Cargo home, shares downloaded registry archives
and removes its scratch directory on exit. Package and metadata targets run
fresh to report the current Git provenance and resolution paths.

## Workspace conformance

The native Cargo tests read the same nine workspace cases as the TypeScript
reference replay. They cover input precedence, ordering, generated ID
collisions, dangling references, capability and diagnostic data, provenance
and malformed inputs. The checkpoint case carries a SHA-256 digest and its
original UTF-8 text, including a decomposed accent and a CRLF terminator.
The native test compares those bytes directly.

## Native policy and assessment

The Cargo suite also replays 29 policy, assessment, snapshot and handoff cases.
The fixtures preserve rule ordering, asset applicability, exception lifecycle,
weighted scores, Unicode comparisons, signal digests and scoped AI payloads.
A workspace with no nodes and an unowned, undocumented project can both score 67. Only the latter produces ownership and documentation findings under the
reference profile. Consumers can inspect the violations, signals and
measurements alongside the score. The crate README exercises this path from
normalized input to a complete assessment in a standalone Cargo application.

## Verification and CI

On 16 December 2026 the following checks ran locally on
`aarch64-apple-darwin` with macOS 27.2.1 and SDK 27.3.

- Cargo built and tested the native crate and verified its archive. A fresh
  Cargo application ran the archived README example with Node, npm and Nx
  absent from its executable path. The original #803 example printed `core`.
  The #804 example checked an opaque dbt extension and a dangling relation,
  then printed the workspace ID `shop`.
- Nx retained the npm project's 36 existing target names. A Rust source change
  selected 10 projects, including the binding, npm project and all seven
  previous direct dependents. Binding-only and npm-only changes selected nine
  and eight respectively. Changes to `Cargo.toml`, `Cargo.lock` and
  `rust-toolchain.toml` selected all ten. Replay selection with
  `yarn nx show projects --affected --files=Cargo.lock --json`.
- With three local task slots, the build, test and package tasks used separate
  directories. Moving both native outputs aside and rerunning
  `test-native-binding` restored the rlib and addon byte-for-byte from local
  cache and exercised the restored addon against npm.
- Individual edits to the lockfile, workspace release profile, crate features
  and toolchain manifest invalidated both compiled tasks. An alternate local
  tool path and SDK identity also forced both tasks to execute. The cache
  fingerprint includes the checkout, Cargo, rustc, host, sysroot, compiler,
  linker and SDK. Returning to the original inputs restored both artifacts.

Community's workspace CI runs graph-selected lint, test, build and typecheck
on Ubuntu. The native targets have distinct names and the qualified local
lane is opt-in. The distributed Editor.js job has its own execution identity
and workload. Hosted native verification, remote cache restoration, DTE
equivalence and additional host lanes remain outstanding. Before enabling
them, qualify the actual runner, frozen dependency cache, disjoint outputs,
failure propagation and checked-out SHA attribution under the repository's
[CI contract](../main-branch-protection.md).

## Executable rules and extension callbacks

The private [Node assessment host](../../packages/governance/core/host/assessment.mjs)
accepts the same assessment input and registry created by the 0.4.4 TypeScript
registration helpers. JavaScript retains the closures, host context, capability
registry and versioned extension payloads. Rust normalizes adapter input, applies
built-in policy and exceptions, selects and orders signals, calculates metrics,
and builds the final assessment. Both the Cargo-only assessment and the Node
host use the same Rust stages.

Registration, workspace enrichers and rules inside `evaluateRulePack` run in
sequence. Within each provider phase, the host starts extension rule packs,
signal providers or metric providers concurrently. It collects their results
in registration order. A thrown error or rejected promise rejects the assessment
with the original reason. Registration failures carry the released structured
diagnostics. The existing JavaScript evaluator and caller-supplied sort
comparators execute on the host.

To compare the candidate with the released npm implementation on the local
development lane, run the binding target, then replay the verified archive.

```sh
NX_NO_CLOUD=true yarn nx run governance-core:test-native-binding
node tools/fixtures/verify-governance-core-reference.mjs /tmp/governance-core-0.4.4.tgz --native
```

The Cargo-only entry point reports an error for an executable registry with a
host context. Registered callbacks and opaque expansion payloads can contain
JavaScript functions in the Node host. The host also retains custom violation
details. A function inside conformance finding metadata survives on the signal
returned by 0.4.4. The private candidate raises a `TypeError` when that metadata
crosses into native assessment for signal derivation. Before switching this
input to native execution, the npm facade must retain the released behavior or
obtain separate owner review for a versioned migration. The published entry
point continues to use the TypeScript implementation.
