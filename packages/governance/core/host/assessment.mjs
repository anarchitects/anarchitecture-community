import { createRequire } from 'node:module';
import {
  applyGovernanceEnrichers,
  collectGovernanceMeasurements,
  collectGovernanceSignals,
  evaluateGovernanceRulePacks,
} from '../dist/index.js';

const binding = createRequire(import.meta.url)(
  '../bindings/napi/dist/native/governance-core.node',
);

// Functions belong to the host. A function accidentally placed in portable
// data must fail explicitly instead of disappearing during JSON.stringify.
function runStage(operation, input) {
  const request = JSON.stringify(input, (key, value) => {
    const unsupportedObject =
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) !== null &&
      Object.getPrototypeOf(value) !== Object.prototype;
    if (
      typeof value === 'function' ||
      typeof value === 'symbol' ||
      unsupportedObject ||
      (typeof value === 'number' && !Number.isFinite(value))
    ) {
      throw new TypeError(
        `Unsupported value in portable assessment field "${key}".`,
      );
    }
    return value;
  });
  try {
    return JSON.parse(operation(request));
  } catch (error) {
    if (error.code === 'InvalidArg') throw new TypeError(error.message);
    throw error;
  }
}

// Keep each extension envelope in JS while Rust selects and normalizes its
// owning subject. Its payload can contain values that JSON cannot represent.
function mapExtensions(subject, map) {
  if (subject?.extensions == null) return subject;
  return { ...subject, extensions: map(subject.extensions) };
}

function mapWorkspace(workspace, map) {
  if (!workspace) return workspace;
  const copy = { ...mapExtensions(workspace, map) };
  for (const key of ['nodes', 'relations']) {
    if (Array.isArray(copy[key]))
      copy[key] = copy[key].map((item) => mapExtensions(item, map));
  }
  return copy;
}

function resolveWorkspace(input) {
  if (input.workspace) return input.workspace;
  const opaque = [];
  const retain = (value) => opaque.push(value) - 1;
  const adapter = mapWorkspace(input.workspaceAdapterResult, retain);
  if (adapter?.workspace)
    adapter.workspace = mapWorkspace(adapter.workspace, retain);
  const normalized = runStage(binding.assessmentWorkspace, {
    workspaceAdapterResult: adapter,
  });
  return mapWorkspace(normalized, (index) => opaque[index]);
}

// Private candidate for the npm facade. Registry entries, the capability
// registry and host context retain their JS identity throughout dispatch.
export async function buildGovernanceAssessmentArtifacts(input) {
  const registry = input.extensionRegistry;
  const context = input.extensionContext;
  const workspace = resolveWorkspace(input);
  const extensionDiagnostics = [...(input.extensionDiagnostics ?? [])];
  const diagnostics = [...(input.diagnostics ?? [])];
  const capabilities = [...(input.capabilities ?? [])];
  const enriched =
    registry && context
      ? await applyGovernanceEnrichers(registry, {
          workspace,
          profile: input.profile,
          context,
        })
      : workspace;
  const portableWorkspace = () => mapWorkspace(enriched, () => undefined);
  const execution = () => ({
    workspace: enriched,
    profile: input.profile,
    context,
  });
  const application = runStage(binding.assessPolicy, {
    workspace: portableWorkspace(),
    profile: input.profile,
    exceptions: input.exceptions,
    conformanceFindings: input.conformanceFindings,
    asOf: input.asOf?.toISOString(),
  });
  const customViolations =
    registry && context
      ? await evaluateGovernanceRulePacks(registry, execution())
      : [];
  const violations = [
    ...application.activePolicyViolations,
    ...customViolations,
  ];
  const coreSignals = runStage(binding.assessmentSignals, {
    workspace: portableWorkspace(),
    profile: input.profile,
    graphSnapshot: input.graphSnapshot,
    application,
  });
  const customSignals =
    registry && context
      ? await collectGovernanceSignals(registry, {
          ...execution(),
          violations,
          signals: coreSignals,
        })
      : [];
  const contributed = [...coreSignals, ...customSignals];
  const signals = runStage(binding.mergeAssessmentSignals, {
    signals: contributed,
  }).map((index) => contributed[index]);
  const coreMeasurements = runStage(binding.assessmentMeasurements, {
    workspace: portableWorkspace(),
    profile: input.profile,
    signals,
  });
  const customMeasurements =
    registry && context
      ? await collectGovernanceMeasurements(registry, {
          ...execution(),
          signals,
          violations,
          measurements: coreMeasurements,
        })
      : [];
  const measurements = [...coreMeasurements, ...customMeasurements];
  const assessment = runStage(binding.finishAssessment, {
    profile: input.profile,
    warnings: input.warnings,
    includeTopSignals: input.includeTopSignals,
    application,
    signals,
    measurements,
    // At report assembly only rule IDs feed derived recommendations. Keep
    // extension-owned details on the objects returned to the caller.
    violations: violations.map(({ ruleId }) => ({ ruleId })),
  });

  // Preserve the shallow-copy contract of the report and its opaque expansions.
  assessment.workspace = enriched;
  assessment.signals = signals;
  assessment.measurements = measurements;
  assessment.violations = violations;
  if (input.assessmentExtensions)
    assessment.extensions = { ...input.assessmentExtensions };
  return {
    workspace: enriched,
    assessment,
    violations,
    signals,
    measurements,
    recommendations: [...assessment.recommendations],
    exceptionApplication: application,
    extensionDiagnostics,
    capabilities,
    diagnostics,
  };
}
