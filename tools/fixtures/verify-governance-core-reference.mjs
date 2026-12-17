import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  cases,
  surface,
  verifyCase,
  verifyRuntimeSurface,
} from '../../packages/governance/core/tests/conformance/replay.ts';

const pin = JSON.parse(
  readFileSync(
    new URL(
      '../../packages/governance/core/tests/conformance/v1/release.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
assert.ok(process.argv[2], 'Pass the path to the released npm .tgz');
const archive = readFileSync(process.argv[2]);
assert.equal(
  'sha512-' + createHash('sha512').update(archive).digest('base64'),
  pin.integrity,
);

// Feed the verified bytes to tar. An external file changing after verification
// cannot change the contents that are imported.
const scratch = mkdtempSync(join(tmpdir(), 'governance-core-reference-'));
try {
  execFileSync('tar', ['-xz', '-C', scratch, '-f', '-'], { input: archive });
  const root = join(scratch, 'package');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, pin.name);
  assert.equal(manifest.version, pin.version);
  // Node's package self-reference exercises the published root export map.
  const consumer = join(root, 'reference-consumer.mjs');
  writeFileSync(consumer, "export * from '@anarchitects/governance-core';\n", {
    flag: 'wx',
  });
  const core = await import(pathToFileURL(consumer));
  verifyRuntimeSurface(core);

  const declarations = join(root, manifest.exports['.'].types);
  const program = ts.createProgram([declarations], {
    module: ts.ModuleKind.NodeNext,
    types: [],
  });
  const checker = program.getTypeChecker();
  const entry = program.getSourceFile(declarations);
  const symbols = checker.getExportsOfModule(
    checker.getSymbolAtLocation(entry),
  );
  const inventory = {};
  for (const symbol of symbols) {
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const source = target.declarations[0].getSourceFile().fileName;
    const group = relative(join(root, 'dist'), source).split('\\').join('/');
    const names = (inventory[group] ??= { values: [], types: [] });
    names[Object.hasOwn(core, symbol.name) ? 'values' : 'types'].push(
      symbol.name,
    );
  }
  for (const group of Object.values(inventory)) {
    group.values.sort();
    group.types.sort();
  }
  assert.deepStrictEqual(inventory, surface);
  for (const entry of cases) await verifyCase(core, entry);
  if (process.argv.includes('--native')) {
    const host = await import('../../packages/governance/core/dist/index.js');
    const { buildGovernanceAssessmentArtifacts } = await import(
      '../../packages/governance/core/host/assessment.mjs'
    );
    const { verifyCallbackBoundary } = await import(
      '../../packages/governance/core/tests/conformance/callbacks.mjs'
    );
    await verifyCallbackBoundary(
      core,
      host,
      buildGovernanceAssessmentArtifacts,
    );
    console.log(
      'Verified native callback behavior and the documented unsupported-data error.',
    );
  }
  console.log(
    `${pin.name}@${pin.version}: verified archive, ${symbols.length} root exports and ${cases.length} cases`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
