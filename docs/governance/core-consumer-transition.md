# Governance Core consumer transition

On 17 December 2026 Johan admitted the six Community consumers below for a local cutover to the [published Core 0.4.5](https://www.npmjs.com/package/@anarchitects/governance-core/v/0.4.5). At cutover, npm served 0.4.5 on `next` and 0.4.4 on `latest`. Pin an exact version when reproducing either path. [Consumer transition #810](https://github.com/anarchitects/anarchitecture-community/issues/810) · [Publication and recovery evidence #809](https://github.com/anarchitects/anarchitecture-community/issues/809)

| Consumer under `@anarchitects/` | Community source tested with 0.4.5 | Published companion tested with both 0.4.5 and 0.4.4 |
| ------------------------------- | ---------------------------------- | ---------------------------------------------------- |
| governance-cli                  | 0.6.4                              | 0.6.1                                                |
| governance-adapter-typescript   | 0.4.5                              | 0.4.2                                                |
| governance-extension-typescript | 0.2.5                              | 0.2.2                                                |
| governance-adapter-dbt          | 0.1.11                             | 0.1.10                                               |
| governance-extension-dbt        | 0.1.12                             | 0.1.11                                               |
| governance-runtime-dbt          | 0.1.9                              | 0.1.8                                                |

## Migrate and roll back

**Community checkout.** Run `YARN_ENABLE_HARDENED_MODE=true yarn install --immutable` to reproduce the pull request install check. Yarn resolves the six consumers’ `^0.4.5` range from npm because automatic workspace linking is disabled. The lockfile pins Core 0.4.5 by checksum. Core has no workspace entry. The root `resolutions` preserve the existing Editor.js and dbt workspace links. The Community release gate checks the installed resolution for all six consumers. A dependency range alone cannot establish which implementation a caller loads.

**Installed applications.** Keep the application's manifest and lockfile together for rollback. For an application on the published companions in the table, run `npm install --save-exact @anarchitects/governance-core@0.4.5` and `npm ls @anarchitects/governance-core --all`. Check the resolved Core for each participating path. Exercise `agov assess` with the application's TypeScript or dbt adapter, profile and extensions. For the dbt runtime, send the same workspace input through its JSON process interface and compare findings, measurements and health.

To roll back those published paths, restore the pinned manifest and lockfile and run `npm ci`, or install `@anarchitects/governance-core@0.4.4` exactly with the corresponding published companions above. Keep the CLI, adapter and extension together for each CLI path; keep the dbt adapter and extension with the dbt runtime. Verify the resolved tree and repeat the same assessments. The source versions in the middle column require `^0.4.5`; use the compatible companion set when rolling back to 0.4.4. Community no longer ships local Core source. Preserve the compatible dependency set when reverting a consumer change.

## Verification

The verification used Node 24.24.0 on macOS arm64 and in a Linux x64 container. On both platforms, the six built Community packages on Core 0.4.5 produced the same assessment results as the published companions on 0.4.5 and again after rollback to 0.4.4. All six resolved the selected Core without a dependency override in the isolated npm project. Both Core versions matched the integrity of the retained archives.

- The CLI assessed the TypeScript workspace and dbt manifest, including measurements contributed by each extension. The dbt runtime processed JSON on stdin. The rollback comparison covered workspace IDs, violations, measurements, health, and the Nx fixture's health result.
- On macOS, the CLI and runtime traces reached the installed native addon. Linux exercised the JavaScript implementation. Named imports and declarations, 43 shared conformance cases, and callback results and errors were checked. The rollback executions used JavaScript.
- The Nx probe uses published `nx-governance@0.13.0`, `governance-adapter-nx@0.3.0`, and `governance-extension-nx@0.2.0` under the same npm scope. They declare Core **0.4.1**. The disposable fixture overrides only their pins to exercise the repo-health executor. A Plugins or application cutover belongs to its owner.
- The Python/dbt host still invokes its Node runtime through JSON. Direct Python and WASM bindings and external application deployments have no transition evidence in this issue.

Reproduce the original comparison in a [historical checkout](https://github.com/anarchitects/anarchitecture-community/blob/9285dc5d9a8e96aa9554b7a58e82225b6163e37b/docs/governance/core-consumer-transition.md) with its Yarn dependencies installed. The verifier fetches the two exact Core versions from npm, checks them against the retained inputs, and runs its consumer processes outside the workspace.

```sh
NX_NO_CLOUD=true yarn nx run-many -t build -p governance-cli,governance-adapter-typescript,governance-extension-typescript,governance-adapter-dbt,governance-extension-dbt,governance-runtime-dbt
npm_config_registry=https://registry.npmjs.org/ node tools/governance-cargo/qualify-npm-candidate.mjs \
  .release/governance-809/anarchitects-governance-core-0.4.5.tgz \
  .release/governance-809/inputs/published-0.4.4.tgz --published
```

## TypeScript retirement boundary

The shipped root entry selects the native host only on the qualified macOS lane when the addon loads. Linux and disabled or rejected addon loads use the TypeScript-built JavaScript implementation. Even on the native lane, the host uses JavaScript for values that cannot cross the JSON boundary faithfully, including cyclic inputs and accessors. The host also owns callback execution and observable reference identity.

Removing the shared JavaScript stages now would break those supported paths. Keep them in the distribution until a replacement passes the shared corpus and callback regressions on each affected lane and its consumers have an approved migration and rollback. The six-consumer transition does not retire those stages. [Implementation and callback boundary](./cargo-workspace.md)
