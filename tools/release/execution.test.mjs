import assert from 'node:assert/strict';
import test from 'node:test';
import timers from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  REPOSITORY,
  OWNER,
  sha256,
  validateRecord,
  validateApproval,
  validateArtifactSource,
  verifyFiles,
  executeRecord,
} from './execution.mjs';
import {
  publishClosure,
  selectedProjects,
  readinessTargets,
  releaseNotes,
  buildRequestedProjects,
} from './prepare.mjs';
import {
  publication,
  verifyPublication,
  parseReleaseBody,
  releaseBody,
  inspectRequest,
  controllerDigest,
} from './controller.mjs';

const commit = 'a'.repeat(40),
  digest = 'b'.repeat(64);
const bytes = Buffer.from('reviewed archive');
const pkg = (project = 'sample') => ({
  project,
  name: `@anarchitects/${project}`,
  version: '0.0.2',
  tag: `${project}@0.0.2`,
  channel: 'npm',
  distTag: 'latest',
  nxVersion: { currentVersion: '0.0.1', newVersion: '0.0.2' },
  compatibility: { minimumBump: 'patch', evidence: 'reviewed public API' },
  files: [{ name: 'sample.tgz', size: bytes.length, sha256: sha256(bytes) }],
  dependencies: [],
  history: { tags: ['0.0.1'], releases: ['0.0.1'], registry: ['0.0.1'] },
});
const record = () => ({
  schema: 1,
  repository: REPOSITORY,
  owner: OWNER,
  baseline: commit,
  candidate: { commit, tree: commit },
  controller: { commit, digest },
  lockDigest: digest,
  preparation: { runId: 12, attempt: 1 },
  evidence: { ciRunId: 10, gates: ['main', 'package checks'] },
  packages: [pkg()],
});
const request = { action: 'release', digest, artifactId: 42 };

test('standard records cannot restore Core or CLI release authority at a new version', async () => {
  for (const project of [
    'governance-core',
    'governance-core-rust',
    'governance-cli',
  ]) {
    const input = record();
    const rejection =
      project !== 'governance-core-rust'
        ? /authority retired/
        : /Missing approved Governance handoff/;
    input.packages = [pkg(project)];
    await assert.rejects(executeRecord(input, request, {}), rejection);
    input.packages = [{ ...pkg(), name: pkg(project).name }];
    if (project === 'governance-core-rust')
      input.packages[0].name = 'anarchitects-governance-core';
    await assert.rejects(executeRecord(input, request, {}), rejection);
  }
});

test('retained records cannot release or publish the Community Python host', async () => {
  for (const [project, name] of [
    ['governance-host-dbt', 'renamed'],
    ['renamed', 'anarchitecture-dbt-governance'],
    ['renamed', 'Anarchitecture_Dbt.Governance'],
  ]) {
    const p = {
      ...pkg(project),
      name,
      channel: 'pypi',
      files: ['host.whl', 'host.tar.gz'].map((name) => ({
        name,
        size: 1,
        sha256: digest,
      })),
    };
    for (const action of ['release', 'publish', 'channel']) {
      await assert.rejects(
        executeRecord(
          { ...record(), packages: [p] },
          { ...request, action, tag: p.tag },
          {},
        ),
        /dbt host release authority retired/,
      );
    }
  }
});

test('pre-preview builds reject empty, unknown and cross-line request scopes', () => {
  const context = { projects: ['sample', 'nest-angular-ssr'] };
  let builds = 0;
  for (const invalid of [
    {},
    { versions: { sample: { newVersion: null } } },
    { versions: { unknown: { newVersion: '0.0.2' } } },
    { line: 'nest11', versions: { sample: { newVersion: '0.0.2' } } },
  ]) {
    assert.throws(() =>
      buildRequestedProjects(context, invalid, () => builds++),
    );
  }
  assert.equal(builds, 0);
});

test('release notes bind complete Nx entries to versioned projects without rewriting contents', () => {
  const versions = {
    sample: { currentVersion: '0.0.1', newVersion: '0.0.2' },
    unchanged: { currentVersion: '1.0.0', newVersion: null },
  };
  const entries = {
    sample: { version: '0.0.2', contents: '## 0.0.2\n\nNx-generated text.\n' },
  };
  assert.deepEqual(releaseNotes(entries, versions), {
    sample: entries.sample.contents,
  });
  for (const invalid of [
    undefined,
    {},
    [],
    { ...entries, extra: entries.sample },
    { other: entries.sample },
    { sample: { ...entries.sample, version: '0.0.1' } },
    { sample: { ...entries.sample, contents: ' ' } },
    { sample: { ...entries.sample, contents: 42 } },
  ])
    assert.throws(() => releaseNotes(invalid, versions), /Nx changelog/);
});
function service(overrides = {}) {
  const mutations = [],
    receipts = [],
    tags = new Map(),
    releases = new Map();
  const impl = {
    history: async () => {},
    main: async () => commit,
    tag: async (t) => tags.get(t),
    release: async (t) => releases.get(t),
    dependency: async () => {},
    publication: async (p) => ({ missing: p.files }),
    mutate: async (op) => {
      mutations.push(op.kind);
      if (op.kind === 'tag') tags.set(op.package.tag, { commit });
      if (op.kind === 'release')
        releases.set(op.package.tag, {
          recordDigest: digest,
          artifactId: 42,
          draft: false,
        });
      return { id: mutations.length };
    },
    verify: async () => {},
    receipt: async (r) => receipts.push(structuredClone(r)),
    ...overrides,
  };
  return { impl, mutations, receipts, tags, releases };
}
test('record, artifact and owner bindings reject forged or stale handoffs', () => {
  const r = record();
  validateRecord(r);
  for (const change of [
    (r) => (r.repository = 'other/repo'),
    (r) => (r.owner.id = 9),
    (r) => (r.candidate.commit = 'main'),
    (r) => (r.packages[0].tag = 'other@0.0.2'),
    (r) => (r.packages[0].files[0].name = '../evil.tgz'),
    (r) => r.packages.push(r.packages[0]),
    (r) => (r.preparation.attempt = 2),
  ]) {
    const bad = structuredClone(r);
    change(bad);
    assert.throws(() => validateRecord(bad));
  }
  const run = {
    id: 21,
    repository: { full_name: REPOSITORY },
    head_branch: 'main',
    head_sha: commit,
    event: 'workflow_dispatch',
    run_attempt: 1,
  };
  const reviews = [
    {
      state: 'approved',
      user: OWNER,
      environments: [{ name: 'community-release' }],
    },
  ];
  assert.equal(
    validateApproval(run, reviews, 'community-release', commit).runId,
    21,
  );
  for (const bad of [
    [],
    [{ ...reviews[0], state: 'rejected' }],
    [{ ...reviews[0], user: { ...OWNER, id: 1 } }],
  ])
    assert.throws(() =>
      validateApproval(run, bad, 'community-release', commit),
    );
  assert.throws(() =>
    validateApproval(
      { ...run, run_attempt: 2 },
      reviews,
      'community-release',
      commit,
    ),
  );
  assert.throws(() =>
    validateApproval(
      { ...run, head_branch: 'tag' },
      reviews,
      'community-release',
      commit,
    ),
  );
  const preparation = {
    ...run,
    id: 12,
    path: '.github/workflows/release-prepare.yml',
    conclusion: 'success',
  };
  const artifact = {
    name: 'community-release-record',
    expired: false,
    workflow_run: { id: 12, head_sha: commit },
  };
  validateArtifactSource(artifact, preparation, r);
  assert.throws(() =>
    validateArtifactSource({ ...artifact, expired: true }, preparation, r),
  );
  assert.throws(() =>
    validateArtifactSource(
      artifact,
      { ...preparation, event: 'pull_request' },
      r,
    ),
  );
});
test('reviewed bytes cannot be replaced after artifact retention', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-bytes-'));
  try {
    mkdirSync(join(dir, 'sample'));
    writeFileSync(join(dir, 'sample/sample.tgz'), bytes);
    verifyFiles(record(), dir);
    writeFileSync(join(dir, 'sample/sample.tgz'), 'replacement');
    assert.throws(() => verifyFiles(record(), dir), /Artifact changed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('all preflights complete before any public mutation', async () => {
  const r = record();
  r.packages.push(pkg('second'));
  for (const failure of [
    {
      history: async (p) => {
        if (p.project === 'second') throw Error('registry offline');
      },
    },
    { main: async () => 'c'.repeat(40) },
    { tag: async () => ({ commit: 'd'.repeat(40) }) },
    { release: async () => ({ recordDigest: 'e'.repeat(64), artifactId: 42 }) },
  ]) {
    const s = service(failure);
    await assert.rejects(executeRecord(r, request, s.impl));
    assert.deepEqual(s.mutations, []);
  }
});
test('partial tag/release interruption resumes only absent approved mutations', async () => {
  const s = service();
  let fail = true;
  const original = s.impl.mutate;
  s.impl.mutate = async (op) => {
    if (op.kind === 'release' && fail) {
      fail = false;
      throw Error('interrupted');
    }
    return original(op);
  };
  await assert.rejects(executeRecord(record(), request, s.impl), /interrupted/);
  assert.deepEqual(s.mutations, ['tag']);
  assert.equal(s.receipts.at(-1).complete, false);
  await executeRecord(record(), request, s.impl);
  assert.deepEqual(s.mutations, ['tag', 'release']);
  assert.equal(s.receipts.at(-1).complete, true);
  await executeRecord(record(), request, s.impl);
  assert.deepEqual(s.mutations, ['tag', 'release']);
});
test('publish enforces tag, dependency availability, exact-byte reconciliation and explicit channel intent', async () => {
  const r = record();
  r.packages[0].dependencies = [pkg('dependency')];
  const req = { ...request, action: 'publish', tag: 'sample@0.0.2' };
  const s = service({
    tag: async () => ({ commit }),
    dependency: async () => {
      throw Error('dependency absent');
    },
  });
  await assert.rejects(executeRecord(r, req, s.impl), /dependency absent/);
  assert.deepEqual(s.mutations, []);
  s.impl.dependency = async () => {};
  s.impl.publication = async () => ({ missing: [], distTag: '0.0.1' });
  await assert.rejects(executeRecord(r, req, s.impl), /channel differs/);
  assert.deepEqual(s.mutations, []);
  await executeRecord(r, { ...req, action: 'channel' }, s.impl);
  assert.deepEqual(s.mutations, ['channel']);
  const missing = service({ tag: async () => ({ commit }) });
  await executeRecord(r, req, missing.impl);
  assert.deepEqual(missing.mutations, ['publish']);
  await assert.rejects(
    executeRecord(r, { ...req, tag: 'unapproved@0.0.2' }, missing.impl),
    /outside approved/,
  );
});
test('one acknowledged npm upload survives staggered metadata, tarball and tag visibility', async (t) => {
  const r = record();
  const [p] = r.packages;
  const previousDistTag = '0.0.1';
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(timers, 'setTimeout', async (delay) => {
    time += delay;
  });
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('.tgz'))
      return time < 8 * 60_000
        ? new Response(null, { status: 404 })
        : new Response(bytes);
    return Response.json({
      name: p.name,
      versions:
        time === 0
          ? {}
          : {
              [p.version]: {
                name: p.name,
                version: p.version,
                dist: { tarball: 'https://registry.npmjs.org/sample.tgz' },
              },
            },
      'dist-tags': { latest: time <= 8 * 60_000 ? previousDistTag : p.version },
    });
  });
  const upload = t.mock.fn(async () => ({
    uploadAcknowledged: true,
    previousDistTag,
  }));
  const s = service({
    tag: async () => ({ commit }),
    publication,
    mutate: upload,
    verify: async (pkg, action, acknowledgement) => {
      assert.equal(s.receipts.at(-1).complete, false);
      assert.equal(
        s.receipts.at(-1).results[0].result.uploadAcknowledged,
        true,
      );
      return verifyPublication(pkg, request.artifactId, acknowledgement);
    },
  });
  await executeRecord(r, { ...request, action: 'publish', tag: p.tag }, s.impl);
  assert.equal(upload.mock.callCount(), 1);
  assert.equal(time, 510_000);
  assert.equal(s.receipts.at(-1).complete, true);
  assert.equal(s.receipts.at(-1).observed[0].state.distTag, p.version);
});

test('an acknowledged upload times out with a partial receipt and reconciliation guidance', async (t) => {
  const r = record();
  const [p] = r.packages;
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(timers, 'setTimeout', async (delay) => {
    time += delay;
  });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'Not found' }, { status: 404 }),
  );
  const upload = t.mock.fn(async () => ({
    uploadAcknowledged: true,
    previousDistTag: null,
  }));
  const s = service({
    tag: async () => ({ commit }),
    publication,
    mutate: upload,
    verify: (pkg, action, ack) =>
      verifyPublication(pkg, request.artifactId, ack),
  });
  await assert.rejects(
    executeRecord(r, { ...request, action: 'publish', tag: p.tag }, s.impl),
    /timed out.*sample\.tgz.*Reconcile/i,
  );
  assert.equal(time, 15 * 60_000);
  assert.equal(upload.mock.callCount(), 1);
  assert.equal(s.receipts.at(-1).complete, false);
  assert.match(s.receipts.at(-1).pendingVerification.reason, /sample\.tgz/);
});

test('npm readback fails immediately on a protected channel change or unexpected target', async (t) => {
  const p = { ...pkg(), distTag: 'nest11' };
  const channels = { latest: '1.0.0', next: '2.0.0', nest11: '0.0.1' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ name: p.name, versions: {}, 'dist-tags': channels }),
  );
  const ack = {
    uploadAcknowledged: true,
    previousDistTag: '0.0.1',
    featureChannels: { latest: '1.0.0', next: '2.0.0' },
  };
  channels.latest = '3.0.0';
  await assert.rejects(
    verifyPublication(p, 42, ack),
    /changed a feature channel/,
  );
  channels.latest = '1.0.0';
  channels.nest11 = '0.0.3';
  await assert.rejects(
    verifyPublication(p, 42, ack),
    /Unexpected npm channel change/,
  );
});
test('registry reconciliation verifies bytes and resumes a partial wheel/sdist upload', async () => {
  const old = globalThis.fetch;
  const p = pkg();
  try {
    let payload = bytes;
    globalThis.fetch = async (url) =>
      String(url).endsWith('.tgz')
        ? new Response(payload)
        : Response.json({
            name: p.name,
            versions: {
              [p.version]: {
                name: p.name,
                version: p.version,
                dist: { tarball: 'https://registry.npmjs.org/sample.tgz' },
              },
            },
            'dist-tags': { latest: p.version },
          });
    assert.equal((await publication(p)).missing.length, 0);
    payload = Buffer.from('different');
    await assert.rejects(publication(p), /bytes differ/);
    const python = {
      ...p,
      name: 'example',
      channel: 'pypi',
      files: [
        { name: 'example.whl', sha256: sha256(bytes), size: bytes.length },
        { name: 'example.tar.gz', sha256: digest, size: 5 },
      ],
    };
    globalThis.fetch = async (url) =>
      String(url).endsWith('.whl')
        ? new Response(bytes)
        : Response.json({
            info: { name: 'example' },
            releases: {
              [p.version]: [
                {
                  filename: 'example.whl',
                  digests: { sha256: sha256(bytes) },
                  url: 'https://files.pythonhosted.org/example.whl',
                },
              ],
            },
          });
    assert.deepEqual((await publication(python)).missing, [python.files[1]]);
    globalThis.fetch = async () =>
      Response.json({ error: 'unavailable' }, { status: 503 });
    await assert.rejects(publication(p), /unavailable/);
    globalThis.fetch = async () =>
      Response.json({ error: 'Not found' }, { status: 404 });
    assert.deepEqual((await publication(p)).missing, p.files);
  } finally {
    globalThis.fetch = old;
  }
});
test('release body binds event forwarding to immutable artifact and candidate', () => {
  const r = record();
  r.packages[0].notes = 'Nx release notes';
  assert.deepEqual(parseReleaseBody(releaseBody(r, request, r.packages[0])), {
    artifactId: 42,
    recordDigest: digest,
    preparation: 12,
    candidate: commit,
  });
  assert.throws(() => parseReleaseBody('random tag'));
});
test('publication closure keeps implicit Nx dependencies and excludes the retired Python host', () => {
  const graph = {
    nodes: {},
    dependencies: {
      host: [{ target: 'core' }],
      core: [],
    },
  };
  for (const name of ['host', 'core'])
    graph.nodes[name] = {
      data: {
        targets: {
          'nx-release-publish': { dependsOn: ['^nx-release-publish'] },
        },
      },
    };
  const context = { graph, projects: Object.keys(graph.nodes) };
  assert.deepEqual(publishClosure(context, 'host'), ['core']);
  assert.throws(() => selectedProjects(context, 'governance-host-dbt'));
  assert.throws(() => selectedProjects(context, 'host;echo bad'));
  assert.throws(() => selectedProjects(context, 'host,host'));
  assert.ok(
    readinessTargets(['nest-angular-ssr']).includes(
      '@anarchitecture-community/source:validate-nest-angular-ssr-release-gate',
    ),
  );
});
test('workflow privilege boundaries and staged activation are explicit', () => {
  const yaml = createRequire(import.meta.resolve('nx/package.json'))('yaml');
  const workflow = (name) =>
    yaml.parse(
      readFileSync(
        new URL(`../../.github/workflows/${name}.yml`, import.meta.url),
        'utf8',
      ),
    );
  const release = workflow('release'),
    publish = workflow('publish'),
    controller = workflow('publish-controller'),
    prepare = workflow('release-prepare');
  assert.equal(prepare.permissions['id-token'], undefined);
  assert.equal(prepare.permissions.contents, 'read');
  assert.equal(
    prepare.jobs.prepare.if,
    "github.ref == 'refs/heads/main' && github.run_attempt == 1",
  );
  const admission = prepare.jobs.prepare.steps.findIndex(
    (s) => s.id === 'source',
  );
  const candidateCheckout = prepare.jobs.prepare.steps.findIndex(
    (s) => s.with?.path === 'maintenance-source',
  );
  assert.ok(admission >= 0 && candidateCheckout > admission);
  assert.equal(
    prepare.jobs.prepare.steps[candidateCheckout].with.ref,
    '${{ steps.source.outputs.commit }}',
  );
  assert.equal(
    prepare.jobs.prepare.steps[candidateCheckout].with['persist-credentials'],
    false,
  );
  assert.match(
    prepare.jobs.prepare.steps.find((s) => s.id === 'freeze').run,
    /node \.\.\/controller\/tools\/release\/prepare\.mjs freeze --line=nest11/,
  );
  assert.ok(
    workflow('ci').on.push.branches.includes(
      'maintenance/nest-angular-ssr-0.3',
    ),
  );
  assert.equal(publish.jobs.forward.permissions['id-token'], undefined);
  assert.equal(
    publish.jobs.forward.steps.some((s) =>
      s.uses?.startsWith('actions/checkout'),
    ),
    false,
  );
  assert.match(publish.jobs.forward.steps[0].with.script, /ref: 'main'/);
  assert.equal(release.concurrency.group, controller.concurrency.group);
  assert.equal(release.concurrency.queue, 'max');
  assert.equal(controller.concurrency.queue, 'max');
  for (const [job, environment] of [
    [release.jobs.approved, 'community-release'],
    [controller.jobs.publish, 'community-publish'],
  ]) {
    assert.equal(job.environment, environment);
    assert.equal(job.needs, 'review');
    assert.equal(
      job.steps.some((s) =>
        /yarn|npm install|nx release|uv build/.test(s.run ?? ''),
      ),
      false,
    );
    const checkout = job.steps.find((s) =>
      s.uses?.startsWith('actions/checkout'),
    );
    assert.equal(checkout.with.ref, '${{ github.sha }}');
    assert.equal(checkout.with['persist-credentials'], false);
    const download = job.steps.find((s) =>
      s.uses?.startsWith('actions/download-artifact'),
    );
    assert.equal(download.with['run-id'], '${{ steps.source.outputs.run_id }}');
  }
  // No unset-variable fallback may recover the old credentialed build route.
  assert.deepEqual(Object.keys(release.jobs).sort(), ['approved', 'review']);
  assert.deepEqual(Object.keys(publish.jobs), ['forward']);
  assert.deepEqual(Object.keys(controller.jobs).sort(), ['publish', 'review']);
  assert.deepEqual(Object.keys(release.on.workflow_dispatch.inputs).sort(), [
    'record_artifact_id',
    'record_digest',
  ]);
  for (const name of ['record_artifact_id', 'record_digest']) {
    assert.equal(release.on.workflow_dispatch.inputs[name].required, true);
    assert.equal(publish.on.workflow_dispatch.inputs[name].required, true);
  }
  for (const job of [release.jobs.review, controller.jobs.review]) {
    assert.equal(
      job.if,
      "vars.COMMUNITY_RELEASE_CONTROLS == 'active' && github.ref == 'refs/heads/main' && github.run_attempt == 1",
    );
  }
  assert.equal(
    publish.jobs.forward.if,
    "vars.COMMUNITY_RELEASE_CONTROLS == 'active'",
  );
  for (const workflow of [release, publish, controller, prepare]) {
    assert.equal(workflow.permissions['id-token'], undefined);
    assert.equal(workflow.permissions.contents, 'read');
    for (const job of Object.values(workflow.jobs)) {
      if (job.permissions?.['id-token'] === 'write') {
        assert.equal(job, controller.jobs.publish);
      }
      for (const step of job.steps ?? []) {
        if (JSON.stringify(step).includes('ANARCHITECTS_BOT_')) {
          assert.equal(job, release.jobs.approved);
        }
      }
    }
  }
});

test('preparation rejects release credentials before reading or executing candidate source', async () => {
  const { freeze } = await import('./prepare.mjs');
  for (const name of [
    'RELEASE_TOKEN',
    'NPM_AUTH_TOKEN',
    'ANARCHITECTS_BOT_PRIVATE_KEY',
    'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  ]) {
    const previous = process.env[name];
    try {
      process.env[name] = 'test-only-sentinel';
      await assert.rejects(
        freeze({ ciRunId: 1 }),
        /Preparation must not receive/,
      );
    } finally {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    }
  }
});

test('controller rejects changed code, failed exact CI, foreign preparation and wrong event before mutation', async () => {
  const oldFetch = globalThis.fetch;
  const directory = mkdtempSync(join(tmpdir(), 'release-controller-'));
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const r = record();
  r.candidate.commit = head;
  r.controller = { commit: head, digest: controllerDigest() };
  const env = {
    COMMUNITY_RELEASE_CONTROLS: 'active',
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '21',
    GITHUB_SHA: head,
  };
  const base = {
    repository: { full_name: REPOSITORY },
    head_branch: 'main',
    head_sha: head,
    run_attempt: 1,
    conclusion: 'success',
  };
  let override = {};
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'GET', 'pre-review must never mutate');
    const path = new URL(url).pathname.replace(`/repos/${REPOSITORY}`, '');
    const values = {
      '/actions/artifacts/42': {
        name: 'community-release-record',
        expired: false,
        workflow_run: { id: 12, head_sha: head },
      },
      '/actions/runs/12': {
        ...base,
        id: 12,
        event: 'workflow_dispatch',
        path: '.github/workflows/release-prepare.yml',
      },
      [`/git/commits/${head}`]: { tree: { sha: r.candidate.tree } },
      [`/compare/${head}...main`]: { status: 'identical' },
      '/actions/runs/10': {
        ...base,
        id: 10,
        event: 'push',
        path: '.github/workflows/ci.yml',
      },
      '/actions/runs/10/attempts/1/jobs': {
        jobs: [{ name: 'main', conclusion: 'success' }],
      },
      '/actions/runs/21': {
        ...base,
        id: 21,
        event: 'workflow_dispatch',
        path: '.github/workflows/release.yml',
      },
    };
    assert.ok(Object.hasOwn(values, path), `Unexpected API request: ${path}`);
    return Response.json(override[path] ?? values[path]);
  };
  try {
    mkdirSync(join(directory, 'sample'));
    writeFileSync(join(directory, 'sample/sample.tgz'), bytes);
    const inspect = async () => {
      const encoded = JSON.stringify(r);
      writeFileSync(join(directory, 'release-record.json'), encoded);
      return inspectRequest({
        directory,
        artifactId: 42,
        digest: sha256(encoded),
        action: 'release',
        env,
      });
    };
    assert.equal((await inspect()).record.candidate.commit, head);
    override = {
      [`/compare/${head}...main`]: {
        status: 'ahead',
        files: [{ filename: 'OWNERSHIP.md' }],
      },
    };
    await assert.rejects(inspect(), /ownership changed/);
    override = {
      [`/compare/${head}...main`]: {
        status: 'ahead',
        files: [{ filename: 'docs/unrelated.md' }],
      },
    };
    await inspect();
    override = {};
    const actual = r.controller.digest;
    r.controller.digest = digest;
    await assert.rejects(inspect(), /Controller changed/);
    r.controller.digest = actual;
    override = {
      '/actions/runs/10': {
        ...base,
        event: 'push',
        path: '.github/workflows/ci.yml',
        conclusion: 'failure',
      },
    };
    await assert.rejects(inspect(), /CI is not successful/);
    override = {
      '/actions/runs/12': {
        ...base,
        id: 12,
        event: 'pull_request',
        path: '.github/workflows/release-prepare.yml',
      },
    };
    await assert.rejects(inspect(), /Untrusted preparation/);
    override = {};
    env.GITHUB_EVENT_NAME = 'release';
    await assert.rejects(inspect(), /fresh dispatch/);
  } finally {
    globalThis.fetch = oldFetch;
    rmSync(directory, { recursive: true, force: true });
  }
});
