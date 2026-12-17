import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const project = path.join(root, 'packages/governance/core');
const output = path.join(root, 'dist/governance-core-candidate');
if (
  process.platform !== 'darwin' ||
  process.arch !== 'arm64' ||
  Number(process.versions.napi) < 10
) {
  throw new Error(
    'The local npm candidate requires darwin-arm64 and Node-API 10.',
  );
}
const scratch = mkdtempSync(path.join(tmpdir(), 'governance-npm-'));
mkdirSync(output, { recursive: true });
const stagingOutput = mkdtempSync(path.join(output, '.pack-'));
try {
  const manifest = JSON.parse(
    readFileSync(path.join(project, 'package.json'), 'utf8'),
  );
  delete manifest.nx;
  delete manifest.publishConfig;
  manifest.private = true;
  manifest.os = ['darwin'];
  manifest.cpu = ['arm64'];
  manifest.main = manifest.module = './host/index.mjs';
  manifest.exports['.'] = {
    types: manifest.types,
    import: manifest.main,
    default: manifest.main,
  };
  const nativeDir = 'bindings/napi/dist/native';
  const addon = path.join(nativeDir, 'governance-core.node');
  manifest.files.push('host/*.mjs', addon, 'NOTICE');
  mkdirSync(path.join(scratch, nativeDir), { recursive: true });
  for (const dir of ['dist', 'host'])
    cpSync(path.join(project, dir), path.join(scratch, dir), {
      recursive: true,
    });
  copyFileSync(path.join(project, addon), path.join(scratch, addon));
  copyFileSync(
    path.join(project, 'README.md'),
    path.join(scratch, 'README.md'),
  );
  for (const file of ['LICENSE', 'NOTICE'])
    copyFileSync(path.join(root, file), path.join(scratch, file));
  writeFileSync(
    path.join(scratch, 'package.json'),
    JSON.stringify(manifest, null, 2),
  );
  const [pack] = JSON.parse(
    execFileSync(
      'npm',
      [
        'pack',
        '--ignore-scripts',
        '--json',
        '--pack-destination',
        stagingOutput,
      ],
      { cwd: scratch, encoding: 'utf8' },
    ),
  );
  renameSync(
    path.join(stagingOutput, pack.filename),
    path.join(output, pack.filename),
  );
  console.log(path.join(output, pack.filename), pack.integrity);
} finally {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(stagingOutput, { recursive: true, force: true });
}
