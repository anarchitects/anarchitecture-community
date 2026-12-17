// Copied into host/ in the release archive. Both paths use the same JS exports.
import { createRequire } from 'node:module';
import * as javascript from '../dist/index.js';
export * from '../dist/index.js';

const qualified =
  process.platform === 'darwin' &&
  process.arch === 'arm64' &&
  process.version === 'v24.24.0' &&
  Number(process.versions.napi) >= 10 &&
  process.features.require_module;

let implementation = javascript;
if (qualified) {
  try {
    implementation = createRequire(import.meta.url)('./index.mjs');
  } catch (error) {
    // Older system libraries and local addon policies can reject a binary
    // even on the qualified architecture. Decide before any consumer call.
    if (!['ERR_DLOPEN_FAILED', 'ERR_DLOPEN_DISABLED'].includes(error.code))
      throw error;
  }
}

export const {
  buildGovernanceAssessmentArtifacts,
  buildGovernanceWorkspace,
  buildGovernanceInventory,
  buildGovernanceWorkspaceFromAdapterResult,
  normalizeGovernanceWorkspace,
  evaluateGovernancePolicies,
  evaluateBuiltInGovernancePolicies,
  calculateGovernanceMetrics,
  calculateMetrics,
  mergeGovernanceSignals,
} = implementation;
