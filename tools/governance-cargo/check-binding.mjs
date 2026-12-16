import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CORE_BUILT_IN_RULE_PACK_ID } from '../../packages/governance/core/dist/index.js';

const require = createRequire(import.meta.url);
const binding = require('../../packages/governance/core/bindings/napi/dist/native/governance-core.node');
assert.equal(binding.builtInRulePackId(), CORE_BUILT_IN_RULE_PACK_ID);
