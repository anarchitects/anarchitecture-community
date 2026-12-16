//! Portable Governance workspace models and normalization.

mod workspace;
pub use workspace::{
    GovernanceNode, GovernanceProvenance, GovernanceRelation, GovernanceRuntimeReference,
    GovernanceWorkspace, NormalizationError, normalize_workspace,
};

/// Identifier of the built-in rule pack in the Governance Core 0.4.4 contract.
///
/// ```
/// use anarchitects_governance_core::CORE_BUILT_IN_RULE_PACK_ID;
/// assert_eq!(CORE_BUILT_IN_RULE_PACK_ID, "core");
/// ```
pub const CORE_BUILT_IN_RULE_PACK_ID: &str = "core";
