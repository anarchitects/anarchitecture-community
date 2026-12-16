import { describe, it } from 'vitest';
import * as core from '../../src/index.js';
import { cases, verifyCase, verifyRuntimeSurface } from './replay.js';

describe('Governance Core 0.4.4 reference', () => {
  it('preserves the published runtime exports', () =>
    verifyRuntimeSurface(core));
  it.each(cases)('$id', (entry) => verifyCase(core, entry));
});
