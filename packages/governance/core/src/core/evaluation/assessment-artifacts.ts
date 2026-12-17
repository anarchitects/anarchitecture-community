import type {
  GovernanceCapability,
  GovernanceDiagnostic,
  GovernanceWorkspaceAdapterResult,
} from '../adapter/adapter.js';
import { buildGovernanceWorkspace } from '../adapter/adapter.js';
import { buildGovernanceAssessment, buildTopIssues } from './assessment.js';
import {
  applyGovernanceExceptions,
  buildGovernanceExceptionReport,
  createEmptyGovernanceExceptionReport,
  type GovernanceExceptionApplicationResult,
} from '../diagnostics/exception-runtime.js';
import {
  applyGovernanceEnrichers,
  collectGovernanceMeasurements,
  collectGovernanceSignals,
  evaluateGovernanceRulePacks,
  type GovernanceExtensionDiagnostic,
  type GovernanceExtensionHostContext,
  type GovernanceExtensionRegistry,
} from '../../extensions/index.js';
import type { GovernanceExtensionModelExpansionMap } from '../../extensions/model-expansions.js';
import {
  buildGovernanceRecommendations,
  calculateGovernanceHealth,
} from './health.js';
import { calculateGovernanceMetrics } from './metrics.js';
import type {
  GovernanceAssessment,
  GovernanceNode,
  GovernanceWorkspace,
  Measurement,
  Recommendation,
  Violation,
} from '../model/models.js';
import type { GovernanceException } from '../diagnostics/exceptions.js';
import type { GovernanceProfile } from './profile.js';
import {
  normalizeGovernanceProfile,
  type GovernanceDomainBoundaryRuleOptions,
} from './profile.js';
import { evaluateGovernancePolicies } from './built-in-rules.js';
import {
  buildGovernanceConformanceSignals,
  buildGovernanceGraphSignals,
  buildGovernancePolicySignals,
  mergeGovernanceSignals,
  type GovernanceConformanceFinding,
  type GovernanceConformanceSnapshot,
  type GovernanceGraphSnapshot,
} from './signal-builders.js';
import type { GovernanceSignal } from './signals.js';

export interface BuildGovernanceAssessmentArtifactsInput {
  profile: GovernanceProfile;
  includeTopSignals?: boolean;
  workspaceAdapterResult?: GovernanceWorkspaceAdapterResult;
  workspace?: GovernanceWorkspace;
  warnings?: string[];
  exceptions?: GovernanceException[];
  conformanceFindings?: GovernanceConformanceFinding[];
  graphSnapshot?: GovernanceGraphSnapshot;
  capabilities?: GovernanceCapability[];
  diagnostics?: GovernanceDiagnostic[];
  extensionRegistry?: GovernanceExtensionRegistry;
  extensionContext?: GovernanceExtensionHostContext;
  extensionDiagnostics?: GovernanceExtensionDiagnostic[];
  assessmentExtensions?: GovernanceExtensionModelExpansionMap;
  asOf?: Date;
}

export interface GovernanceAssessmentArtifacts {
  workspace: GovernanceWorkspace;
  assessment: GovernanceAssessment;
  violations: Violation[];
  signals: GovernanceSignal[];
  measurements: Measurement[];
  recommendations: Recommendation[];
  exceptionApplication: GovernanceExceptionApplicationResult;
  extensionDiagnostics: GovernanceExtensionDiagnostic[];
  capabilities: GovernanceCapability[];
  diagnostics: GovernanceDiagnostic[];
}

function assessPolicy(
  input: BuildGovernanceAssessmentArtifactsInput,
  enrichedWorkspace: GovernanceWorkspace,
) {
  const builtInViolations = evaluateGovernancePolicies({
    workspace: enrichedWorkspace,
    profile: input.profile,
  });
  return applyGovernanceExceptions({
    exceptions: input.exceptions ?? [],
    policyViolations: builtInViolations,
    conformanceFindings: input.conformanceFindings ?? [],
    asOf: input.asOf ?? new Date(),
  });
}

function coreSignals(
  input: BuildGovernanceAssessmentArtifactsInput,
  enrichedWorkspace: GovernanceWorkspace,
  exceptionApplication: GovernanceExceptionApplicationResult,
) {
  const normalizedProfile = normalizeGovernanceProfile(input.profile);
  const domainBoundaryOptions = normalizedProfile.rules['domain-boundary']
    ?.options as GovernanceDomainBoundaryRuleOptions | undefined;

  const graphSignals = buildGovernanceGraphSignals(
    input.graphSnapshot ?? buildGraphSnapshotFromWorkspace(enrichedWorkspace),
    {
      allowedDomainDependencies: domainBoundaryOptions?.allowedDependencies,
    },
  );
  const policySignals = buildGovernancePolicySignals(
    exceptionApplication.activePolicyViolations,
    {
      createdAt: input.graphSnapshot?.extractedAt ?? new Date().toISOString(),
    },
  );
  const conformanceSignals =
    exceptionApplication.activeConformanceFindings.length > 0
      ? buildGovernanceConformanceSignals({
          extractedAt:
            input.graphSnapshot?.extractedAt ?? new Date().toISOString(),
          findings: exceptionApplication.activeConformanceFindings,
        } satisfies GovernanceConformanceSnapshot)
      : [];
  return mergeGovernanceSignals(
    graphSignals,
    conformanceSignals,
    policySignals,
  );
}

function finishAssessment(
  input: BuildGovernanceAssessmentArtifactsInput,
  enrichedWorkspace: GovernanceWorkspace,
  exceptionApplication: GovernanceExceptionApplicationResult,
  violations: Violation[],
  signals: GovernanceSignal[],
  measurements: Measurement[],
) {
  const topIssues = buildTopIssues(signals);
  const recommendations = buildGovernanceRecommendations(
    violations,
    measurements,
  );
  const health = calculateGovernanceHealth(
    measurements,
    input.profile.metrics,
    input.profile.health.statusThresholds,
    {
      topIssues,
    },
  );
  const assessment = buildGovernanceAssessment({
    workspace: enrichedWorkspace,
    profile: input.profile.name,
    warnings: input.warnings ?? [],
    includeTopSignals: input.includeTopSignals,
    exceptions:
      input.exceptions && input.exceptions.length > 0
        ? buildGovernanceExceptionReport(exceptionApplication)
        : createEmptyGovernanceExceptionReport(),
    violations,
    signals,
    measurements,
    health,
    recommendations,
    ...(input.assessmentExtensions
      ? { extensions: input.assessmentExtensions }
      : {}),
  });

  return { assessment, recommendations };
}

// Private entry for the Node host. Both implementations dispatch callbacks here.
export const assessmentStages = {
  resolveWorkspace,
  assessPolicy,
  coreSignals,
  mergeSignals: mergeGovernanceSignals,
  measurements: calculateGovernanceMetrics,
  finishAssessment,
};

export function buildGovernanceAssessmentArtifacts(
  input: BuildGovernanceAssessmentArtifactsInput,
): Promise<GovernanceAssessmentArtifacts> {
  return runAssessment(input, assessmentStages);
}

export async function runAssessment(
  input: BuildGovernanceAssessmentArtifactsInput,
  stages: typeof assessmentStages,
): Promise<GovernanceAssessmentArtifacts> {
  const workspace = stages.resolveWorkspace(input);
  const extensionDiagnostics = [...(input.extensionDiagnostics ?? [])];
  const diagnostics = [...(input.diagnostics ?? [])];
  const capabilities = [...(input.capabilities ?? [])];
  const registry = input.extensionRegistry;
  const context = input.extensionContext;

  const enrichedWorkspace =
    registry && context
      ? await applyGovernanceEnrichers(registry, {
          workspace,
          profile: input.profile,
          context,
        })
      : workspace;

  const exceptionApplication = stages.assessPolicy(input, enrichedWorkspace);
  const extensionViolations =
    registry && context
      ? await evaluateGovernanceRulePacks(registry, {
          workspace: enrichedWorkspace,
          profile: input.profile,
          context,
        })
      : [];
  const violations = [
    ...exceptionApplication.activePolicyViolations,
    ...extensionViolations,
  ];
  const coreSignals = stages.coreSignals(
    input,
    enrichedWorkspace,
    exceptionApplication,
  );
  const extensionSignals =
    registry && context
      ? await collectGovernanceSignals(registry, {
          workspace: enrichedWorkspace,
          profile: input.profile,
          violations,
          signals: coreSignals,
          context,
        })
      : [];
  const signals = stages.mergeSignals(coreSignals, extensionSignals);

  const coreMeasurements = stages.measurements({
    workspace: enrichedWorkspace,
    signals,
    profile: input.profile,
  });
  const extensionMeasurements =
    registry && context
      ? await collectGovernanceMeasurements(registry, {
          workspace: enrichedWorkspace,
          profile: input.profile,
          signals,
          measurements: coreMeasurements,
          violations,
          context,
        })
      : [];
  const measurements = [...coreMeasurements, ...extensionMeasurements];
  const { assessment, recommendations } = stages.finishAssessment(
    input,
    enrichedWorkspace,
    exceptionApplication,
    violations,
    signals,
    measurements,
  );
  return {
    workspace: enrichedWorkspace,
    assessment,
    violations,
    signals,
    measurements,
    recommendations,
    exceptionApplication,
    extensionDiagnostics,
    capabilities,
    diagnostics,
  };
}

function resolveWorkspace(
  input: BuildGovernanceAssessmentArtifactsInput,
): GovernanceWorkspace {
  if (input.workspace) {
    return input.workspace;
  }

  if (input.workspaceAdapterResult) {
    return buildGovernanceWorkspace(input.workspaceAdapterResult);
  }

  throw new Error(
    'buildGovernanceAssessmentArtifacts requires either workspace or workspaceAdapterResult.',
  );
}

function buildGraphSnapshotFromWorkspace(
  workspace: GovernanceWorkspace,
): GovernanceGraphSnapshot {
  return {
    extractedAt: new Date().toISOString(),
    nodes: workspace.nodes.map((node) => ({
      id: node.id,
      domain: resolveNodeDomain(node),
    })),
    relations: workspace.relations.map((relation) => ({
      id: relation.id,
      sourceNodeId: relation.sourceNodeId,
      targetNodeId: relation.targetNodeId,
      kind: relation.kind,
      metadata: relation.metadata,
    })),
  };
}

function resolveNodeDomain(node: GovernanceNode): string | undefined {
  const domain = node.classification?.domain ?? node.classification?.scope;
  return typeof domain === 'string' && domain.length > 0 ? domain : undefined;
}
