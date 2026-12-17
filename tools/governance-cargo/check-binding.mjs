import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as core from '../../packages/governance/core/dist/index.js';

import { buildGovernanceAssessmentArtifacts } from '../../packages/governance/core/host/assessment.mjs';
import { verifyCallbackBoundary } from '../../packages/governance/core/tests/conformance/callbacks.mjs';

const require = createRequire(import.meta.url);
const binding = require('../../packages/governance/core/bindings/napi/dist/native/governance-core.node');
assert.equal(binding.builtInRulePackId(), core.CORE_BUILT_IN_RULE_PACK_ID);

await verifyCallbackBoundary(core, core, buildGovernanceAssessmentArtifacts);
