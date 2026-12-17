import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as core from '../../packages/governance/core/dist/index.js';

import * as facade from '../../packages/governance/core/host/index.mjs';
import {
  cases,
  verifyCase,
  verifyRuntimeSurface,
} from '../../packages/governance/core/tests/conformance/replay.ts';
import { verifyCallbackBoundary } from '../../packages/governance/core/tests/conformance/callbacks.mjs';

const require = createRequire(import.meta.url);
const binding = require('../../packages/governance/core/bindings/napi/dist/native/governance-core.node');
assert.equal(binding.builtInRulePackId(), core.CORE_BUILT_IN_RULE_PACK_ID);

verifyRuntimeSurface(facade);
for (const entry of cases) await verifyCase(facade, entry);
assert.equal(
  facade.evaluateBuiltInGovernancePolicies,
  facade.evaluateGovernancePolicies,
);
assert.equal(facade.calculateMetrics, facade.calculateGovernanceMetrics);
assert.equal(
  facade.normalizeGovernanceWorkspace,
  facade.buildGovernanceWorkspace,
);
const metadata = { ref: 0 };
const tags = ['api'];
const workspace = facade.buildGovernanceWorkspace({
  nodes: [{ id: 'api', tags, metadata }],
  metadata,
});
assert.equal(workspace.metadata, metadata);
assert.equal(workspace.nodes[0].metadata, metadata);
assert.equal(workspace.nodes[0].tags, tags);
await verifyCallbackBoundary(
  core,
  facade,
  facade.buildGovernanceAssessmentArtifacts,
);
