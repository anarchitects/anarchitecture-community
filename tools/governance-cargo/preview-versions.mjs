import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ReleaseClient } from 'nx/release';
import { collectHistories } from '../release/history.mjs';
import { semver, validateHistory } from '../release/policy.mjs';
import { previewVersions, workspace } from '../release/workspace.mjs';

const [destination] = process.argv.slice(2);
assert.ok(destination, 'Supply a new preview JSON path');
const npmProject = 'governance-core';
const rustProject = 'governance-core-rust';
const crate = 'anarchitects-governance-core';
const pin = JSON.parse(
  readFileSync('packages/governance/core/tests/conformance/v1/release.json'),
);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const context = await workspace();
const npm = await previewVersions(context, [npmProject]);
const npmHistory = validateHistory(npm.histories[npmProject], npmProject);
const npmVersion = npm.projectsVersionData[npmProject];
assert.equal(npmVersion.currentVersion, pin.version);
assert.equal(git('rev-parse', pin.tag + '^{commit}'), pin.gitHead);
assert.ok(npm.histories[npmProject].registry.includes(pin.version));
const published = await fetch(
  'https://registry.npmjs.org/' +
    encodeURIComponent(pin.name) +
    '/' +
    pin.version,
  { signal: AbortSignal.timeout(15000) },
);
assert.ok(published.ok, 'Cannot verify the rollback registry identity');
const baseline = await published.json();
assert.equal(baseline.gitHead, pin.gitHead);
assert.equal(baseline.dist.integrity, pin.integrity);
const flags = {
  dryRun: true,
  gitCommit: false,
  gitTag: false,
  gitPush: false,
  stageChanges: false,
};
const next = npmVersion.newVersion;
assert.ok(
  semver.valid(next) && npmHistory.every((v) => semver.gt(next, v)),
  'A fresh unused npm identity is required',
);
const crateHistory = (
  await collectHistories([
    { project: rustProject, channel: 'github', name: crate },
  ])
)[rustProject];
assert.deepEqual(
  validateHistory(crateHistory, rustProject),
  [],
  'Expected first Cargo distribution',
);
assert.equal(git('tag', '--list', rustProject + '@*'), '');
const url = 'https://crates.io/api/v1/crates/' + crate;
const response = await fetch(url, {
  headers: {
    'User-Agent': 'Anarchitects Community Governance release preview',
  },
  signal: AbortSignal.timeout(15000),
});
assert.equal(
  response.status,
  404,
  'Reconcile existing or unavailable crates.io history',
);
assert.equal(
  (await response.json()).errors[0].detail,
  'crate `' + crate + '` does not exist',
);
const config = context.config.release;
const cargo = new ReleaseClient(
  {
    ...config,
    projects: [rustProject],
    version: {
      ...config.version,
      preVersionCommand: '',
      versionActions: fileURLToPath(
        new URL('./cargo-version-actions.cjs', import.meta.url),
      ),
    },
  },
  true,
);
const { projectsVersionData } = await cargo.releaseVersion({
  ...flags,
  projects: [rustProject],
  firstRelease: true,
  specifier: '0.0.1',
});
assert.equal(projectsVersionData[rustProject].currentVersion, '0.0.1');
assert.equal(projectsVersionData[rustProject].newVersion, '0.0.1');
writeFileSync(
  destination,
  JSON.stringify(
    {
      source: git('rev-parse', 'HEAD'),
      tree: git('rev-parse', 'HEAD^{tree}'),
      rollback: pin,
      npm,
      npmCandidate: {
        version: next,
        tag: npmProject + '@' + next,
        intent: 'conventional-commits',
      },
      cargo: {
        name: crate,
        projectsVersionData,
        tag: rustProject + '@0.0.1',
        history: crateHistory,
        registry: { url, status: response.status },
      },
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
