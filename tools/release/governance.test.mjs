import assert from 'node:assert/strict';
import test from 'node:test';
import { RegistryPending, waitForRegistry } from './registry-readback.mjs';
import {
  crate,
  native,
  nativeIntegrity,
  receiptDigest,
  originalSource,
  readCrate,
  verifyNativeProvenance,
} from './governance.mjs';
import {
  planRecord,
  executeRecord,
  validateRecord,
  REPOSITORY,
  OWNER,
} from './execution.mjs';

const commit = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const request = { action: 'publish', digest, artifactId: 17 };
function fixture() {
  const pkg = (id) => ({
    project: id.project,
    name: id.name,
    version: id.version,
    channel: id.channel,
    distTag: id.distTag,
    files: [{ name: id.filename, size: 123, sha256: id.sha256 }],
  });
  const packages = [crate, native].map((id) => ({
    ...pkg(id),
    tag: id.project + '@' + id.version,
    nxVersion: { newVersion: id.version },
    compatibility: { minimumBump: 'none', evidence: 'reviewed' },
    dependencies: [],
  }));
  packages[1].dependencies.push(pkg(crate));
  packages[1].provenanceCommit = commit;
  return {
    schema: 1,
    repository: REPOSITORY,
    owner: OWNER,
    candidate: { commit, tree: commit },
    controller: { commit, digest },
    baseline: commit,
    lockDigest: digest,
    preparation: { runId: 123, attempt: 1 },
    evidence: { ciRunId: 123, gates: ['qualified'] },
    governance: { receipt: receiptDigest, source: originalSource },
    packages,
  };
}

test('the first Governance record admits only the two reviewed coordinates, bytes and channel', () => {
  validateRecord(fixture());
  for (const change of [
    (r) => delete r.governance,
    (r) => r.packages.pop(),
    (r) => (r.packages[1].distTag = 'latest'),
    (r) => (r.packages[1].files[0].sha256 = digest),
    (r) => (r.packages[1].dependencies = []),
    (r) => (r.packages[0].project = 'governance-core-napi'),
  ]) {
    const record = fixture();
    change(record);
    assert.throws(() => validateRecord(record));
  }
});

test('partial delivery and lost acknowledgement reconcile through the controller without repeat uploads', async () => {
  const record = fixture();
  const [rust, npm] = record.packages;
  const published = new Set();
  const writes = [];
  const service = {
    history: async () => {},
    tag: async () => ({ commit }),
    release: async () => ({
      recordDigest: digest,
      artifactId: 17,
      draft: false,
    }),
    dependency: async (d) =>
      assert.ok(published.has(d.project), 'missing crate'),
    publication: async (p) => ({
      missing: published.has(p.project) ? [] : p.files,
      distTag: p.version,
    }),
    mutate: async (op) => {
      writes.push(op.package.tag);
      published.add(op.package.project);
      throw new Error('lost acknowledgement');
    },
    verify: async (p) => assert.ok(published.has(p.project)),
    receipt: async () => {},
  };
  await assert.rejects(
    planRecord(record, { ...request, tag: npm.tag }, service),
    /missing crate/,
  );
  for (const p of [rust, npm]) {
    const select = { ...request, tag: p.tag };
    await assert.rejects(
      executeRecord(record, select, service),
      /lost acknowledgement/,
    );
    assert.deepEqual(
      (await planRecord(record, { ...select, action: 'reconcile' }, service))
        .plan,
      [],
    );
    assert.deepEqual(await executeRecord(record, select, service), []);
  }
  assert.deepEqual(writes, [rust.tag, npm.tag]);
  await assert.rejects(
    planRecord(
      record,
      { ...request, tag: npm.tag, action: 'channel' },
      service,
    ),
    /confined to next/,
  );
  await assert.rejects(
    planRecord(record, { ...request, tag: npm.tag, artifactId: 42 }, service),
    /exact approved release/,
  );
});

test('Cargo rejects inconsistent API, index and archive before planning a write', async () => {
  const returns =
    (...items) =>
    async () => {
      assert.ok(items.length);
      return items.shift();
    };
  const found = () =>
    Response.json({
      crate: { id: crate.name },
      versions: [{ crate: crate.name, num: crate.version }],
    });
  const row = (sha) =>
    Response.json({
      name: crate.name,
      vers: crate.version,
      yanked: false,
      cksum: sha,
    });
  const absent = () =>
    Response.json(
      { errors: [{ detail: 'crate `' + crate.name + '` does not exist' }] },
      { status: 404 },
    );
  const missing = () => new Response(null, { status: 404 });
  for (const responses of [
    [found(), missing()],
    [found(), row(crate.sha256), missing()],
  ]) {
    await assert.rejects(readCrate([], returns(...responses)), RegistryPending);
  }
  await assert.rejects(
    waitForRegistry(() =>
      readCrate([], returns(found(), new Response(null, { status: 403 }))),
    ),
    /Cargo index unavailable/,
  );
  assert.deepEqual(
    await readCrate(['approved'], returns(absent(), missing(), missing())),
    { missing: ['approved'] },
  );
  await assert.rejects(
    readCrate([], returns(absent(), row(crate.sha256))),
    /disagree/,
  );
  await assert.rejects(
    waitForRegistry(() => readCrate([], returns(found(), row(digest)))),
    /Conflicting Cargo index/,
  );
  await assert.rejects(
    readCrate([], returns(found(), row(crate.sha256), new Response('wrong'))),
    /Conflicting downloaded crate/,
  );
});

test('npm provenance validates the Sigstore workflow identity, signed subject and dispatch attempt', async () => {
  const repository = 'https://github.com/' + REPOSITORY;
  const ref = 'refs/heads/main';
  const path = '.github/workflows/publish-controller.yml';
  const type = 'https://slsa.dev/provenance/v1';
  const statement = {
    predicateType: type,
    subject: [
      {
        name: 'pkg:npm/%40anarchitects/governance-core@0.4.5',
        digest: {
          sha512: Buffer.from(nativeIntegrity.slice(7), 'base64').toString(
            'hex',
          ),
        },
      },
    ],
    predicate: {
      buildDefinition: {
        externalParameters: { workflow: { repository, path, ref } },
        resolvedDependencies: [
          {
            uri: 'git+' + repository + '@' + ref,
            digest: { gitCommit: commit },
          },
        ],
      },
      runDetails: {
        metadata: { invocationId: repository + '/actions/runs/37/attempts/1' },
      },
    },
  };
  const response = async () =>
    Response.json({
      attestations: [
        {
          predicateType: type,
          bundle: {
            dsseEnvelope: {
              payload: Buffer.from(JSON.stringify(statement)).toString(
                'base64',
              ),
            },
          },
        },
      ],
    });
  const verify = async (_, policy) =>
    assert.deepEqual(policy, {
      certificateIssuer: 'https://token.actions.githubusercontent.com',
      certificateIdentityURI: repository + '/' + path + '@' + ref,
    });
  await assert.rejects(
    verifyNativeProvenance(
      async () => new Response(null, { status: 404 }),
      verify,
    ),
    RegistryPending,
  );
  await assert.rejects(
    verifyNativeProvenance(
      async () => Response.json({ attestations: [] }),
      verify,
    ),
    RegistryPending,
  );
  assert.equal((await verifyNativeProvenance(response, verify)).runId, '37');
  await assert.rejects(
    waitForRegistry(() =>
      verifyNativeProvenance(response, async () => {
        throw new Error('signature rejected');
      }),
    ),
    /signature rejected/,
  );
  statement.subject[0].digest.sha512 = digest;
  await assert.rejects(verifyNativeProvenance(response, verify));
});
