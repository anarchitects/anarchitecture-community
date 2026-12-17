use anarchitects_governance_core::{
    EvaluationError, assessment, handoff, metrics, policy, signals, snapshot,
};
use serde_json::{Value, json};

fn replay(case: &Value) -> Result<Value, EvaluationError> {
    let args = &case["args"];
    let a = &args[0];
    let b = &args[1];
    let string = |v: &Value| v.as_str().unwrap_or_default().to_owned();
    Ok(match case["operation"].as_str().unwrap() {
        "normalizeGovernanceProfile" => policy::normalize_profile(a, b)?,
        "evaluateGovernancePolicies" => {
            let (w, p) = if a.get("workspace").is_some() {
                (&a["workspace"], &a["profile"])
            } else {
                (a, b)
            };
            json!(policy::evaluate_policies(w, p)?)
        }
        "evaluateCorePack" => policy::evaluate_builtin_pack(&a["workspace"], &a["profile"])?,
        "buildGovernanceAssessmentArtifacts" => assessment::assessment_artifacts(a)?,
        "calculateGovernanceHealth" => {
            metrics::calculate_health(a.as_array().unwrap(), b, &args[2], &args[3])
        }
        "buildGovernanceConformanceSignals" => json!(signals::conformance_signals(a)),
        "buildGovernanceGraphSignals" => {
            json!(signals::graph_signals(a, &b["allowedDomainDependencies"]))
        }
        "buildGovernancePolicySignals" => json!(signals::policy_signals(
            a.as_array().unwrap(),
            &string(&b["createdAt"])
        )),
        "summarizeDrift" => json!(snapshot::drift_signals(a, b.as_f64().unwrap_or(0.02))),
        "buildDriftSummary" => snapshot::drift_summary(a.as_array().unwrap()),
        "compareSnapshots" => snapshot::compare_snapshots(a, b),
        "buildMetricSnapshot" => snapshot::metric_snapshot(a, b),
        "buildAiHandoffPayload" => handoff::ai_handoff(&string(a), b),
        "buildScopedRootCauseRequest" => handoff::scoped_request("root-cause", a)?,
        "buildScopedScorecardRequest" => handoff::scoped_request("scorecard", a)?,
        "buildScopedDriftRequest" => handoff::scoped_request("drift", a)?,
        other => panic!("Missing native replay for {other}"),
    })
}
#[test]
fn matches_published_evaluation_cases() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../tests/conformance/v1/cases.json")).unwrap();
    for case in cases {
        if matches!(
            case["operation"].as_str(),
            Some("buildGovernanceWorkspace" | "registeredRulePacks" | "listCapabilities")
        ) {
            continue;
        }
        let result = replay(&case);
        if let Some(error) = case.get("error") {
            let err = result.unwrap_err();
            assert_eq!(
                json!({"name":err.name,"message":err.message}),
                *error,
                "{}",
                case["id"]
            );
        } else {
            assert_eq!(result.unwrap(), case["expected"], "{}", case["id"]);
        }
    }
}

#[test]
fn executable_registries_require_a_host() {
    let result = assessment::assessment_artifacts(&json!({
        "workspace": { "nodes": [], "relations": [] },
        "extensionRegistry": { "rulePacks": [{}] },
        "extensionContext": {}
    }));
    assert_eq!(
        result.unwrap_err().message,
        "Executable extension registries require a Governance host."
    );
}
