import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  crate,
  native,
  nativeIntegrity,
  receiptDigest,
  originalSource,
} from './governance.mjs';
import { sha256 } from './execution.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const audit = fileURLToPath(new URL('./audit.py', import.meta.url));

export function readGovernanceInputs(directory) {
  function checked(name, digest) {
    const bytes = readFileSync(join(directory, name));
    assert.equal(sha256(bytes), digest, 'Unreviewed Governance input: ' + name);
    return bytes;
  }
  const receipt = JSON.parse(checked('receipt.json', receiptDigest));
  const preview = JSON.parse(
    checked('versions.json', receipt.versionPreviewSha256),
  );
  checked(
    'npm-qualification.log',
    receipt.compatibility.qualificationLogSha256,
  );
  checked('cargo-staging.patch', receipt.cargoStagingPatchSha256);
  assert.equal(receipt.source, originalSource);
  assert.equal(preview.source, originalSource);
  for (const id of [crate, native]) checked(id.filename, id.sha256);
  const rollback = join(directory, 'inputs/published-0.4.4.tgz');
  assert.equal(
    'sha512-' +
      createHash('sha512').update(readFileSync(rollback)).digest('base64'),
    receipt.compatibility.rollbackIntegrity,
  );
  return { receipt, preview, rollback };
}

export function checkSource(receipt, preview) {
  git('merge-base', '--is-ancestor', originalSource, 'HEAD');
  const root = 'packages/governance/core';
  git(
    'diff',
    '--exit-code',
    originalSource,
    'HEAD',
    '--',
    root,
    'Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    'tsconfig.base.json',
    'LICENSE',
    'NOTICE',
    'tools/governance-cargo/run.py',
    'tools/governance-cargo/pack-npm-candidate.mjs',
    ':(exclude)' + root + '/package.json',
    ':(exclude)' + root + '/CHANGELOG.md',
  );
  const manifest = JSON.parse(readFileSync(root + '/package.json'));
  const previous = JSON.parse(
    git('show', originalSource + ':' + root + '/package.json'),
  );
  assert.equal(manifest.version, native.version);
  assert.deepEqual(
    manifest,
    { ...previous, version: native.version },
    'Core manifest changed beyond the reviewed version',
  );
  for (const [file, digest] of Object.entries(receipt.producerFiles))
    assert.equal(
      sha256(readFileSync('tools/governance-cargo/' + file)),
      digest,
    );
  for (const [file, digest] of Object.entries(receipt.lockfiles))
    assert.equal(
      sha256(execFileSync('git', ['show', originalSource + ':' + file])),
      digest,
    );
  // The #808 Yarn lock may change only at the reviewed workspace coordinates.
  let lock = git('show', originalSource + ':yarn.lock');
  for (const [project, version] of Object.entries(
    preview.npm.projectsVersionData,
  )) {
    const name = '@anarchitects/' + project;
    for (const prefix of [name + '@npm:^', '"' + name + '": "npm:^']) {
      const suffix = prefix.startsWith('"') ? '"' : ',';
      lock = lock.replaceAll(
        prefix + version.currentVersion + suffix,
        prefix + version.newVersion + suffix,
      );
    }
  }
  assert.equal(
    sha256(readFileSync('yarn.lock', 'utf8').trimEnd()),
    sha256(lock),
    'Dependency lock changed outside the #808 version effects',
  );
}

export function stageGovernance(directory, out, versions) {
  const { receipt, preview, rollback } = readGovernanceInputs(directory);
  checkSource(receipt, preview);
  const summarize = (data) =>
    Object.fromEntries(
      Object.entries(data)
        .filter(([, v]) => v.newVersion)
        .map(([project, v]) => [
          project,
          { from: v.currentVersion, to: v.newVersion },
        ]),
    );
  const scratch = mkdtempSync(join(tmpdir(), 'governance-release-preview-'));
  let current;
  try {
    const path = join(scratch, 'versions.json');
    execFileSync(
      process.execPath,
      ['tools/governance-cargo/preview-versions.mjs', path],
      { stdio: 'inherit' },
    );
    current = JSON.parse(readFileSync(path));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  assert.deepEqual(
    current.cargo.projectsVersionData,
    preview.cargo.projectsVersionData,
  );
  assert.deepEqual(current.rollback, preview.rollback);
  const effects = summarize(versions);
  assert.deepEqual(effects, summarize(current.npm.projectsVersionData));
  assert.deepEqual(
    effects,
    summarize(preview.npm.projectsVersionData),
    'Nx version effects differ from #808',
  );
  const runtime = JSON.parse(
    readFileSync(
      'packages/governance/host-dbt/src/anarchitecture_dbt_governance/runtime_manifest.json',
    ),
  );
  assert.equal(runtime.runtimePackage, '@anarchitects/governance-runtime-dbt');
  assert.equal(runtime.runtimeVersion, effects['governance-runtime-dbt'].to);
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert.equal(process.version, 'v24.24.0');
  const log = execFileSync(
    process.execPath,
    [
      'tools/governance-cargo/qualify-npm-candidate.mjs',
      join(directory, native.filename),
      rollback,
      '--portable',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const evidenceDir = join(out, 'evidence/governance');
  mkdirSync(evidenceDir, { recursive: true });
  for (const file of ['receipt.json', 'versions.json'])
    copyFileSync(join(directory, file), join(evidenceDir, file));
  writeFileSync(join(evidenceDir, 'qualification.log'), log);
  const files = {};
  for (const id of [crate, native]) {
    const target = join(out, id.project);
    mkdirSync(target, { recursive: true });
    const path = join(target, id.filename);
    copyFileSync(join(directory, id.filename), path);
    const bytes = readFileSync(path);
    assert.equal(sha256(bytes), id.sha256);
    const inspection = JSON.parse(execFileSync('python3', ['-I', audit, path]));
    if (id === native) {
      assert.equal(
        'sha512-' + createHash('sha512').update(bytes).digest('base64'),
        nativeIntegrity,
      );
      assert.equal(inspection.manifest.name, native.name);
      assert.equal(inspection.manifest.version, native.version);
    }
    files[id.project] = [
      {
        name: id.filename,
        size: bytes.length,
        sha256: id.sha256,
        inventory: inspection.inventory,
      },
    ];
  }
  return {
    files,
    cargoVersion: current.cargo.projectsVersionData[crate.project],
    evidence: {
      receipt: receiptDigest,
      source: originalSource,
      effects,
      qualification: sha256(log),
    },
  };
}
