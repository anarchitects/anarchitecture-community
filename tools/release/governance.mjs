// Fixed coordinates and bytes of the portable #809 handoff derived from #808.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { RegistryPending } from './registry-readback.mjs';

export const receiptDigest =
  'ac44e63b4a6beb03583bfb404e4bc67550fce1a24ea7f115e2c5e259c8dbba4c';
export const originalSource = '38ff78504c96c4f3eb377e4929ba48ae80c28ada';
export const crate = {
  project: 'governance-core-rust',
  name: 'anarchitects-governance-core',
  version: '0.0.1',
  channel: 'cargo',
  distTag: 'crates-io',
  filename: 'anarchitects-governance-core-0.0.1.crate',
  sha256: '1faefd60e4a4345c0f12bbfc79e795f36dff535b35130c827b01276ccb9b213c',
};
export const native = {
  project: 'governance-core',
  name: '@anarchitects/governance-core',
  version: '0.4.5',
  channel: 'npm',
  distTag: 'next',
  filename: 'anarchitects-governance-core-0.4.5.tgz',
  sha256: '336c145c007f7b6f1dd274f3f749ee6a750c94818d686a789dadc8d551a8dd0d',
};
export const nativeIntegrity =
  'sha512-FuZwNYZpLtKCfAjun6w6dqCWdbNQEKvVbEgrz1axB3zViwNgfCluu1IJBFCAkpm8Juz5NEUUP+ltxDKzzeUVeA==';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function validateGovernance(record) {
  const relevant = record.packages.some(
    (p) =>
      p.channel === 'cargo' ||
      p.project === crate.project ||
      p.name === crate.name ||
      (p.version === native.version &&
        (p.project === native.project || p.name === native.name)),
  );
  if (!relevant && !record.governance) return;
  assert.equal(record.schema, 1);
  assert.equal(
    record.governance?.receipt,
    receiptDigest,
    'Missing approved Governance handoff',
  );
  assert.equal(record.governance.source, originalSource);
  assert.equal(
    record.packages.length,
    2,
    'Only the two retained Core packages may be released',
  );
  for (const id of [crate, native]) {
    const p = record.packages.find((entry) => entry.project === id.project);
    assert.ok(p, 'Missing retained Governance project');
    for (const key of ['name', 'version', 'channel', 'distTag'])
      assert.equal(p[key], id[key]);
    assert.equal(p.files.length, 1);
    assert.equal(p.files[0].name, id.filename);
    assert.equal(p.files[0].sha256, id.sha256);
  }
  const rust = record.packages.find((p) => p.project === crate.project);
  const npm = record.packages.find((p) => p.project === native.project);
  assert.deepEqual(rust.dependencies, []);
  assert.deepEqual(npm.dependencies, [
    {
      project: crate.project,
      name: crate.name,
      version: crate.version,
      channel: crate.channel,
      distTag: crate.distTag,
      files: rust.files,
    },
  ]);
  assert.equal(npm.provenanceCommit, record.candidate.commit);
}

const readOptions = () => ({
  redirect: 'error',
  cache: 'no-store',
  signal: AbortSignal.timeout(30000),
  headers: {
    'User-Agent':
      'Anarchitects Community release controller (github.com/anarchitects/anarchitecture-community)',
  },
});
export async function crateVersions(request = fetch) {
  const response = await request(
    'https://crates.io/api/v1/crates/' + crate.name,
    readOptions(),
  );
  const data = await response.json();
  if (response.status === 404) {
    assert.equal(
      data.errors?.[0]?.detail,
      'crate `' + crate.name + '` does not exist',
    );
    return [];
  }
  assert.equal(response.status, 200);
  assert.equal(data.crate?.id, crate.name);
  assert.ok(
    Array.isArray(data.versions) && data.versions.length,
    'Incomplete crate history',
  );
  return data.versions.map((v) => {
    assert.equal(v.crate, crate.name);
    return v.num;
  });
}
export async function readCrate(files, request = fetch) {
  const exists = (await crateVersions(request)).includes(crate.version);
  const index = await request(
    'https://index.crates.io/an/ar/' + crate.name,
    readOptions(),
  );
  if (!exists && index.status === 404) {
    const archive = await request(
      'https://static.crates.io/crates/' + crate.name + '/' + crate.filename,
      readOptions(),
    );
    // static.crates.io may return an ambiguous 403 for a missing object. The
    // authoritative API and sparse index establish absence in that case.
    if (archive.status === 200) {
      assert.equal(
        hash(Buffer.from(await archive.arrayBuffer())),
        crate.sha256,
        'Conflicting downloaded crate',
      );
      throw new RegistryPending(
        'Crate download and API disagree; reconcile before retry',
      );
    }
    assert.ok(
      [403, 404].includes(archive.status),
      'Crate download and API disagree; reconcile before retry',
    );
    return { missing: files };
  }
  if (index.status === 404)
    throw new RegistryPending('Cargo index has not appeared');
  assert.equal(
    index.status,
    200,
    'Cargo index unavailable; reconcile before retry',
  );
  const rows = (await index.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((r) => r.vers === crate.version);
  if (!rows.length)
    throw new RegistryPending('Cargo version missing from index');
  assert.equal(rows.length, 1, 'Ambiguous Cargo index readback');
  assert.equal(rows[0].name, crate.name);
  assert.equal(rows[0].yanked, false);
  assert.equal(rows[0].cksum, crate.sha256, 'Conflicting Cargo index checksum');
  if (!exists)
    throw new RegistryPending(
      'Crate API and sparse index disagree; reconcile before retry',
    );
  const archive = await request(
    'https://static.crates.io/crates/' + crate.name + '/' + crate.filename,
    readOptions(),
  );
  if (archive.status === 404)
    throw new RegistryPending('Cargo archive has not appeared');
  assert.equal(archive.status, 200);
  assert.equal(
    hash(Buffer.from(await archive.arrayBuffer())),
    crate.sha256,
    'Conflicting downloaded crate',
  );
  return { missing: [], sha256: crate.sha256 };
}

// Metadata is derived from the approved, normalized Cargo.toml by audit.py.
export async function uploadCrate(bytes, metadata, token, request = fetch) {
  assert.equal(hash(bytes), crate.sha256);
  assert.equal(metadata.name, crate.name);
  assert.equal(metadata.vers, crate.version);
  assert.ok(token, 'Missing protected first-publication credential');
  const length = (n) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(n);
    return size;
  };
  const json = Buffer.from(JSON.stringify(metadata));
  const options = readOptions();
  const response = await request('https://crates.io/api/v1/crates/new', {
    ...options,
    method: 'PUT',
    headers: {
      ...options.headers,
      Authorization: token,
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    },
    body: Buffer.concat([
      length(json.length),
      json,
      length(bytes.length),
      bytes,
    ]),
  });
  assert.equal(
    response.status,
    200,
    'Cargo upload unconfirmed; reconcile before retry',
  );
  assert.ok(!(await response.json()).errors, 'Cargo rejected publication');
}

const verifyBundle = (bundle, policy) => {
  const cli = realpathSync(
    execFileSync('which', ['npm'], { encoding: 'utf8' }).trim(),
  );
  return createRequire(cli)('sigstore').verify(bundle, policy);
};
export async function verifyNativeProvenance(
  request = fetch,
  verify = verifyBundle,
) {
  const repository = 'https://github.com/anarchitects/anarchitecture-community';
  const path = '.github/workflows/publish-controller.yml';
  const ref = 'refs/heads/main';
  const type = 'https://slsa.dev/provenance/v1';
  const response = await request(
    'https://registry.npmjs.org/-/npm/v1/attestations/@anarchitects%2fgovernance-core@0.4.5',
    readOptions(),
  );
  if (response.status === 404)
    throw new RegistryPending('npm provenance has not appeared');
  assert.equal(
    response.status,
    200,
    'npm provenance unavailable; reconcile before retry',
  );
  const matches = (await response.json()).attestations.filter(
    (a) => a.predicateType === type,
  );
  if (!matches.length)
    throw new RegistryPending('npm provenance attestation missing');
  assert.equal(
    matches.length,
    1,
    'Expected one native npm provenance attestation',
  );
  const { bundle } = matches[0];
  await verify(bundle, {
    certificateIssuer: 'https://token.actions.githubusercontent.com',
    certificateIdentityURI: repository + '/' + path + '@' + ref,
  });
  const statement = JSON.parse(
    Buffer.from(bundle.dsseEnvelope.payload, 'base64'),
  );
  assert.equal(statement.predicateType, type);
  assert.deepEqual(statement.subject, [
    {
      name: 'pkg:npm/%40anarchitects/governance-core@0.4.5',
      digest: {
        sha512: Buffer.from(nativeIntegrity.slice(7), 'base64').toString('hex'),
      },
    },
  ]);
  const build = statement.predicate.buildDefinition;
  assert.deepEqual(build.externalParameters.workflow, {
    repository,
    path,
    ref,
  });
  const commit = build.resolvedDependencies[0]?.digest?.gitCommit;
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.deepEqual(build.resolvedDependencies, [
    { uri: 'git+' + repository + '@' + ref, digest: { gitCommit: commit } },
  ]);
  const invocation = statement.predicate.runDetails.metadata.invocationId;
  const prefix = repository + '/actions/runs/';
  assert.ok(invocation.startsWith(prefix));
  const match = /^([1-9]\d*)\/attempts\/1$/.exec(
    invocation.slice(prefix.length),
  );
  assert.ok(match, 'Expected a fresh publication dispatch');
  return { commit, runId: match[1], invocation };
}
