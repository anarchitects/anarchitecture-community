import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  cases,
  surface,
  verifyCase,
  verifyRuntimeSurface,
} from '../../packages/governance/core/tests/conformance/replay.ts';
import { verifyCallbackBoundary } from '../../packages/governance/core/tests/conformance/callbacks.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const projects = path.join(root, 'packages/governance');
const coreName = '@anarchitects/governance-core';
const pin = JSON.parse(
  readFileSync(path.join(projects, 'core/tests/conformance/v1/release.json')),
);
const [candidateArg, priorArg, mode, ...extra] = process.argv.slice(2);
const published = mode === '--published';
const linuxFallback =
  published && process.platform === 'linux' && process.arch === 'x64';
if (published)
  assert.ok(
    process.version === 'v24.24.0' &&
      (linuxFallback ||
        (process.platform === 'darwin' && process.arch === 'arm64')),
    'Use Node 24.24.0 on macOS arm64 or Linux x64 for the #810 consumer check.',
  );
assert.ok(
  candidateArg &&
    priorArg &&
    (!mode || mode === '--portable' || published) &&
    !extra.length,
  'Pass the Core tarball and released 0.4.4 tarball, optionally followed by --portable or --published.',
);
const [candidate, prior] = [candidateArg, priorArg].map((p) => path.resolve(p));
const integrity = (file) =>
  'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
assert.equal(integrity(prior), pin.integrity);
assert.notEqual(integrity(candidate), pin.integrity);
const scratch = realpathSync(
  mkdtempSync(path.join(tmpdir(), 'governance-facade-')),
);
const consumer = path.join(scratch, 'consumer');
const coreDir = path.join(consumer, 'node_modules', coreName);
const manifestFile = path.join(consumer, 'package.json');
const bin = path.join(scratch, 'bin');
const json = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2));
const read = (file) => JSON.parse(readFileSync(file));
const npm = realpathSync(
  execFileSync('which', ['npm'], { encoding: 'utf8' }).trim(),
);
const packages = [
  'cli',
  'adapter-typescript',
  'extension-typescript',
  'adapter-dbt',
  'extension-dbt',
  'runtime-dbt',
];
const manifest = {
  name: 'candidate-consumer',
  private: true,
  type: 'module',
  version: '1.0.0',
  dependencies: {
    '@anarchitects/nx-governance': '0.13.0',
    '@anarchitects/governance-extension-nx': '0.2.0',
    nx: '24.0.6',
    '@nx/devkit': '24.0.6',
    typescript: '6.0.3',
  },
  // The Nx packages pin Core 0.4.1. Override only those external packages
  // for the compatibility probe; the six admitted consumers must resolve
  // the registry release under their own dependency ranges.
  overrides: published
    ? {
        '@anarchitects/nx-governance': { [coreName]: '$' + coreName },
        '@anarchitects/governance-adapter-nx': { [coreName]: '$' + coreName },
        '@anarchitects/governance-extension-nx': { [coreName]: '$' + coreName },
      }
    : { [coreName]: '$' + coreName },
};

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: consumer,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
}

function install(archive) {
  const version = archive === prior ? pin.version : '0.4.5';
  manifest.dependencies[coreName] = published ? version : 'file:' + archive;
  json(manifestFile, manifest);
  run(process.execPath, [npm, 'install', '--no-audit', '--no-fund'], {
    env: { ...process.env, PATH: bin },
  });
  const installed = read(path.join(consumer, 'package-lock.json')).packages;
  const entry = installed['node_modules/' + coreName];
  assert.equal(entry.integrity, integrity(archive));
  if (published) {
    assert.equal(entry.version, version);
    assert.equal(
      entry.resolved,
      `https://registry.npmjs.org/${coreName}/-/governance-core-${version}.tgz`,
    );
    for (const project of packages) {
      const name = '@anarchitects/governance-' + project;
      const wanted = manifest.dependencies[name];
      const actual = installed['node_modules/' + name];
      if (wanted.startsWith('file:')) {
        assert.ok(actual.resolved.startsWith('file:'));
        assert.equal(
          path.resolve(consumer, actual.resolved.slice(5)),
          wanted.slice(5),
        );
      } else {
        assert.equal(actual.version, wanted);
        assert.equal(
          new URL(actual.resolved).origin,
          'https://registry.npmjs.org',
        );
      }
    }
  }
  for (const name of [
    ...packages.map((p) => '@anarchitects/governance-' + p),
    '@anarchitects/nx-governance',
    '@anarchitects/governance-adapter-nx',
    '@anarchitects/governance-extension-nx',
  ]) {
    const resolver = createRequire(
      path.join(consumer, 'node_modules', name, 'package.json'),
    );
    assert.equal(
      realpathSync(resolver.resolve(coreName + '/package.json')),
      path.join(coreDir, 'package.json'),
      name,
    );
  }
}

function verifyWorkspaceConsumers() {
  const files = readdirSync(coreDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(coreDir, path.join(entry.parentPath, entry.name)),
    );
  const checked = new Set();
  for (const project of packages) {
    const resolveFromProject = createRequire(
      path.join(projects, project, 'package.json'),
    );
    const installedDir = path.dirname(
      resolveFromProject.resolve(coreName + '/package.json'),
    );
    assert.notEqual(
      realpathSync(installedDir),
      realpathSync(path.join(projects, 'core')),
      project,
    );
    if (checked.has(installedDir)) continue;
    for (const file of files)
      assert.ok(
        readFileSync(path.join(installedDir, file)).equals(
          readFileSync(path.join(coreDir, file)),
        ),
        project + ': ' + file,
      );
    checked.add(installedDir);
  }
}

function fixtures() {
  const ts = path.join(consumer, 'ts');
  cpSync(
    path.join(
      projects,
      'adapter-typescript/tests/fixtures/typescript-adapter/workspace-behavior/npm-array',
    ),
    ts,
    { recursive: true },
  );
  for (const name of readdirSync(ts, { recursive: true })) {
    if (path.basename(name) === 'fixture.package.json')
      renameSync(
        path.join(ts, name),
        path.join(ts, path.dirname(name), 'package.json'),
      );
  }
  cpSync(
    path.join(projects, 'adapter-dbt/tests/fixtures/artifacts/valid-project'),
    path.join(consumer, 'dbt'),
    { recursive: true },
  );
  // The dbt adapter exports detection, loading and normalization as separate
  // public operations. Supply the CLI loadWorkspace callback for this consumer.
  const adapter = path.join(consumer, 'dbt-adapter.mjs');
  writeFileSync(
    adapter,
    `import { detectDbtProject, loadDbtArtifacts, normalizeDbtArtifacts } from '@anarchitects/governance-adapter-dbt';
export default { id: 'qualify-dbt', loadWorkspace(projectDir) {
  const {context} = detectDbtProject({paths: {projectDir}});
  return normalizeDbtArtifacts(context, loadDbtArtifacts(context).artifacts);
} };\n`,
  );
  for (const [dir, tech] of [
    ['ts', 'typescript'],
    ['dbt', 'dbt'],
  ]) {
    const fixture = path.join(consumer, dir);
    copyFileSync(
      path.join(
        projects,
        'cli/tests/fixtures/standalone-cli/passing-profile.json',
      ),
      path.join(fixture, 'governance.profile.json'),
    );
    json(path.join(fixture, 'agov.config.json'), {
      profile: './governance.profile.json',
      adapter:
        tech === 'dbt'
          ? pathToFileURL(adapter).href
          : '@anarchitects/governance-adapter-typescript',
      extensions: ['@anarchitects/governance-extension-' + tech],
    });
  }
  const nxRoot = path.join(consumer, 'nx-fixture');
  mkdirSync(nxRoot);
  json(path.join(nxRoot, 'nx.json'), {});
  json(path.join(nxRoot, 'project.json'), {
    name: 'candidate-consumer',
    root: '.',
    targets: {
      health: {
        executor: '@anarchitects/nx-governance:repo-health',
        options: { output: 'json' },
      },
    },
  });
  const values = Object.values(surface).flatMap((g) => g.values);
  const types = Object.values(surface).flatMap((g) => g.types);
  writeFileSync(
    path.join(consumer, 'check.mts'),
    `import { ${values.join(', ')} } from '${coreName}';\nimport type { ${types.join(', ')} } from '${coreName}';\nconst workspace: GovernanceWorkspace = buildGovernanceWorkspace({});\nvoid workspace;\n`,
  );
  json(path.join(consumer, 'tsconfig.json'), {
    compilerOptions: {
      strict: true,
      noEmit: true,
      module: 'NodeNext',
      target: 'ES2022',
      types: [],
    },
    files: ['check.mts'],
  });
}

function exercise(native) {
  run(process.execPath, [
    'node_modules/typescript/bin/tsc',
    '-p',
    'tsconfig.json',
  ]);
  function invoke(label, args, options, expectedExit = 0) {
    const trace = path.join(scratch, label + '-' + native + '.jsonl');
    rmSync(trace, { force: true });
    let output;
    try {
      output = run(process.execPath, args, {
        ...options,
        env: {
          ...process.env,
          NX_DAEMON: 'false',
          NX_NO_CLOUD: 'true',
          GOVERNANCE_NATIVE_TRACE: trace,
          NODE_OPTIONS:
            '--require=' +
            JSON.stringify(
              path.join(import.meta.dirname, 'trace-candidate.cjs'),
            ),
        },
      });
      assert.equal(expectedExit, 0, label);
    } catch (error) {
      if (!expectedExit || error.status !== expectedExit) throw error;
      output = error.stdout;
    }
    if (native) {
      assert.ok(existsSync(trace), label + ' must execute a native operation');
      const calls = readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert.ok(
        calls.every(
          (c) =>
            c.filename ===
            path.join(
              coreDir,
              'bindings/napi/dist/native/governance-core.node',
            ),
        ),
        label,
      );
      console.log(label, calls.map((c) => c.name).join(', '));
    } else
      assert.equal(
        existsSync(trace),
        false,
        label + ' must use the released JavaScript',
      );
    return output;
  }
  const summaries = [];
  for (const [dir, tech] of [
    ['ts', 'typescript'],
    ['dbt', 'dbt'],
  ]) {
    const result = JSON.parse(
      invoke(
        dir,
        [
          path.join(
            consumer,
            'node_modules/@anarchitects/governance-cli/dist/bin/agov.js',
          ),
          'assess',
          '--config',
          'agov.config.json',
          '--format',
          'json',
        ],
        { cwd: path.join(consumer, dir) },
        tech === 'dbt' ? 1 : 0,
      ),
    );
    assert.equal(result.command, 'assess');
    assert.ok(result.assessment.workspace.nodes.length);
    assert.ok(
      result.assessment.measurements.some(
        (m) => m.sourcePluginId === 'governance-extension:' + tech,
      ),
    );
    summaries.push({
      nodes: result.assessment.workspace.nodes.map((n) => n.id),
      violations: result.assessment.violations.map((v) => v.id),
      measurements: result.assessment.measurements.map((m) => [m.id, m.score]),
      health: result.assessment.health.score,
    });
  }
  const runtime = JSON.parse(
    invoke(
      'dbt-runtime',
      [
        'node_modules/@anarchitects/governance-runtime-dbt/dist/bin/dbt-governance-runtime.js',
      ],
      {
        input: JSON.stringify({
          adapter: { paths: { projectDir: path.join(consumer, 'dbt') } },
        }),
      },
    ),
  );
  assert.equal(runtime.ok, true);
  assert.deepEqual(
    runtime.workspace.nodes.map((n) => n.id),
    summaries[1].nodes,
  );
  const nx = invoke(
    'nx',
    [
      path.join(consumer, 'node_modules/.bin/nx'),
      'run',
      'candidate-consumer:health',
      '--skipNxCache',
      '--output-style=static',
    ],
    { cwd: path.join(consumer, 'nx-fixture') },
  );
  const report = JSON.parse(nx.match(/^\{[\s\S]*?^\}/m)?.[0] ?? 'null');
  assert.ok(report?.workspace.nodes.some((n) => n.id === 'candidate-consumer'));
  summaries.push({
    nxHealth: report.health.score,
    dbtRuntime: runtime.measurements.map((m) => [m.id, m.score]),
  });
  return summaries;
}

try {
  for (const dir of [consumer, bin]) mkdirSync(dir);
  symlinkSync(process.execPath, path.join(bin, 'node'));
  symlinkSync('/bin/sh', path.join(bin, 'sh'));
  for (const project of packages) {
    const dir = path.join(projects, project);
    const [pack] = JSON.parse(
      run(
        process.execPath,
        [
          npm,
          'pack',
          '--json',
          '--ignore-scripts',
          '--pack-destination',
          scratch,
        ],
        { cwd: dir },
      ),
    );
    manifest.dependencies[pack.name] =
      'file:' + path.join(scratch, pack.filename);
  }
  fixtures();
  install(candidate);
  if (published) verifyWorkspaceConsumers();
  for (const file of ['LICENSE', 'NOTICE', 'README.md', 'dist/index.d.ts'])
    assert.ok(existsSync(path.join(coreDir, file)), file);
  const referenceDir = path.join(scratch, 'reference');
  mkdirSync(referenceDir);
  run('tar', ['-xz', '-C', referenceDir, '-f', '-'], {
    input: readFileSync(prior),
  });
  const loadPublic = async (dir) => {
    const entry = path.join(dir, 'consumer.mjs');
    writeFileSync(entry, `export * from '${coreName}';\n`);
    return import(pathToFileURL(entry));
  };
  const host = await loadPublic(consumer);
  const reference = await loadPublic(path.join(referenceDir, 'package'));
  verifyRuntimeSurface(host);
  for (const entry of cases) await verifyCase(host, entry);
  await verifyCallbackBoundary(
    reference,
    host,
    host.buildGovernanceAssessmentArtifacts,
  );
  if (mode === '--portable' || published) {
    const verify = path.join(import.meta.dirname, 'verify-portable-entry.mjs');
    for (const args of [
      ['--no-addons', verify, consumer],
      ...(linuxFallback ? [] : [[verify, consumer, '--reject-addon']]),
      [verify, consumer, 'linux', 'x64', process.version],
      [verify, consumer, 'darwin', 'x64', process.version],
      [verify, consumer, 'darwin', 'arm64', 'v22.0.0'],
    ])
      process.stdout.write(run(process.execPath, args));
  }
  const observed = exercise(!linuxFallback);
  if (published) {
    console.log('Current Community packages passed with registry Core 0.4.5.');
    // The source packages require ^0.4.5. Exercise the consumer rollback with
    // the published companion versions that support both Core versions.
    for (const [project, version] of Object.entries({
      cli: '0.6.1',
      'adapter-typescript': '0.4.2',
      'extension-typescript': '0.2.2',
      'adapter-dbt': '0.1.10',
      'extension-dbt': '0.1.11',
      'runtime-dbt': '0.1.8',
    }))
      manifest.dependencies['@anarchitects/governance-' + project] = version;
    install(candidate);
    assert.deepEqual(exercise(!linuxFallback), observed);
    console.log(
      'Published Community packages passed with registry Core 0.4.5.',
    );
  }
  install(prior);
  assert.deepEqual(exercise(false), observed);
  console.log(
    'Passed packed named imports and declarations, ' +
      cases.length +
      ' cases, callback parity, real consumers and rollback.',
    integrity(candidate),
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
