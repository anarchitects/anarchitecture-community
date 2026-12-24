# Governance Core release candidates

**Historical record.** Run these checks only in the [original snapshot](https://github.com/anarchitects/anarchitecture-community/tree/9285dc5d9a8e96aa9554b7a58e82225b6163e37b). For current use see [Core support](../../packages/governance/core/README.md).

The first Cargo and Rust-backed npm candidates use the Governance implementation
at [the #833 merge](https://github.com/anarchitects/anarchitecture-community/commit/38ff78504c96c4f3eb377e4929ba48ae80c28ada).
The npm input is the archive qualified in [#807](https://github.com/anarchitects/anarchitecture-community/issues/807).
The [release controls](../release-controls.md) govern any subsequent publication.

| Distribution                                   | Proposed Git tag             | Qualified consumer                                                          |
| ---------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------- |
| crates.io `anarchitects-governance-core@0.0.1` | `governance-core-rust@0.0.1` | Cargo-only application on Apple Silicon macOS with Rust and Cargo 1.100.1   |
| npm `@anarchitects/governance-core@0.4.5`      | `governance-core@0.4.5`      | Compiler-free installation on macOS arm64 with Node 24.24.0 and Node-API 10 |

The npm release history runs from 0.0.1 through 0.4.4. Nx 24.0.6 proposed
0.4.5 from that history. It also proposed the following dependent versions
under the existing workspace policy. Their complete changes and history appear
in `versions.json`. This rehearsal produces archives for the two Core projects.

| Dependent Nx project            | Proposed version |
| ------------------------------- | ---------------- |
| governance-adapter-dbt          | 0.1.11           |
| governance-adapter-typescript   | 0.4.5            |
| governance-extension-dbt        | 0.1.12           |
| governance-extension-typescript | 0.2.5            |
| governance-runtime-dbt          | 0.1.9            |
| governance-cli                  | 0.6.4            |
| governance-host-dbt             | 0.0.11           |

The Cargo project has its own first-release identity. Preparation checks the
crate name on crates.io and checks tags and GitHub Releases. It invokes Nx's
public ReleaseClient and local Cargo VersionActions in dry-run mode. A
disposable checkout stages the semantic crate for crates.io and packages it
with frozen Cargo resolution. The private Node-API crate remains a build
input. The npm candidate reuses the #807 addon, JavaScript and declarations
byte for byte. Its manifest and README describe the proposed version,
installation lane and `next` channel.

## Historical #808 archive evidence

Two independent packaging runs on the qualified host produced identical bytes.
The crate's extracted README example returned `2 findings`. The npm README
quick start printed `package:api` and `dependency` in clean candidate and
rollback installs. The #807 consumer verifier passed all 43 shared cases,
checked the 330 named runtime/type exports and callback failures, and traced
native calls from the TypeScript and dbt CLI cases, dbt runtime and Nx host.
The Nx host used a disposable override for its 0.4.1 Core dependency.

| Archive                                    | SHA-256                                                            |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `anarchitects-governance-core-0.0.1.crate` | `1faefd60e4a4345c0f12bbfc79e795f36dff535b35130c827b01276ccb9b213c` |
| `anarchitects-governance-core-0.4.5.tgz`   | `8aeb0c0e6f1244c50100ea70b6e1f4802759dc998064b1d9fc076987a62f9de0` |

The local #808 handoff receipt has SHA-256
`5086a3a14ba066807d78c798c84c39c20baf5ef8ea62e1095029eb907ddd8692`.
A fresh preview records its own history observation time and receipt digest.

## Prepare and retain the archives

Use the repository's pinned Yarn, Node and Rust tools, Python 3.11.4 or newer
with `tomllib` and tar extraction filters, a populated Cargo dependency cache,
and a Git checkout with full history and current tags. The version preview
reads public registries and GitHub release history. Configure read access for
`gh`. Start in the repository root with installed workspace dependencies.

Obtain the qualified #807 tarball from the original handoff and the released
archive from the [0.4.4 rollback reference](core-0.4.4-reference.md). Both
report version 0.4.4. The command checks their distinct SHA-512 digests.
Set `QUALIFIED_807` and `PUBLISHED_044` to those files.

```sh
export NX_NO_CLOUD=true NX_DAEMON=false
yarn nx run-many -t build -p governance-cli,governance-runtime-dbt,governance-adapter-typescript,governance-extension-typescript,governance-adapter-dbt,governance-extension-dbt
bundle=release-payload/governance-808
python3 tools/governance-cargo/release-candidates.py prepare \
  "$QUALIFIED_807" "$PUBLISHED_044" "$bundle"
```

Choose a fresh output directory for each preparation. A failed attempt can
leave diagnostic files. A successful attempt prints the SHA-256 of
`receipt.json` after verification finishes. Retain the **whole directory**
and its independently recorded receipt digest. This includes the archives,
both input tarballs, Nx preview, Cargo staging patch, tool and lockfile
identities, per-file hashes, consumer results and recovery evidence. Keep
the handoff in owner-controlled storage before cleaning build output.
A local receipt records build provenance. Signed registry provenance and
publicly rendered package pages can be verified after authorized publication.

## Rehearse interrupted delivery and rollback

The preparation simulates delivery of the crate followed by an interruption.
Retry verifies the crate bytes and writes the missing npm archive. A further
retry after a lost acknowledgement writes zero files. A conflicting archive
at an existing identity stops recovery. The simulation uses a local directory.

To reconcile another local delivery, set `RECEIPT_SHA256` to the digest
recorded at handoff. Supply an empty directory or the directory from a prior
attempt. The result lists only the files written by this invocation.

```sh
python3 tools/governance-cargo/release-candidates.py recover-local \
  "$bundle/receipt.json" "$RECEIPT_SHA256" /tmp/governance-registry-rehearsal
```

On an interrupted production operation, the authorized operator first reads
each registry independently and compares downloaded bytes with the original
receipt. Preserve a matching upload. Stop on any conflicting version, digest
or provenance. Resume only missing operations covered by the original owner
decision. If npm serves the bytes before its attestation, retry the attestation
read and retain the upload receipt. [Modeling recovery evidence](https://github.com/anarchitects/anarchitecture-modeling/issues/209)

For a consumer rollback, run `npm install --save-exact /absolute/path/to/inputs/published-0.4.4.tgz`
in the consumer and commit its updated lockfile through its normal process.
The verifier checks the lockfile integrity, repeats the CLI, dbt runtime and
Nx operations in fresh processes, and checks that the restored implementation
reproduces the findings and health results. A separate clean install executes
the README example against the released bytes. There is no previously published
Governance crate to restore.

## Publication prerequisites

Johan owns the exact release decision under [#809](https://github.com/anarchitects/anarchitecture-community/issues/809).
The #808 npm artifact restricted installation to a single native lane. The
owner approved a portable 0.4.5 on `next` for #809 to preserve the install
contract of consumers that already use `^0.4.4`.

For production, verify crates.io ownership or first-publish capability,
publisher and environment controls for both registries, an approved
exact-archive Cargo route, and the final versioned source and controller
identities. Reconcile all dependency changes, obtain required checks for the
final candidate, bind the retained bytes to that evidence, and obtain owner
approval for the exact versions, digests and channels. Source or artifact
changes require renewed verification. Consumer adoption remains with the
respective owners.

### Protected handoff for #809

The #809 npm archive includes the #808 JavaScript, declarations and addon.
The root export selects the native host on macOS arm64 with Node 24.24.0
when native addons and synchronous ESM loading are available. Other
environments use the JavaScript implementation. A native loader rejection
also selects JavaScript before any application code or rule callback runs.

To reproduce the successor bundle, build the consumer projects as above and
run this command on the qualified host with a fresh output directory.

```sh
python3 tools/governance-cargo/release-candidates.py prepare-portable \
  release-payload/governance-808 release-payload/governance-809
```

| #809 retained file                         | SHA-256                                                            |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `anarchitects-governance-core-0.4.5.tgz`   | `336c145c007f7b6f1dd274f3f749ee6a750c94818d686a789dadc8d551a8dd0d` |
| `anarchitects-governance-core-0.0.1.crate` | `1faefd60e4a4345c0f12bbfc79e795f36dff535b35130c827b01276ccb9b213c` |
| `receipt.json`                             | `ac44e63b4a6beb03583bfb404e4bc67550fce1a24ea7f115e2c5e259c8dbba4c` |

Clean native and JavaScript consumers passed the 43 shared cases. The native
consumer also exercised TypeScript, dbt and Nx integrations and rollback. A
clean Linux x64 Node 24.24.0 container installed the final tarball offline
with strict engine checks and verified both ESM and CommonJS access.

Prepare the ordinary version request on a clean checkout with
`--projects=governance-core`. Supply compatibility reviews for Core and
all seven Nx dependents, plus `governance-core-rust` with
`minimumBump: none` and the owner's first-publication evidence. Review the
generated manifests, changelogs, Python runtime pin and Core's `next` channel.
The two Core archives are the publication scope. The seven dependent version
changes are recorded for owner review and need their own publication decisions.

Include these exact files from the qualified #809 handoff under
`.release/governance-809/` in the version PR. The producer uses the files
from the reviewed Git tree.

- `receipt.json`, `versions.json`, `cargo-staging.patch` and `npm-qualification.log`
- `anarchitects-governance-core-0.0.1.crate` and `anarchitects-governance-core-0.4.5.tgz`
- `inputs/published-0.4.4.tgz` for the clean-consumer rollback

After integration and successful CI on that exact commit, select
`governance` in **Prepare release record** and supply the CI run ID. The
macOS arm64 job uses Node 24.24.0, compares the retained inputs with the
reviewed receipt, repeats the Cargo and npm version previews, and exercises
the retained npm archive and rollback with the final dependent packages.
Review the recorded effects, gates, archive hashes and consumer evidence
before approving the release dispatch for its artifact ID and record digest.

Configure the npm trusted publisher for this repository,
`publish-controller.yml` and `community-publish`. For the first crate,
the approving owner must provision a crates.io credential authorized to
create the new name as the environment secret `COMMUNITY_GOVERNANCE_CRATES_TOKEN`.
The controller sends the approved archive as the Cargo publish payload.
[Cargo registry protocol](https://doc.rust-lang.org/cargo/reference/registry-web-api.html#publish)
and [npm provenance](https://docs.npmjs.com/generating-provenance-statements/).

Once the approved release dispatch has created both tags and releases,
dispatch **Publish approved archives** separately for
`governance-core-rust@0.0.1` and then `governance-core@0.4.5`, using the
same artifact ID and digest. The npm step checks the crate's public index
checksum and downloaded bytes before uploading. Portable 0.4.5 goes to `next`
while portable 0.4.4 serves `latest`.

After an interrupted upload, select `reconcile` for its tag and retained
record. This runs the read-only review job. An incomplete readback can mean
registry propagation is pending. Repeat the read, retain the original dispatch
receipt, and investigate persistent disagreement before authorizing a missing
upload. npm readback checks the archive, channel and signed provenance for
the owner-approved publish dispatch of that record. #809 owns the protected
runs, release receipts and clean installs from the live registries.

For the six Community consumers admitted after publication, follow the
[0.4.5 consumer transition and rollback guide](./core-consumer-transition.md).
