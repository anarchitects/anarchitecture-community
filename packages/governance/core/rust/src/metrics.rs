//! Workspace measurements, recommendations and explainable health scores.

use crate::{policy::documented, wire::*};
use indexmap::IndexMap;
use std::collections::HashMap;

// Number(toFixed(4)) rounds the original binary64 value. Multiplication can
// round a value just below a decimal tie onto the tie itself.
fn four_decimals(value: f64) -> f64 {
    let scaled = value * 10_000.0;
    let rounded = if scaled.fract() == 0.5 && value.mul_add(10_000.0, -scaled) < 0.0 {
        scaled.floor()
    } else {
        scaled.round()
    };
    rounded / 10_000.0
}

fn measurement(
    id: &str,
    name: &str,
    family: &str,
    ratio: f64,
    positive: bool,
    metadata: Value,
) -> Value {
    let value = four_decimals(ratio.clamp(0.0, 1.0));
    let score = (if positive { value } else { 1.0 - value } * 100.0).round();
    json!({
        "id": id,
        "name": name,
        "family": family,
        "value": num(value),
        "score": num(score),
        "maxScore": 100,
        "unit": "ratio",
        "metadata": metadata
    })
}
/// Compute the six built-in ratio measurements from normalized nodes and emitted signals.
pub fn calculate_metrics(workspace: &Value, signals: &[Value], profile: &Value) -> Vec<Value> {
    let nodes = list(&workspace["nodes"]);
    let count = nodes.len().max(1);
    let rel = list(&workspace["relations"])
        .iter()
        .filter(|r| r["kind"] == "dependency")
        .count();
    let mut weights = HashMap::new();
    for s in signals {
        *weights.entry(field(s, "type")).or_insert(0.0) += match field(s, "severity") {
            "error" => 1.0,
            "warning" => 0.6,
            _ => 0.25,
        }
    }
    let weight = |k: &str| *weights.get(k).unwrap_or(&0.0);
    let entropy = weight("cross-domain-dependency")
        + weight("missing-domain-context")
        + weight("circular-dependency");
    let owned = nodes
        .iter()
        .filter(|n| {
            let o = &n["ownership"];
            ["team", "productOwner", "technicalOwner", "businessOwner"]
                .iter()
                .any(|k| !field(o, k).is_empty())
                || ["contacts", "stewards"]
                    .iter()
                    .any(|k| !list(&o[*k]).is_empty())
        })
        .count();
    let docs = nodes
        .iter()
        .filter(|n| documented(n, &profile["rules"]["documentation-gap"]["options"]).0)
        .count();
    let per_relation = |w: f64| w / rel.max(1) as f64;
    let rounded = |w: f64| num(four_decimals(w));
    let integrity = |id, name, kind| {
        measurement(
            id,
            name,
            "boundaries",
            per_relation(weight(kind)),
            false,
            json!({
                "dependencyRelationCount": rel,
                "violatingRelationWeight": rounded(weight(kind))
            }),
        )
    };
    vec![
        measurement(
            "architectural-entropy",
            "Architectural Entropy",
            "architecture",
            per_relation(entropy),
            false,
            json!({
                "nodeCount": count,
                "dependencyRelationCount": rel,
                "crossDomainPenaltyWeight": rounded(entropy)
            }),
        ),
        measurement(
            "dependency-complexity",
            "Dependency Complexity",
            "architecture",
            rel as f64 / count as f64 / 4.0,
            false,
            json!({"nodeCount": count, "dependencyRelationCount": rel}),
        ),
        integrity(
            "domain-integrity",
            "Domain Integrity",
            "domain-boundary-violation",
        ),
        measurement(
            "ownership-coverage",
            "Ownership Coverage",
            "ownership",
            owned as f64 / count as f64,
            true,
            json!({"nodeCount": count, "ownedNodeCount": owned}),
        ),
        measurement(
            "documentation-completeness",
            "Documentation Completeness",
            "documentation",
            docs as f64 / count as f64,
            true,
            json!({"nodeCount": count, "documentedNodeCount": docs}),
        ),
        integrity(
            "layer-integrity",
            "Layer Integrity",
            "layer-boundary-violation",
        ),
    ]
}
/// Derive recommendations from active violations and measured complexity.
pub fn recommendations(findings: &[Value], metrics: &[Value]) -> Vec<Value> {
    let mut items = vec![];
    if findings.iter().any(|f| f["ruleId"] == "domain-boundary") {
        items.push(json!({
            "id": "reduce-cross-domain-dependencies",
            "title": "Reduce cross-domain dependencies",
            "priority": "high",
            "reason": "Domain boundary violations indicate tight coupling across business domains."
        }))
    }
    if findings.iter().any(|f| f["ruleId"] == "ownership-presence") {
        items.push(json!({
            "id": "improve-ownership-coverage",
            "title": "Improve ownership coverage",
            "priority": "medium",
            "reason": "Unowned nodes slow down incident response and architectural decision making."
        }))
    }
    if metrics
        .iter()
        .find(|m| m["id"] == "dependency-complexity")
        .and_then(|m| m["score"].as_f64())
        .is_some_and(|score| score < 60.0)
    {
        items.push(json!({
            "id": "reduce-dependency-complexity",
            "title": "Reduce dependency complexity",
            "priority": "medium",
            "reason": "High dependency complexity increases blast radius and maintenance cost."
        }))
    }
    items
}
fn subject_hotspots(issues: &[Value], limit: usize) -> Vec<Value> {
    let mut counts: IndexMap<&str, (u64, IndexMap<&str, u64>)> = IndexMap::new();
    for issue in issues {
        let kind = field(issue, "type");
        if kind == "structural-dependency" {
            continue;
        }
        let has_relation = strings(&issue["subjects"]).any(|s| s.contains("->"));
        for subject in strings(&issue["subjects"]).filter(|s| {
            !s.is_empty() && (!has_relation || s.contains("->") || kind == "missing-domain-context")
        }) {
            let (total, types) = counts.entry(subject).or_default();
            let count = issue["count"].as_u64().unwrap_or(0);
            *total += count;
            *types.entry(kind).or_default() += count;
        }
    }
    let mut entries: Vec<_> = counts.into_iter().collect();
    entries.sort_by(|(a, (n, _)), (b, (m, _))| m.cmp(n).then_with(|| cmp(a, b)));
    entries
        .into_iter()
        .take(limit.max(1))
        .map(|(id, (count, types))| {
            let mut types: Vec<_> = types.into_iter().collect();
            types.sort_by(|(a, n), (b, m)| m.cmp(n).then_with(|| cmp(a, b)));
            json!({
                "subjectId": id,
                "subjectType": if id.contains("->"){"relation"}else{"node"},
                "count": count,
                "dominantIssueTypes": types.into_iter().take(3).map(|t|t.0).collect::<Vec<_>>()
            })
        })
        .collect()
}
/// Combine measurements using profile weights, thresholds and ranked issues.
pub fn calculate_health(
    metrics: &[Value],
    weights: &Value,
    thresholds: &Value,
    explain: &Value,
) -> Value {
    let (mut weighted, mut total, mut sum) = (0.0, 0.0, 0.0);
    let mut ranked = vec![];
    for m in metrics {
        let score = m["score"].as_f64().unwrap_or(0.0).clamp(0.0, 100.0);
        let weight = weights[field(m, "id")].as_f64().unwrap_or(1.0).max(0.0);
        weighted += score * weight;
        total += weight;
        sum += score;
        let mut entry = pick(m, &["id", "name"]);
        entry["score"] = num(score);
        ranked.push(entry);
    }
    ranked.sort_by(|a, b| {
        a["score"]
            .as_f64()
            .partial_cmp(&b["score"].as_f64())
            .unwrap()
            .then_with(|| cmp(field(a, "id"), field(b, "id")))
    });
    let score = if total > 0.0 {
        weighted / total
    } else {
        sum / metrics.len().max(1) as f64
    }
    .round() as i64;
    let (mut good, mut warn) = (
        thresholds["goodMinScore"].as_f64().unwrap_or(85.0),
        thresholds["warningMinScore"].as_f64().unwrap_or(70.0),
    );
    if good <= warn {
        (good, warn) = (85.0, 70.0)
    }
    let (status, label, reason) = if score as f64 >= good {
        (
            "good",
            "Good",
            format!("Score {score} is at or above the good threshold ({good})."),
        )
    } else if score as f64 >= warn {
        (
            "warning",
            "Warning",
            format!(
                "Score {score} is below the good threshold ({good}) but at or above the warning threshold ({warn})."
            ),
        )
    } else {
        (
            "critical",
            "Critical",
            format!("Score {score} is below the warning threshold ({warn})."),
        )
    };
    let grade = match score {
        90.. => "A",
        80.. => "B",
        70.. => "C",
        60.. => "D",
        _ => "F",
    };
    let weakest: Vec<_> = ranked
        .iter()
        .filter(|m| m["score"].as_f64().unwrap() < 100.0)
        .take(3)
        .collect();
    let hot: Vec<_> = ranked
        .iter()
        .filter(|m| m["score"].as_f64().unwrap() < 60.0)
        .collect();
    let issues = list(&explain["topIssues"]);
    let dominant = &issues[..issues.len().min(3)];
    let weak_summary = if weakest.is_empty() {
        "No weak metrics were detected.".to_owned()
    } else {
        format!(
            "Weakest metrics are {}.",
            weakest
                .iter()
                .map(|m| field(m, "name"))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    let issue_summary = if dominant.is_empty() {
        "No dominant issue types were detected.".to_owned()
    } else {
        format!(
            "Dominant issue types are {}.",
            dominant
                .iter()
                .map(|m| field(m, "type"))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    json!({
        "score": score,
        "status": status,
        "grade": grade,
        "metricHotspots": hot,
        "hotspots": hot.iter().map(|m|field(m,"name")).collect::<Vec<_>>(),
        "subjectHotspots": subject_hotspots(issues,explain["subjectHotspotLimit"].as_i64().unwrap_or(5).max(1) as usize),
        "explainability": {
            "summary": format!("{label} health at {score}. {weak_summary} {issue_summary}"),
            "statusReason": reason,
            "weakestMetrics": weakest,
            "dominantIssues": dominant
        }
    })
}
