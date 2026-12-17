import { createRequire } from 'node:module';
import { types } from 'node:util';
import {
  evaluateGovernancePolicies as evaluateInJs,
  buildGovernanceWorkspace as normalizeInJs,
} from '../dist/index.js';
import {
  assessmentStages as js,
  runAssessment,
} from '../dist/assessment-runtime.js';

const binding = createRequire(import.meta.url)(
  '../bindings/napi/dist/native/governance-core.node',
);

// Select the implementation before encoding. A fallback never replays a
// callback. Accessors, custom serializers and cyclic objects stay in JS.
function portable(value, ancestors = new Set()) {
  if (typeof value === 'string') return value.isWellFormed();
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number')
    return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== 'object' || types.isProxy(value) || ancestors.has(value))
    return false;
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (
    prototype !== (array ? Array.prototype : Object.prototype) &&
    prototype !== null
  )
    return false;
  ancestors.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const result =
    (!array || keys.length === value.length + 1) &&
    keys.every((key) => {
      if (array && key === 'length') return true;
      const field = descriptors[key];
      return (
        typeof key === 'string' &&
        key.isWellFormed() &&
        (!array || (String(key >>> 0) === key && Number(key) < value.length)) &&
        field.enumerable &&
        'value' in field &&
        portable(field.value, ancestors)
      );
    });
  ancestors.delete(value);
  return result;
}

function stage(operation, data, fallback) {
  if (!portable(data)) return fallback();
  try {
    return JSON.parse(operation(JSON.stringify(data)));
  } catch (error) {
    if (error.code === 'InvalidArg') throw new TypeError(error.message);
    throw error;
  }
}

// The normalizer carries these fields through by reference. Use local handles
// so Rust can select winning subjects without cloning a caller's evidence.
const carried = [
  'metadata',
  'capabilities',
  'diagnostics',
  'extensions',
  'tags',
  'classification',
  'ownership',
  'perspective',
  'source',
  'evidence',
  'authority',
  'confidence',
];

function mapGraphRecords(input, map) {
  const copy = map(input);
  for (const key of ['nodes', 'relations']) {
    if (Array.isArray(copy[key])) copy[key] = copy[key].map(map);
  }
  return copy;
}

export function buildGovernanceWorkspace(input) {
  // For malformed or JS-only inputs, keep the published coercion/error and
  // property-access behavior, including Map's object-key identity.
  if (!input || !portable(input)) return normalizeInJs(input);
  const nodes = input.nodes ?? input.workspace?.nodes ?? [];
  const relations = input.relations ?? input.workspace?.relations ?? [];
  if (
    !Array.isArray(nodes) ||
    !Array.isArray(relations) ||
    !nodes.every((n) => typeof n?.id === 'string') ||
    !relations.every(
      (r) =>
        typeof r?.sourceNodeId === 'string' &&
        typeof r.targetNodeId === 'string' &&
        (r.id == null || typeof r.id === 'string'),
    )
  )
    return normalizeInJs(input);
  const references = [];
  const encode = (record) => {
    const copy = { ...record };
    for (const key of carried) {
      if (copy[key] != null && typeof copy[key] === 'object') {
        copy[key] = { ref: references.push(copy[key]) - 1 };
      }
    }
    return copy;
  };
  const wire = mapGraphRecords(input, encode);
  if (input.workspace)
    wire.workspace = mapGraphRecords(input.workspace, encode);
  const result = JSON.parse(
    binding.assessmentWorkspace(
      JSON.stringify({ workspaceAdapterResult: wire }),
    ),
  );
  return mapGraphRecords(result, (record) => {
    const copy = { ...record };
    for (const key of carried) {
      if (Number.isInteger(copy[key]?.ref))
        copy[key] = references[copy[key].ref];
    }
    return copy;
  });
}

const nativeStages = {
  ...js,
  resolveWorkspace(input) {
    if (input.workspace || !input.workspaceAdapterResult)
      return js.resolveWorkspace(input);
    return buildGovernanceWorkspace(input.workspaceAdapterResult);
  },
  assessPolicy(input, workspace) {
    const fallback = () => js.assessPolicy(input, workspace);
    // The released exception result retains references to caller-owned records.
    if (input.exceptions?.length || input.conformanceFindings?.length)
      return fallback();
    return stage(
      binding.assessPolicy,
      { workspace, profile: input.profile },
      fallback,
    );
  },
  coreSignals(input, workspace, application) {
    // Derived conformance signals retain the finding's nested metadata values.
    if (application.activeConformanceFindings.length)
      return js.coreSignals(input, workspace, application);
    return stage(
      binding.assessmentSignals,
      {
        workspace,
        profile: input.profile,
        ...(input.graphSnapshot && { graphSnapshot: input.graphSnapshot }),
        application,
      },
      () => js.coreSignals(input, workspace, application),
    );
  },
  mergeSignals(...groups) {
    const signals = groups.flat();
    if (!portable(signals)) return js.mergeSignals(...groups);
    const indices = JSON.parse(
      binding.mergeAssessmentSignals(JSON.stringify({ signals })),
    );
    return indices.map((index) => signals[index]);
  },
  measurements(input) {
    return stage(binding.assessmentMeasurements, input, () =>
      js.measurements(input),
    );
  },
  finishAssessment(
    input,
    workspace,
    application,
    violations,
    signals,
    measurements,
  ) {
    const fallback = () =>
      js.finishAssessment(
        input,
        workspace,
        application,
        violations,
        signals,
        measurements,
      );
    const report = stage(
      binding.finishAssessment,
      {
        profile: input.profile,
        application,
        signals,
        measurements,
        violations: violations.map(({ ruleId }) => ({ ruleId })),
        ...(input.warnings && { warnings: input.warnings }),
        ...(input.includeTopSignals !== undefined && {
          includeTopSignals: input.includeTopSignals,
        }),
      },
      () => null,
    );
    if (!report) return fallback();
    report.workspace = workspace;
    report.signals = signals;
    report.measurements = measurements;
    report.violations = violations;
    if (input.assessmentExtensions)
      report.extensions = { ...input.assessmentExtensions };
    return { assessment: report, recommendations: [...report.recommendations] };
  },
};

export function buildGovernanceAssessmentArtifacts(input) {
  return runAssessment(input, nativeStages);
}

export function evaluateGovernancePolicies(
  workspaceOrContext,
  suppliedProfile,
) {
  const context =
    'workspace' in workspaceOrContext
      ? workspaceOrContext
      : { workspace: workspaceOrContext, profile: suppliedProfile };
  const { workspace, profile } = context;
  if (!profile) return evaluateInJs(context);
  return stage(binding.evaluatePolicies, { workspace, profile }, () =>
    evaluateInJs(context),
  );
}

export const calculateGovernanceMetrics = nativeStages.measurements;
export const mergeGovernanceSignals = nativeStages.mergeSignals;
