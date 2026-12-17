//! Assessment assembly and deterministic report breakdowns.

use crate::{exceptions::*, metrics::*, normalize_workspace, policy::*, signals::*, wire::*};
use std::collections::HashMap;

fn subjects(signal: &Value) -> Vec<&str> {
    let nodes = strings(&signal["relatedNodeIds"]);
    let node = field(signal, "nodeId");
    let relations = unique(
        std::iter::once(field(signal, "relationId"))
            .chain(strings(&signal["relatedRelationIds"]))
            .filter(|s| !s.is_empty()),
    );
    if relations.is_empty() {
        return unique(std::iter::once(node).chain(nodes).filter(|s| !s.is_empty()));
    }
    let metadata = &signal["metadata"];
    if signal["type"] != "missing-domain-context" {
        return relations;
    }
    let (Some(source), Some(target)) = (
        metadata["missingSourceDomain"].as_bool(),
        metadata["missingTargetDomain"].as_bool(),
    ) else {
        return relations;
    };
    let other = nodes.filter(|s| *s != node).find(|s| !s.is_empty());
    if source && node.is_empty() || target && other.is_none() {
        return relations;
    }
    unique(
        relations
            .into_iter()
            .chain(source.then_some(node))
            .chain(other.filter(|_| target)),
    )
}
/// Group signals by scope, then rank them for the top-issues or top-signals view.
pub fn top_groups(signals: &[Value], issues_only: bool) -> Vec<Value> {
    let mut groups = Vec::<Value>::new();
    let mut slots = HashMap::<String, usize>::new();
    for s in signals {
        let severity = field(s, "severity");
        if issues_only && !matches!(severity, "warning" | "error") {
            continue;
        }
        let key = format!(
            "{}|{}|{}|{}",
            field(s, "type"),
            field(s, "source"),
            severity,
            scope(s)
        );
        let i = *slots.entry(key).or_insert(groups.len());
        if i == groups.len() {
            let mut item = pick(
                s,
                &["type", "source", "severity", "message", "sourcePluginId"],
            );
            item["subjects"] = json!(subjects(s));
            item["count"] = json!(1);
            groups.push(item);
        } else {
            let item = &mut groups[i];
            item["count"] = json!(item["count"].as_u64().unwrap() + 1);
            item["subjects"] = json!(unique(strings(&item["subjects"]).chain(subjects(s))));
        }
        let item = &mut groups[i];
        if item.get("ruleId").is_none() && !field(&s["metadata"], "ruleId").is_empty() {
            item["ruleId"] = s["metadata"]["ruleId"].clone()
        }
        if item.get("sourcePluginId").is_none() {
            merge(item, &pick(s, &["sourcePluginId"]))
        }
    }
    groups.sort_by(|a, b| {
        let by_rank =
            |order: &[&str], key: &str| rank(order, field(a, key)).cmp(&rank(order, field(b, key)));
        let types = || cmp(field(a, "type"), field(b, "type"));
        let order = if issues_only {
            by_rank(&["error", "warning", "info"], "severity")
                .then_with(|| b["count"].as_u64().cmp(&a["count"].as_u64()))
                .then_with(|| {
                    if TYPES.contains(&field(a, "type")) && TYPES.contains(&field(b, "type")) {
                        by_rank(&TYPES, "type")
                    } else {
                        types()
                    }
                })
                .then_with(|| by_rank(&SOURCES, "source"))
        } else {
            by_rank(&SOURCES, "source")
                .then_with(|| by_rank(&SEVERITIES, "severity"))
                .then_with(types)
        };
        order
            .then_with(|| {
                cmp(
                    &strings(&a["subjects"]).collect::<Vec<_>>().join(","),
                    &strings(&b["subjects"]).collect::<Vec<_>>().join(","),
                )
            })
            .then_with(|| cmp(field(a, "message"), field(b, "message")))
    });
    groups
}
/// Count signals by source, type and severity in report order.
pub fn signal_breakdown(signals: &[Value]) -> Value {
    let counts = |key: &str, order: &[&str], include_zero: bool, extras: bool| {
        let mut keys: Vec<_> = order
            .iter()
            .copied()
            .filter(|k| include_zero || signals.iter().any(|s| s[key] == *k))
            .collect();
        if extras {
            keys.extend(unique(
                signals
                    .iter()
                    .map(|s| field(s, key))
                    .filter(|k| !order.contains(k)),
            ))
        }
        keys.iter()
            .map(|k| {
                json!({
                    (key): k,
                    "count": signals.iter().filter(|s|s[key]==**k).count()
                })
            })
            .collect::<Vec<_>>()
    };
    json!({
        "total": signals.len(),
        "bySource": counts("source",&SOURCES,true,true),
        "byType": counts("type",&TYPES,false,true),
        "bySeverity": counts("severity",&SEVERITIES,true,false)
    })
}
pub(crate) const FAMILIES: [&str; 4] = ["architecture", "boundaries", "ownership", "documentation"];
/// Group measurements by family and calculate rounded family scores.
pub fn metric_breakdown(metrics: &[Value]) -> Value {
    let mut families = unique(metrics.iter().map(|m| field(m, "family")));
    families.sort_by_key(|f| rank(&FAMILIES, f));
    let groups = families
        .iter()
        .map(|f| {
            let mut ms: Vec<_> = metrics
                .iter()
                .filter(|m| m["family"] == **f)
                .map(|m| pick(m, &["id", "name", "score"]))
                .collect();
            ms.sort_by(|a, b| cmp(field(a, "id"), field(b, "id")));
            let mean = ms.iter().filter_map(|m| m["score"].as_f64()).sum::<f64>() / ms.len() as f64;
            json!({
                "family": f,
                "score": num((mean+0.5).floor()),
                "measurements": ms
            })
        })
        .collect::<Vec<_>>();
    json!({"families": groups})
}

/// Assemble a report from evaluated inputs, optionally filtering by report type.
pub fn build_assessment(input: &Value) -> Value {
    let report = field(input, "reportType");
    let filter = |key: &str, field_name: &str| {
        let metric = field_name == "family";
        list(&input[key])
            .iter()
            .filter(|x| match report {
                "boundaries" => {
                    field(x, field_name) == if metric { "boundaries" } else { "boundary" }
                }
                "ownership" => x[field_name] == "ownership",
                "architecture" => {
                    x[field_name] != "ownership" && (!metric || x[field_name] != "documentation")
                }
                _ => true,
            })
            .cloned()
            .collect::<Vec<_>>()
    };
    let signals = filter("signals", "category");
    let metrics = filter("measurements", "family");
    let mut a = pick(input, &["workspace", "profile", "exceptions", "health"]);
    for key in [
        "findings",
        "scores",
        "scope",
        "perspectives",
        "extensions",
        "metadata",
    ] {
        if let Some(value) = input.get(key).filter(|v| !v.is_null()) {
            a[key] = value.clone()
        }
    }
    a["warnings"] = json!(list(&input["warnings"]));
    a["violations"] = json!(filter("violations", "category"));
    a["recommendations"] = json!(list(&input["recommendations"]));
    a["signalBreakdown"] = signal_breakdown(&signals);
    a["metricBreakdown"] = metric_breakdown(&metrics);
    a["topIssues"] = json!(top_groups(&signals, true));
    if input["includeTopSignals"] == true {
        a["topSignals"] = json!(top_groups(&signals, false))
    }
    a["signals"] = Value::Array(signals);
    a["measurements"] = Value::Array(metrics);
    a
}

/// Resolve an assessment's canonical workspace or normalize the adapter result.
pub fn assessment_workspace(input: &Value) -> Result<Value, EvaluationError> {
    let workspace = if input["workspace"].is_object() {
        input["workspace"].clone()
    } else if input["workspaceAdapterResult"].is_object() {
        let w = normalize_workspace(&input["workspaceAdapterResult"])
            .map_err(|e| EvaluationError::invalid(e.to_string()))?;
        serde_json::to_value(w).map_err(|e| EvaluationError::new(e.to_string()))?
    } else {
        return Err(EvaluationError::new(
            "buildGovernanceAssessmentArtifacts requires either workspace or workspaceAdapterResult.",
        ));
    };
    Ok(workspace)
}

/// Evaluate built-ins and exceptions before the host invokes extension rule packs.
pub fn assess_policy(input: &Value, workspace: &Value) -> Result<Value, EvaluationError> {
    let profile = &input["profile"];
    let normalized = normalize_profile(profile, &Value::Null)?;
    let policy = evaluate_normalized(workspace, &normalized, false)?;
    let clock = now();
    apply_exceptions(
        list(&input["exceptions"]),
        &policy,
        list(&input["conformanceFindings"]),
        millis(input["asOf"].as_str().unwrap_or(&clock))
            .ok_or_else(|| EvaluationError::new("Invalid asOf timestamp."))?,
    )
}

/// Build signals from the active built-ins and conformance findings after rule callbacks.
pub fn assessment_signals(
    input: &Value,
    workspace: &Value,
    application: &Value,
) -> Result<Vec<Value>, EvaluationError> {
    let normalized = normalize_profile(&input["profile"], &Value::Null)?;
    let violations = list(&application["activePolicyViolations"]);
    let mut snapshot = input["graphSnapshot"].clone();
    if snapshot.is_null() {
        let nodes: Vec<_> = list(&workspace["nodes"])
            .iter()
            .map(|n| {
                let mut item = pick(n, &["id"]);
                let classification = &n["classification"];
                let domain = classification
                    .get("domain")
                    .filter(|v| !v.is_null())
                    .unwrap_or(&classification["scope"]);
                if !string(domain).is_empty() {
                    item["domain"] = domain.clone()
                }
                item
            })
            .collect();
        snapshot = json!({"extractedAt":now(),"nodes":nodes,"relations":workspace["relations"]});
    }
    let mut signals = graph_signals(
        &snapshot,
        &normalized["rules"]["domain-boundary"]["options"]["allowedDependencies"],
    );
    signals.extend(conformance_signals(&json!({
        "extractedAt": snapshot["extractedAt"],
        "findings": application["activeConformanceFindings"]
    })));
    signals.extend(policy_signals(violations, field(&snapshot, "extractedAt")));
    Ok(merge_signals(signals))
}

/// Complete the report after incorporating host-provided violations, signals and measurements.
pub fn finish_assessment(
    input: &Value,
    workspace: &Value,
    application: &Value,
    violations: &[Value],
    signals: &[Value],
    measurements: &[Value],
) -> Value {
    let profile = &input["profile"];
    let recommendations = recommendations(violations, measurements);
    let health = calculate_health(
        measurements,
        &profile["metrics"],
        &profile["health"]["statusThresholds"],
        &json!({"topIssues": top_groups(signals,true)}),
    );
    let mut data = json!({
        "workspace": workspace,
        "profile": profile["name"],
        "includeTopSignals": input["includeTopSignals"],
        "warnings": input["warnings"],
        "exceptions": exception_report(application),
        "violations": violations,
        "signals": signals,
        "measurements": measurements,
        "health": health,
        "recommendations": recommendations
    });
    if let Some(ext) = input.get("assessmentExtensions").filter(|e| !e.is_null()) {
        data["extensions"] = ext.clone()
    }
    build_assessment(&data)
}

/// Assemble an assessment with no executable host. A registry and context require host dispatch.
pub fn assessment_artifacts(input: &Value) -> Result<Value, EvaluationError> {
    let workspace = assessment_workspace(input)?;
    if !input["extensionRegistry"].is_null() && !input["extensionContext"].is_null() {
        return Err(EvaluationError::new(
            "Executable extension registries require a Governance host.",
        ));
    }
    let application = assess_policy(input, &workspace)?;
    let violations = list(&application["activePolicyViolations"]);
    let signals = assessment_signals(input, &workspace, &application)?;
    let measurements = calculate_metrics(&workspace, &signals, &input["profile"]);
    let assessment = finish_assessment(
        input,
        &workspace,
        &application,
        violations,
        &signals,
        &measurements,
    );
    Ok(json!({
        "workspace": workspace,
        "assessment": assessment,
        "violations": violations,
        "signals": signals,
        "measurements": measurements,
        "recommendations": assessment["recommendations"],
        "exceptionApplication": application,
        "extensionDiagnostics": list(&input["extensionDiagnostics"]),
        "capabilities": list(&input["capabilities"]),
        "diagnostics": list(&input["diagnostics"])
    }))
}
