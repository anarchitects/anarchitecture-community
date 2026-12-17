// The staged candidate preserves the released root surface. Its assessment
// entry uses the same JS callback runner with Rust-backed semantic stages.
export * from '../dist/index.js';
export {
  buildGovernanceAssessmentArtifacts,
  buildGovernanceWorkspace,
  buildGovernanceWorkspace as buildGovernanceInventory,
  buildGovernanceWorkspace as buildGovernanceWorkspaceFromAdapterResult,
  buildGovernanceWorkspace as normalizeGovernanceWorkspace,
  evaluateGovernancePolicies,
  evaluateGovernancePolicies as evaluateBuiltInGovernancePolicies,
  calculateGovernanceMetrics,
  calculateGovernanceMetrics as calculateMetrics,
  mergeGovernanceSignals,
} from './assessment.mjs';
