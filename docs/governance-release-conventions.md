# Governance Release Conventions

Community releases non-Nx integrations. [Governance Foundation](https://github.com/anarchitects/anarchitecture-governance)
owns the [CLI](../packages/governance/cli/README.md) and the Core release route under the [handoff](https://github.com/anarchitects/anarchitecture-governance/issues/8).
The move requires no release. Keep existing package versions and lockfiles.

## Governance Release Philosophy

Core defines the canonical contracts. Plugins packages consume those contracts intentionally and version explicitly against them.

Move stable seams into stable packages. Do not redesign architecture during package movement.

This repository already uses independent Nx releases. Future Governance packages should follow that existing release model rather than introducing a parallel release system.

## Manual Release Workflow

The existing manual workflow accepts an optional Nx release specifier, but its
input flexibility is not release authorization. Follow
[ADR0007](adr/0007-package-initial-release-and-nx-versioning.md), the
[version enforcement guide](release-version-policy.md) and the owner-approved
[release controls](release-controls.md). Nx Conventional Commits determine ongoing
versions; first distribution must be exactly `0.0.1`, with no prior official
prerelease. Published history cannot be reset. Full workflow enforcement remains
#721–#722; a successful local preview does not authorize dispatch or publication.

## Cross-Repository Release Sequencing

Use the [published Core](../packages/governance/core/README.md) for canonical contracts.
Community publishes non-Nx integrations independently. Plugins retains
the Nx integrations and decides when to adopt compatible public versions. Check
the [consumer matrix](governance/core-consumer-transition.md) before upgrading.

## Semantic Versioning Expectations

Governance packages should follow semantic versioning.

Use these rules:

- breaking changes require breaking-change notation and migration review; on
  `0.x` they increment minor, and from `1.x` onward they increment major
- backward-compatible features increment patch on `0.x` and minor from `1.x`
- fixes that preserve the public contract use patch versions
- moving from `0.x` to `1.x` requires an explicit owner decision
- package versions should always be explicit
- dependency ranges should be intentional rather than incidental

Community package releases should not silently break Nx Governance consumers. If a Community release changes a canonical contract in a breaking way, that break must be explicit in versioning and release notes.

## Governance Core Compatibility Expectations

`@anarchitects/governance-core` defines the canonical Governance contracts.

Compatibility expectations:

- breaking Core contract changes must be explicit
- contract-shape changes should be treated as compatibility events, not internal refactors
- Core export surfaces should remain stable and intentional
- downstream adapters, CLI flows, and Plugins packages should be able to version intentionally against released Core contracts

Core should be the most conservative package in the Governance set because other Governance packages normalize into its contracts.

## Adapter Compatibility Expectations

`@anarchitects/governance-adapter-typescript` should version intentionally against the Core contracts it emits.

Compatibility expectations:

- adapter output should stay aligned with the targeted Core contract version
- adapter compatibility expectations should be documented when Core contract changes matter
- runtime and peer dependency expectations should be explicit where applicable
- adapter releases must not invent parallel canonical models

If an adapter requires a new Core contract, wait for a compatible public release from Governance Foundation before updating its dependency.

## CLI Compatibility Expectations

`@anarchitects/governance-cli` should version intentionally against the Core and adapter versions it orchestrates.

Compatibility expectations:

- CLI compatibility with Governance Core should be explicit
- CLI runtime behavior should not become an implicit contract source
- Core-facing behavior changes that affect users should be versioned intentionally
- runtime dependency expectations should be explicit where applicable

Before a CLI release depends on a new Core capability, verify it in the published Core package.

## Published Artifact Validation

Published Governance packages should remain clean, minimal, and deterministic.

Before release:

- validate published contents with `npm pack --dry-run` or equivalent
- confirm fixtures and test data do not leak into npm artifacts
- confirm exports still point to the intended built files
- confirm published artifacts stay minimal
- confirm package outputs remain deterministic

Published artifact validation should happen before version publication, not after a release exposes a broken package boundary.

## Community Governance Release Gate

Anarchitects Governance packages should pass an explicit pre-release validation gate before publication or before Plugins-side consumption work starts.

That validation should enforce the accepted package-boundary rules from
[ADR 0001: Governance Package Boundaries for Core, CLI, Adapters, and Extensions](./adr/0001-governance-package-boundaries.md).

Run:

```bash
yarn nx run @anarchitecture-community/source:validate-governance-release-gate
```

The release gate is expected to cover:

- build
- typecheck
- test
- lint
- package manifest dependency rules
- README readiness checks
- `npm pack --dry-run` validation of packed artifacts
- canonical contract scans that prevent legacy project/dependency contracts from
  returning in production code

That gate should pass for:

- `@anarchitects/governance-adapter-dbt`
- `@anarchitects/governance-adapter-typescript`
- `@anarchitects/governance-extension-dbt`
- `@anarchitects/governance-extension-typescript`
- `@anarchitects/governance-runtime-dbt`

The Python host stays buildable and tested for rollback. Its source pin
remains at npm runtime 0.1.9 independently of later npm releases. The
published Python 0.0.10 uses runtime 0.1.8. Community no longer selects
the host for versioning or publication. See the [publisher handoff](release-execution.md).

Representative release-gate scans:

```bash
rg "GovernanceProjectInput|GovernanceDependencyInput|GovernanceProject|GovernanceDependency|GovernanceCompatibilityWorkspace" packages/governance --glob '!**/*.md'
rg "workspace\\.projects|workspace\\.dependencies" packages/governance --glob '!**/*.md'
rg "projectId|targetProjectId|relatedProjectIds|affectedProjects|Violation\\.project" packages/governance --glob '!**/*.md'
rg "projectOverrides|ProjectNameConventionOptions|ProjectRootConventionOptions" packages/governance --glob '!**/*.md'
```

## Migration And Stabilization Guidance

Existing `@anarchitects/nx-governance` users should have a stable migration path.

Use these rules:

- establish a stabilization release before the physical split
- extract packages only after package boundaries and contracts are stable
- avoid redesigning the Governance architecture during extraction
- prefer explicit compatibility notes when migration-sensitive seams change

Community package releases should become independently releasable after the split, but the split itself should happen only after the seams are stable enough to support that independence.

## Nx Governance Consumer Considerations

Plugins-owned Governance packages should align with compatible released Community versions.

Practical implications:

- Plugins packages may depend on published Community Governance packages
- Community packages must not depend on Plugins packages
- Nx-specific packages can adopt compatible public Core and Community releases independently
- Nx Governance consumers should not be forced onto unstable Community contracts by accident

When a Community release changes a contract used by Nx Governance, the follow-up Plugins release should update its dependency ranges and compatibility expectations explicitly.
