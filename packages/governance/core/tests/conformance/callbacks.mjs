import assert from 'node:assert/strict';

const profile = {
  name: 'host-test',
  layers: [],
  allowedDomainDependencies: {},
  ownership: { required: true },
  metrics: {},
  health: { statusThresholds: { goodMinScore: 80, warningMinScore: 60 } },
};
const timestamp = '2026-01-01T00:00:00.000Z';

function extension(id, register) {
  return {
    moduleSpecifier: id,
    sourceSpecifier: id,
    definition: { id, register },
  };
}

function fixture(core) {
  const capability = { id: 'vendor:graph', data: { version: 1 } };
  const registry = new core.DefaultGovernanceCapabilityRegistry([capability]);
  const inventory = core.buildGovernanceWorkspace({
    nodes: [{ id: 'n', kind: 'project' }],
    capabilities: [
      { id: 'capability:ownership', data: { sources: ['codeowners'] } },
    ],
  });
  const envelope = {
    extensionId: 'vendor:first',
    contractVersion: '1',
    data: { label: 'Δ', missing: null, describe: () => 'opaque' },
  };
  const context = {
    workspaceRoot: '.',
    profileName: profile.name,
    inventory,
    capabilities: registry,
    options: { lookup: () => 'host-only' },
  };
  const input = {
    profile,
    workspace: inventory,
    extensionContext: context,
    capabilities: registry.list(),
    diagnostics: [
      { code: 'adapter.hint', severity: 'info', message: 'preserve' },
    ],
    assessmentExtensions: { 'vendor:first': envelope },
    graphSnapshot: {
      extractedAt: timestamp,
      nodes: [{ id: 'n' }],
      relations: [],
    },
    includeTopSignals: true,
  };
  return { context, envelope, input };
}

async function successfulAssessment(core, assess) {
  const { context, envelope, input } = fixture(core);
  const started = [];
  let enriched;

  const finding = {
    id: 'vendor:first/finding',
    ruleId: 'custom',
    severity: 'warning',
    category: 'architecture',
    message: 'from callback',
    details: { lookup: context.options.lookup },
  };
  const diagnostic = {
    code: 'extension.hint',
    severity: 'info',
    message: 'keep',
  };
  const { registry, diagnostics } =
    await core.registerLoadedGovernanceExtensionsWithDiagnostics(
      context,
      [
        extension('vendor:first', async (host) => {
          await Promise.resolve();
          started.push('registered:first');
          assert.equal(host.context.options.lookup(), 'host-only');
          host.registerEnricher({
            async enrichWorkspace({ workspace }) {
              await Promise.resolve();
              started.push('enriched:first');
              enriched = core.withGovernanceExtensionModelExpansion(
                workspace,
                envelope,
              );
              return enriched;
            },
          });
          host.registerRulePack({
            async evaluate(args) {
              started.push('pack:first');
              assert.equal(args.workspace, enriched);
              assert.equal(args.context, context);
              assert.equal(
                args.context.capabilities.get('vendor:graph').data.version,
                1,
              );
              assert.equal(args.workspace.extensions['vendor:first'], envelope);
              await new Promise((resolve) => setImmediate(resolve));
              assert.ok(started.includes('pack:second'));
              const result = await core.evaluateRulePack(
                {
                  id: 'inner',
                  rules: [
                    {
                      id: 'one',
                      async evaluate() {
                        await Promise.resolve();
                        started.push('rule:one');
                        return { violations: [finding] };
                      },
                    },
                    {
                      id: 'two',
                      evaluate() {
                        started.push('rule:two');
                        return {};
                      },
                    },
                  ],
                },
                args,
              );
              return result.violations;
            },
          });
          host.registerSignalProvider({
            async provideSignals({ violations, signals }) {
              started.push('signals');
              assert.deepEqual(
                violations.slice(-2).map((v) => v.sourcePluginId),
                ['vendor:first', 'vendor:original'],
              );
              assert.ok(
                signals.every((signal) => signal.source !== 'extension'),
              );
              await new Promise((resolve) => setImmediate(resolve));
              assert.ok(started.includes('signals:second'));
              return [
                {
                  id: 'vendor:first/signal',
                  type: 'custom',
                  source: 'extension',
                  severity: 'warning',
                  category: 'architecture',
                  message: 'inspect',
                  createdAt: timestamp,
                  nodeId: 'n',
                  metadata: { ruleId: 'custom' },
                },
              ];
            },
          });
          host.registerMetricProvider({
            async provideMetrics({ violations, signals, measurements }) {
              started.push('metrics');
              assert.ok(violations.some((v) => v.id === finding.id));
              assert.equal(
                signals.find((s) => s.id === 'vendor:first/signal')
                  .sourcePluginId,
                'vendor:first',
              );
              assert.ok(measurements.length > 0);
              await new Promise((resolve) => setImmediate(resolve));
              assert.ok(started.includes('metrics:second'));
              return [
                {
                  id: 'vendor:first/score',
                  name: 'Custom',
                  family: 'architecture',
                  value: 12,
                  score: 12,
                  maxScore: 100,
                  unit: 'score',
                },
              ];
            },
          });
        }),
        extension('vendor:second', (host) => {
          started.push('registered:second');
          host.registerEnricher({
            enrichWorkspace({ workspace }) {
              started.push('enriched:second');
              assert.equal(workspace, enriched);
              return workspace;
            },
          });
          host.registerSignalProvider({
            provideSignals() {
              started.push('signals:second');
              // A later provider finishes first. The first registered signal still wins.
              return [
                {
                  id: 'vendor:first/signal',
                  type: 'custom',
                  source: 'extension',
                  severity: 'info',
                  category: 'architecture',
                  message: 'duplicate',
                  createdAt: timestamp,
                },
              ];
            },
          });
          host.registerMetricProvider({
            provideMetrics() {
              started.push('metrics:second');
              return [
                {
                  id: 'dependency-complexity',
                  name: 'Extension opinion',
                  family: 'architecture',
                  value: 5,
                  score: 5,
                  maxScore: 100,
                  unit: 'score',
                },
              ];
            },
          });
          host.registerRulePack({
            evaluate() {
              started.push('pack:second');
              return [
                {
                  ...finding,
                  id: 'vendor:second/finding',
                  sourcePluginId: 'vendor:original',
                },
              ];
            },
          });
        }),
      ],
      { diagnostics: [diagnostic] },
    );
  const result = await assess({
    ...input,
    extensionRegistry: registry,
    extensionDiagnostics: diagnostics,
  });
  assert.deepEqual(started, [
    'registered:first',
    'registered:second',
    'enriched:first',
    'enriched:second',
    'pack:first',
    'pack:second',
    'rule:one',
    'rule:two',
    'signals',
    'signals:second',
    'metrics',
    'metrics:second',
  ]);
  assert.equal(result.workspace, enriched);
  assert.equal(result.violations.at(-2).details.lookup, context.options.lookup);
  assert.equal(result.assessment.workspace, enriched);
  assert.equal(result.assessment.signals, result.signals);
  assert.equal(result.assessment.measurements, result.measurements);
  assert.equal(result.assessment.violations, result.violations);
  assert.equal(
    result.workspace.extensions['vendor:first'].data.describe(),
    'opaque',
  );
  assert.equal(result.assessment.extensions['vendor:first'], envelope);
  assert.equal(result.capabilities[0], input.capabilities[0]);
  assert.equal(result.extensionDiagnostics[0], diagnostic);
  assert.equal(result.diagnostics[0], input.diagnostics[0]);
  assert.deepEqual(
    result.measurements.slice(-2).map((m) => m.sourcePluginId),
    ['vendor:first', 'vendor:second'],
  );
  return result;
}

async function callbackFailures(core, assess) {
  const { context, input } = fixture(core);
  const reason = new RangeError('extension failed');
  const fail = () => {
    throw reason;
  };
  const reject = () => Promise.reject(reason);
  for (const [registerMethod, method] of [
    ['registerEnricher', 'enrichWorkspace'],
    ['registerRulePack', 'evaluate'],
    ['registerSignalProvider', 'provideSignals'],
    ['registerMetricProvider', 'provideMetrics'],
  ]) {
    for (const callback of [fail, reject]) {
      const registry = await core.registerLoadedGovernanceExtensions(context, [
        extension('vendor:broken', (host) =>
          host[registerMethod]({ [method]: callback }),
        ),
      ]);
      await assert.rejects(
        assess({ ...input, extensionRegistry: registry }),
        (error) => error === reason,
      );
    }
  }
  for (const callback of [fail, reject]) {
    await assert.rejects(
      core.registerLoadedGovernanceExtensions(context, [
        extension('vendor:broken', callback),
      ]),
      (error) =>
        error.name === 'GovernanceExtensionRegistrationError' &&
        error.diagnostics[0].code ===
          'governance.extension.registration_failed' &&
        error.diagnostics[0].extensionId === 'vendor:broken',
    );
  }
}

async function adapterAssessment(core, assess) {
  const { envelope, input } = fixture(core);
  const extensions = { 'vendor:first': envelope };
  const registry = await core.registerLoadedGovernanceExtensions(
    input.extensionContext,
    [
      extension('vendor:adapter', (host) =>
        host.registerRulePack({
          evaluate({ workspace }) {
            assert.equal(workspace.extensions, extensions);
            assert.equal(workspace.nodes[0].extensions, extensions);
            assert.equal(workspace.relations[0].extensions, extensions);
            return [];
          },
        }),
      ),
    ],
  );
  const adapter = {
    workspace: input.workspace,
    extensions,
    nodes: [{ id: 'n', kind: 'project', extensions }],
    relations: [
      { sourceNodeId: 'n', targetNodeId: 'n', kind: 'custom', extensions },
    ],
  };
  return assess({
    ...input,
    workspace: undefined,
    workspaceAdapterResult: adapter,
    extensionRegistry: registry,
  });
}

// Compare final portable artifacts against a separately supplied implementation.
// Identity and callback traces are checked inside each run before JSON conversion.
export async function verifyCallbackBoundary(reference, host, assess) {
  const expected = await successfulAssessment(
    reference,
    reference.buildGovernanceAssessmentArtifacts,
  );
  const actual = await successfulAssessment(host, assess);
  assert.deepEqual(
    JSON.parse(JSON.stringify(actual)),
    JSON.parse(JSON.stringify(expected)),
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await adapterAssessment(host, assess))),
    JSON.parse(
      JSON.stringify(
        await adapterAssessment(
          reference,
          reference.buildGovernanceAssessmentArtifacts,
        ),
      ),
    ),
  );
  await callbackFailures(
    reference,
    reference.buildGovernanceAssessmentArtifacts,
  );
  await callbackFailures(host, assess);
  await verifyConformanceCallback(reference, host, assess);
}

// Executable metadata survives signal derivation in the installed facade.
async function verifyConformanceCallback(reference, host, assess) {
  async function run(core, build, evidence) {
    const { input, context } = fixture(core);
    const finding = {
      ruleId: 'custom',
      category: 'compliance',
      severity: 'warning',
      message: 'opaque metadata in a derived signal',
      relatedNodeIds: [],
      relatedRelationIds: [],
      metadata: { evidence },
    };
    let invocations = 0;
    const registry = await core.registerLoadedGovernanceExtensions(context, [
      extension('vendor:count', (host) =>
        host.registerRulePack({
          evaluate() {
            invocations++;
            return [];
          },
        }),
      ),
    ]);
    const result = await build({
      ...input,
      extensionRegistry: registry,
      conformanceFindings: [finding],
    });
    assert.equal(invocations, 1);
    assert.equal(
      result.signals.find((s) => s.source === 'conformance').metadata.evidence,
      evidence,
    );
  }
  for (const evidence of [() => 'host-only', { source: 'consumer' }]) {
    await run(
      reference,
      reference.buildGovernanceAssessmentArtifacts,
      evidence,
    );
    await run(host, assess, evidence);
  }
}
