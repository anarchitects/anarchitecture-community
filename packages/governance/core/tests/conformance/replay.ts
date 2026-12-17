import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type * as GovernanceCore from '../../src/index.js';

type Core = typeof GovernanceCore;

interface ReferenceCase {
  id: string;
  operation: string;
  args: unknown[];
  expected?: unknown;
  error?: { name: string; message: string; diagnostics?: unknown };
  signalIdentityUtf8?: string;
}

export const cases: ReferenceCase[] = JSON.parse(
  readFileSync(new URL('./v1/cases.json', import.meta.url), 'utf8'),
);

export const surface: Record<string, { values: string[]; types: string[] }> =
  JSON.parse(
    readFileSync(new URL('./v1/exports.json', import.meta.url), 'utf8'),
  );

// Callbacks cannot cross a JSON boundary. These scenarios construct the
// host side and return the public result or propagate the public rejection.
async function extensionScenario(core: Core, ids: string[], fail: boolean) {
  const inventory = core.buildGovernanceWorkspace({});
  const context = {
    workspaceRoot: '.',
    profileName: 'reference',
    options: {},
    inventory,
    capabilities: new core.DefaultGovernanceCapabilityRegistry(),
  };
  const profile: GovernanceCore.GovernanceProfile = {
    name: 'reference',
    layers: [],
    allowedDomainDependencies: {},
    ownership: { required: false },
    metrics: {},
    health: { statusThresholds: { goodMinScore: 80, warningMinScore: 60 } },
  };
  const registry = await core.registerLoadedGovernanceExtensions(
    context,
    ids.map((id) => ({
      sourceSpecifier: id,
      moduleSpecifier: id,
      definition: {
        id,
        register(host) {
          host.registerRulePack({
            async evaluate() {
              if (fail) throw new RangeError('reference rule failed');
              return [
                {
                  id: id + '/finding',
                  ruleId: 'custom',
                  category: 'architecture',
                  severity: 'warning',
                  message: id,
                },
              ];
            },
          });
        },
      },
    })),
  );
  return core.evaluateGovernanceRulePacks(registry, {
    workspace: inventory,
    context,
    profile,
  });
}

export async function observe(core: Core, entry: ReferenceCase) {
  if (entry.operation === 'buildGovernanceAssessmentArtifacts') {
    const [{ asOf, ...input }] = entry.args as [
      Omit<GovernanceCore.BuildGovernanceAssessmentArtifactsInput, 'asOf'> & {
        asOf?: string;
      },
    ];
    return core.buildGovernanceAssessmentArtifacts({
      ...input,
      ...(asOf === undefined ? {} : { asOf: new Date(asOf) }),
    });
  }
  if (entry.operation === 'evaluateCorePack') {
    const [context] = entry.args as [GovernanceCore.GovernanceRuleContext];
    return core.evaluateRulePack(core.coreBuiltInRulePack, context);
  }
  if (entry.operation === 'registeredRulePacks') {
    const [ids, fail] = entry.args as [string[], boolean];
    return extensionScenario(core, ids, fail);
  }
  if (entry.operation === 'listCapabilities') {
    const [capabilities] = entry.args as [
      GovernanceCore.GovernanceCapability[],
    ];
    return new core.DefaultGovernanceCapabilityRegistry(capabilities).list();
  }
  const operation = core[entry.operation as keyof Core];
  assert.equal(typeof operation, 'function', entry.operation);
  return Reflect.apply(
    operation as (...args: unknown[]) => unknown,
    undefined,
    entry.args,
  );
}

export async function verifyCase(core: Core, entry: ReferenceCase) {
  assert.notEqual(
    Object.hasOwn(entry, 'expected'),
    Object.hasOwn(entry, 'error'),
    entry.id,
  );
  if (entry.error) {
    await assert.rejects(
      () => observe(core, entry),
      (error: unknown) => {
        assert.ok(error instanceof Error, entry.id);
        const observed = {
          name: error.name,
          message: error.message,
          ...('diagnostics' in error ? { diagnostics: error.diagnostics } : {}),
        };
        assert.deepStrictEqual(
          JSON.parse(JSON.stringify(observed)),
          entry.error,
          entry.id,
        );
        return true;
      },
    );
    return;
  }
  const value = await observe(core, entry);
  // Compare JSON wire values. Array order and explicit nulls are significant.
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(value)),
    entry.expected,
    entry.id,
  );
  if (entry.signalIdentityUtf8 !== undefined) {
    assert.ok(Array.isArray(value), entry.id);
    const hash = createHash('sha256')
      .update(entry.signalIdentityUtf8, 'utf8')
      .digest('hex');
    assert.equal(value[0].id, 'signal-' + hash.slice(0, 12), entry.id);
  }
}

export function verifyRuntimeSurface(core: Core) {
  const names = Object.values(surface).flatMap((group) => group.values);
  assert.deepStrictEqual(Object.keys(core).sort(), names.sort());
}
