import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { commandRunner } from './packed-process.mjs';
import { leasePorts } from './packed-ports.mjs';
import { prepareReadmeSsr } from './readme-ssr.mjs';
import {
  parallelism,
  phasesFor,
  targetFor,
  usesBrowser,
} from './packed-phases.mjs';
import { executionIdentityReader } from './packed-execution.mjs';
import { createNodesV2 } from './packed-plugin.mjs';
import { buildMetadata } from './ssr-build-metadata.mjs';
import { editorServerOutputs } from './ssr-editor-outputs.mjs';
import {
  pathsFor,
  platformIdentity,
  sourceFingerprint,
  readSnapshot,
  sha256,
  artifactManifest,
} from './packed-artifacts.mjs';

const project = resolve(import.meta.dirname, '..');
test('SSR import isolation allows neutral notebook/display code but rejects emitted tools in either recipe', () => {
  const chunk = (inputs) => ({
    inputs: Object.fromEntries(
      inputs.map((input) => [input, { bytesInOutput: 10 }]),
    ),
  });
  const stats = {
    outputs: {
      'neutral.mjs': chunk([
        'examples/notebook/persistence.ts',
        'examples/notebook/custom/callout-data.ts',
        'examples/composed-display.ts',
      ]),
      'notebook-tool.mjs': chunk([
        'examples/notebook/custom/callout-tool.ts',
        'examples/notebook/persistence.ts',
      ]),
      'notebook-tune.mjs': chunk(['examples/notebook/custom/flag-tune.ts']),
      'custom-tool.mjs': chunk(['examples/custom/marker-tool.ts']),
      'upstream.mjs': chunk([
        'node_modules/@editorjs/editorjs/dist/editorjs.mjs',
      ]),
      'code.mjs': chunk(['node_modules/@editorjs/code/dist/code.mjs']),
      'eliminated.mjs': {
        inputs: {
          'examples/notebook/custom/flag-tune.ts': { bytesInOutput: 0 },
        },
      },
    },
  };
  assert.deepEqual(
    editorServerOutputs(stats, '/build'),
    [
      'notebook-tool.mjs',
      'notebook-tune.mjs',
      'custom-tool.mjs',
      'upstream.mjs',
      'code.mjs',
    ].map((name) => join('/build/server', name)),
  );
});

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'editorjs-harness-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('SSR metadata preserves old graphs and combines split browser/server evidence', async (t) => {
  const root = await temporary(t);
  const browser = {
    inputs: { 'browser.ts': {} },
    outputs: { 'main.js': { inputs: {} } },
  };
  const server = {
    inputs: { 'server.ts': {} },
    outputs: { 'server.mjs': { inputs: {} } },
  };
  await writeFile(join(root, 'stats.json'), JSON.stringify(browser));
  assert.deepEqual(await buildMetadata(root), browser);
  await rm(join(root, 'stats.json'));
  await writeFile(join(root, 'browser-stats.json'), JSON.stringify(browser));
  await assert.rejects(buildMetadata(root), { code: 'ENOENT' });
  await writeFile(join(root, 'server-stats.json'), JSON.stringify(server));
  const combined = await buildMetadata(root);
  assert.deepEqual(combined.outputs, { ...browser.outputs, ...server.outputs });
  assert.deepEqual(combined.inputs, { ...browser.inputs, ...server.inputs });
  assert.deepEqual(
    JSON.parse(await readFile(join(root, 'stats.json'), 'utf8')),
    combined,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(root, 'browser-stats.json'), 'utf8')),
    browser,
  );
  await rm(join(root, 'stats.json'));
  await writeFile(join(root, 'server-stats.json'), JSON.stringify(browser));
  await assert.rejects(buildMetadata(root), /Ambiguous browser\/server output/);
  await writeFile(join(root, 'stats.json'), '{invalid');
  await assert.rejects(buildMetadata(root), SyntaxError);
});

test('distributed graphs contain only cacheable tasks with isolated outputs and no fresh-install dependency', async () => {
  const workspace = resolve(project, '../../..');
  const [[, graph]] = await createNodesV2[1](
    ['apps/editorjs/angular-e2e/project.json'],
    {},
    { workspaceRoot: workspace },
  );
  const { targets } = graph.projects['apps/editorjs/angular-e2e'];
  const visited = new Set();
  const outputs = new Set();
  function visit(name) {
    if (visited.has(name)) return;
    visited.add(name);
    const target = targets[name];
    assert.equal(target.cache, true, `Uncacheable DTE prerequisite: ${name}`);
    assert.equal(
      target.ultracache?.mode,
      'warn',
      `Packed evidence must use the declared cache contract: ${name}`,
    );
    assert(
      target.inputs.some((input) => input.env === 'PLAYWRIGHT_BROWSERS_PATH'),
      `Browser location must invalidate packed evidence: ${name}`,
    );
    assert(
      target.inputs.some((input) =>
        input.runtime?.includes('packed-input-hash'),
      ),
    );
    for (const output of target.outputs) {
      assert(!outputs.has(output));
      outputs.add(output);
    }
    for (const dependency of target.dependsOn) {
      assert.equal(dependency.params, 'forward');
      visit(dependency.target);
    }
  }
  for (const mode of ['csr', 'ssr'])
    for (const cell of [
      'angular22-minimum',
      'angular22-reference',
      'angular22-current',
      'angular22-patched',
    ]) {
      for (const phase of phasesFor(mode, cell)) {
        visit(targetFor(mode, cell, phase));
        assert.equal(
          targets[targetFor(mode, cell, phase)].inputs.includes(
            'editorjsBrowser',
          ),
          usesBrowser(phase),
        );
      }
      assert.equal(targets[targetFor(mode, cell, 'prepare')].cache, false);
      assert(
        targets[targetFor(mode, cell, 'prepare')].dependsOn.some(
          (dependency) =>
            dependency.target === 'build' &&
            dependency.projects.includes('editorjs-html-angular'),
        ),
        'Composed authoring snapshots require the built public display archives',
      );
    }
  assert.equal(visited.size, 118); // (7 CSR atoms + 22 SSR atoms) × 4 + 2 Nest adapters
  for (const mode of ['csr', 'ssr'])
    for (const cell of [
      'angular22-minimum',
      'angular22-reference',
      'angular22-current',
      'angular22-patched',
    ])
      assert.equal(
        phasesFor(mode, cell).filter((phase) =>
          phase.startsWith('nest-upload-'),
        ).length,
        mode === 'csr' && cell === 'angular22-reference' ? 2 : 0,
      );
  for (const value of ['0', '-1', '1.5', 'Infinity', '9', '2 --skip'])
    assert.throws(() => parallelism(value));
});

test('simultaneous port leases remain disjoint after server handoff', async () => {
  const first = await leasePorts(8);
  let second;
  try {
    await first.handoff();
    second = await leasePorts(8);
    assert.equal(new Set([...first.ports, ...second.ports]).size, 16);
    await second.handoff();
  } finally {
    await first.release();
    await second?.release();
  }
});

test('README profiles can prepare concurrently without rewriting the consumer', async (t) => {
  const root = await temporary(t);
  for (const directory of ['src', 'public', 'examples'])
    await mkdir(join(root, directory));
  await writeFile(join(root, 'angular.json'), 'original CSR configuration');
  await writeFile(join(root, 'examples/article.config.ts'), 'original recipe');
  const report = join(root, 'evidence');
  await Promise.all(
    ['default', 'full'].map(async (profile) => {
      const directory = join(root, `readme-${profile}`);
      await mkdir(directory);
      await prepareReadmeSsr({
        root: directory,
        report,
        profile,
        tsconfig: { compilerOptions: {} },
      });
    }),
  );
  assert.equal(
    await readFile(join(root, 'angular.json'), 'utf8'),
    'original CSR configuration',
  );
  for (const profile of ['default', 'full']) {
    assert.match(
      await readFile(join(root, `readme-${profile}/examples/main.ts`), 'utf8'),
      new RegExp(`articleConfig\\(${profile === 'full'}\\)`),
    );
    assert.equal(
      await readFile(
        join(root, `readme-${profile}/examples/article.config.ts`),
        'utf8',
      ),
      'original recipe',
    );
  }
});

test('failed validation evidence survives collection and fails the uncached gate', async (t) => {
  const workspace = resolve(project, '../../..');
  const runId = `harness-${process.pid}-${Date.now()}`;
  const mode = 'csr',
    cell = 'angular22-reference';
  const { input, output } = pathsFor(workspace, runId, mode, cell);
  t.after(async () => {
    await rm(resolve(input, '../../..', runId), {
      recursive: true,
      force: true,
    });
    await rm(resolve(output, '../../..', runId), {
      recursive: true,
      force: true,
    });
  });
  await mkdir(join(input, 'evidence'), { recursive: true });
  // The failing prerequisite is checked before extraction, so bytes need only
  // satisfy the integrity contract; an extraction attempt would fail this test.
  await writeFile(join(input, 'consumer.tar.gz'), 'not extracted');
  const digest = await sha256(join(input, 'consumer.tar.gz'));
  const snapshot = {
    version: 1,
    runId,
    mode,
    cell,
    platform: platformIdentity(),
    sha256: digest,
    sources: await sourceFingerprint(workspace),
  };
  await writeFile(join(input, 'snapshot.json'), JSON.stringify(snapshot));
  await readSnapshot(input, runId, mode, cell);
  await assert.rejects(readSnapshot(input, 'another-run', mode, cell));
  for (const phase of phasesFor(mode, cell)) {
    if (phase === 'csr-editor') continue;
    await mkdir(join(output, phase), { recursive: true });
    await writeFile(
      join(output, phase, 'result.json'),
      JSON.stringify({
        runId,
        mode,
        cell,
        phase,
        snapshot: digest,
        status: phase === 'build-csr' ? 'failed' : 'passed',
        error: 'Build failed',
      }),
    );
  }
  const invoke = (script, args, environment = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [join(import.meta.dirname, script), ...args],
        {
          env: {
            ...process.env,
            EDITORJS_PACKED_RUN_ID: runId,
            ...environment,
          },
          stdio: 'ignore',
        },
      );
      child.on('error', reject);
      child.on('close', resolve);
    });
  assert.equal(
    await invoke('packed-phase.mjs', [mode, cell, 'csr-editor', runId]),
    1,
  );
  const record = JSON.parse(
    await readFile(join(output, 'csr-editor/result.json'), 'utf8'),
  );
  assert.equal(record.status, 'failed');
  assert.match(record.error, /Prerequisite failed/);
  assert.equal(await invoke('packed-results.mjs', [runId, mode, cell]), 1);
  assert.equal(
    JSON.parse(
      await readFile(
        join(output, 'collect/phases/csr-editor/result.json'),
        'utf8',
      ),
    ).status,
    'failed',
  );
  // A missing browser must retain a failed record and release the atom lock.
  assert.equal(
    await invoke('packed-phase.mjs', [mode, cell, 'csr-editor', runId], {
      PLAYWRIGHT_BROWSERS_PATH: join(input, 'missing-browsers'),
    }),
    1,
  );
  const missingBrowser = JSON.parse(
    await readFile(join(output, 'csr-editor/result.json'), 'utf8'),
  );
  assert.equal(missingBrowser.status, 'failed');
  assert.match(missingBrowser.error, /ENOENT/);
  // Runtime input hashing must not be the only stale-snapshot guard.
  snapshot.sources = 'stale-source-fingerprint';
  await writeFile(join(input, 'snapshot.json'), JSON.stringify(snapshot));
  assert.equal(
    await invoke('packed-phase.mjs', [mode, cell, 'csr-editor', runId]),
    1,
  );
  const stale = JSON.parse(
    await readFile(join(output, 'csr-editor/result.json'), 'utf8'),
  );
  assert.match(stale.error, /Prepare a new snapshot/);
  // Independently test collection, even when every retained phase claims success.
  for (const phase of phasesFor(mode, cell)) {
    const file = join(output, phase, 'result.json');
    const result = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(
      file,
      JSON.stringify({ ...result, status: 'passed', error: undefined }),
    );
  }
  assert.equal(await invoke('packed-results.mjs', [runId, mode, cell]), 1);
  const collected = JSON.parse(
    await readFile(join(output, 'collect/result.json'), 'utf8'),
  );
  assert(
    collected.errors.some((error) => error.includes('Prepare a new snapshot')),
  );
  await writeFile(join(input, 'consumer.tar.gz'), 'changed');
  await assert.rejects(readSnapshot(input, runId, mode, cell), /modified/);
});

test('the required gate rejects lost or changed artifacts despite passing task records', async (t) => {
  const executionIdentity = executionIdentityReader();
  const workspace = resolve(project, '../../..');
  const runId = `artifact-test-${process.pid}-${Date.now()}`;
  const mode = 'csr',
    cell = 'angular22-minimum';
  const { input, output } = pathsFor(workspace, runId, mode, cell);
  t.after(async () => {
    for (const directory of [input, output])
      await rm(resolve(directory, '../../..', runId), {
        recursive: true,
        force: true,
      });
  });
  await mkdir(join(input, 'evidence'), { recursive: true });
  await writeFile(
    join(input, 'consumer.tar.gz'),
    'collection does not extract the snapshot',
  );
  const snapshot = {
    version: 1,
    runId,
    mode,
    cell,
    platform: platformIdentity(),
    sha256: await sha256(join(input, 'consumer.tar.gz')),
    sources: await sourceFingerprint(workspace),
  };
  await writeFile(join(input, 'snapshot.json'), JSON.stringify(snapshot));
  for (const phase of phasesFor(mode, cell)) {
    const directory = join(output, phase);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'command-1.log'),
      'Validation completed\nExit: 0\n',
    );
    await writeFile(join(directory, 'behavior.json'), '{"status":"passed"}');
    await writeFile(
      join(directory, 'result.json'),
      JSON.stringify({
        runId,
        mode,
        cell,
        phase,
        snapshot: snapshot.sha256,
        execution: executionIdentity(phase),
        status: 'passed',
        artifacts: await artifactManifest(directory),
      }),
    );
  }
  const collect = (environment = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [join(import.meta.dirname, 'packed-results.mjs'), runId, mode, cell],
        { stdio: 'ignore', env: { ...process.env, ...environment } },
      );
      child.once('error', reject);
      child.once('close', resolve);
    });
  assert.equal(await collect(), 0);
  assert.equal(
    await collect({ NG_BUILD_MAX_WORKERS: '679' }),
    1,
    'A complete cache replay from another execution environment must fail',
  );
  assert.equal(await collect(), 0);
  const file = join(output, 'portable/behavior.json');
  const original = await readFile(file);
  await rm(file);
  assert.equal(
    await collect(),
    1,
    'Missing reports must fail the required gate',
  );
  await writeFile(file, '{"status":"failed"}');
  assert.equal(
    await collect(),
    1,
    'Changed reports must fail the required gate',
  );
  await writeFile(file, original);
  assert.equal(await collect(), 0, 'Byte-identical restoration must recover');
  const recordPath = join(output, 'portable/result.json');
  const record = JSON.parse(await readFile(recordPath, 'utf8'));
  await writeFile(
    recordPath,
    JSON.stringify({
      ...record,
      status: 'failed',
      error: 'Behavior assertion failed',
    }),
  );
  assert.equal(
    await collect(),
    1,
    'Failed validation must still fail with intact artifacts',
  );
  const collected = JSON.parse(
    await readFile(join(output, 'collect/result.json'), 'utf8'),
  );
  assert(
    collected.errors.some((error) =>
      error.includes('Behavior assertion failed'),
    ),
  );
  assert.equal(
    await readFile(
      join(output, 'collect/phases/portable/behavior.json'),
      'utf8',
    ),
    original.toString(),
  );
});

test('command failures and spawn errors retain timings and reject', async (t) => {
  const root = await temporary(t);
  const runner = commandRunner({ report: root, cache: join(root, 'cache') });
  t.after(() => runner.dispose());
  await assert.rejects(
    runner.run(process.execPath, ['-e', 'process.exit(3)'], root),
    /exited with 3/,
  );
  await assert.rejects(
    runner.run(join(root, 'missing-command'), [], root),
    /ENOENT/,
  );
  const commands = JSON.parse(
    await readFile(join(root, 'commands.json'), 'utf8'),
  );
  assert.equal(commands.length, 2);
  assert(
    commands.every(
      ({ status, durationMs }) => status === 'failed' && durationMs >= 0,
    ),
  );
  assert.match(
    await readFile(join(root, 'command-1.log'), 'utf8'),
    /Exit: 3\n$/,
  );
});

test('interruption rejects active work and prevents later commands', async (t) => {
  const root = await temporary(t);
  const ready = join(root, 'ready');
  const runner = commandRunner({ report: root, cache: join(root, 'cache') });
  t.after(() => runner.dispose());
  const active = runner.run(
    process.execPath,
    [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ready'); setInterval(() => {}, 1000)",
      ready,
    ],
    root,
  );
  // Attach the rejection handler before delivering interruption.
  const rejected = assert.rejects(active, /exited with/);
  for (let attempt = 0; ; attempt++) {
    try {
      await readFile(ready);
      break;
    } catch (error) {
      if (error.code !== 'ENOENT' || attempt === 100) throw error;
      await delay(50);
    }
  }
  process.emit('SIGTERM');
  await rejected;
  assert.equal(runner.interrupted, true);
  await assert.rejects(
    runner.run(process.execPath, ['-e', 'process.exit(0)'], root),
    /interrupted/,
  );
});

test(
  'timed out launcher cannot leave its server descendant running',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await temporary(t);
    const pidFile = join(root, 'server.pid');
    const runner = commandRunner({ report: root, cache: join(root, 'cache') });
    t.after(() => runner.dispose());
    const program = `
    const { spawn } = require('node:child_process');
    const { writeFileSync } = require('node:fs');
    const server = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
    writeFileSync(process.argv[1], String(server.pid));
    setInterval(() => {}, 1000);
  `;
    await assert.rejects(
      runner.run(
        process.execPath,
        ['-e', program, pidFile],
        root,
        false,
        {},
        500,
      ),
      /after timeout/,
    );
    const pid = Number(await readFile(pidFile, 'utf8'));
    let stopped = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') {
          stopped = true;
          break;
        }
        throw error;
      }
      await delay(20);
    }
    assert(stopped, `Descendant ${pid} survived timeout`);
  },
);
