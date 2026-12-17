//! Metric snapshots, deltas and drift summaries.

use crate::{
    assessment::FAMILIES,
    signals::{SEVERITIES, SOURCES, TYPES},
    wire::*,
};
use indexmap::IndexMap;

/// Project an assessment into a snapshot with caller-supplied repository and revision metadata.
pub fn metric_snapshot(assessment: &Value, metadata: &Value) -> Value {
    let mut snapshot = metadata.clone();
    let mut metrics = json!({});
    let mut scores = json!({"workspaceHealth": assessment["health"]["score"]});
    for m in list(&assessment["measurements"]) {
        metrics[field(m, "id")] = m["value"].clone();
        scores[field(m, "id")] = m["score"].clone()
    }
    let violations = list(&assessment["violations"])
        .iter()
        .map(|v| {
            let r = &v["reference"];
            let mut result = pick(v, &["ruleId", "severity", "message"]);
            result["type"] = v["ruleId"].clone();
            result["source"] = json!(
                v["subjectId"]
                    .as_str()
                    .or(r["nodeId"].as_str())
                    .unwrap_or("unknown")
            );
            if let Some(target) = strings(&r["relatedNodeIds"])
                .find(|id| Some(*id) != r["nodeId"].as_str())
                .or(r["relationId"].as_str())
            {
                result["target"] = json!(target)
            }
            result
        })
        .collect();
    snapshot["metrics"] = metrics;
    snapshot["scores"] = scores;
    snapshot["violations"] = Value::Array(violations);
    snapshot["health"] = pick(&assessment["health"], &["score", "status", "grade"]);
    merge(
        &mut snapshot,
        &pick(
            assessment,
            &["signalBreakdown", "metricBreakdown", "topIssues"],
        ),
    );
    snapshot
}
fn round(n: f64) -> Value {
    num((n * 1000.0 + 0.5).floor() / 1000.0)
}
fn delta(key: &str, id: &str, b: f64, c: f64) -> Value {
    json!({(key): id, "baseline": num(b), "current": num(c), "delta": round(c-b)})
}
fn number(v: &Value) -> f64 {
    v.as_f64().unwrap_or_default()
}
fn number_deltas(b: &Value, c: &Value) -> Vec<Value> {
    let keys = unique(
        [b, c]
            .into_iter()
            .filter_map(Value::as_object)
            .flat_map(|m| m.keys().map(String::as_str)),
    );
    keys.iter()
        .map(|k| delta("id", k, number(&b[*k]), number(&c[*k])))
        .collect()
}
fn new_violations(from: &Value, to: &Value) -> Vec<Value> {
    list(&to["violations"])
        .iter()
        .filter(|v| {
            !list(&from["violations"]).iter().any(|old| {
                ["type", "source", "target"]
                    .iter()
                    .all(|k| old.get(k) == v.get(k))
            })
        })
        .cloned()
        .collect()
}
fn issue_key(i: &Value) -> String {
    ["type", "source", "severity", "ruleId", "message"]
        .map(|k| field(i, k))
        .join("|")
}
/// Compare two snapshots, preserving missing optional analysis sections.
pub fn compare_snapshots(b: &Value, c: &Value) -> Value {
    let mut output = json!({
        "baseline": b,
        "current": c,
        "metricDeltas": number_deltas(&b["metrics"],&c["metrics"]),
        "scoreDeltas": number_deltas(&b["scores"],&c["scores"]),
        "newViolations": new_violations(b,c),
        "resolvedViolations": new_violations(c,b)
    });
    if b["health"].is_object() && c["health"].is_object() {
        let (before, after) = (&b["health"], &c["health"]);
        output["healthDelta"] = json!({
            "baselineScore": before["score"],
            "currentScore": after["score"],
            "scoreDelta": round(number(&after["score"])-number(&before["score"])),
            "baselineStatus": before["status"],
            "currentStatus": after["status"],
            "baselineGrade": before["grade"],
            "currentGrade": after["grade"]
        })
    }
    if b["signalBreakdown"].is_object() && c["signalBreakdown"].is_object() {
        for (group, key, order) in [
            ("bySeverity", "severity", SEVERITIES.as_slice()),
            ("bySource", "source", &SOURCES[..3]),
            ("byType", "type", TYPES.as_slice()),
        ] {
            let mut deltas = vec![];
            for k in order {
                if *k == "documentation-gap" {
                    continue;
                } // The released drift type enumeration predates documentation-gap.
                let count = |s: &Value| {
                    list(&s["signalBreakdown"][group])
                        .iter()
                        .find(|i| i[key] == *k)
                        .map(|i| number(&i["count"]))
                        .unwrap_or_default()
                };
                let (before, after) = (count(b), count(c));
                if key != "type" || before != 0.0 || after != 0.0 {
                    deltas.push(delta(key, k, before, after))
                }
            }
            output["signalDeltas"][group] = json!(deltas)
        }
    }
    if b["metricBreakdown"].is_object() && c["metricBreakdown"].is_object() {
        let mut deltas = vec![];
        for f in FAMILIES {
            let score = |s: &Value| {
                list(&s["metricBreakdown"]["families"])
                    .iter()
                    .rfind(|i| i["family"] == f)
                    .and_then(|i| i["score"].as_f64())
            };
            if let (Some(before), Some(after)) = (score(b), score(c)) {
                deltas.push(delta("family", f, before, after))
            }
        }
        output["metricFamilyDeltas"] = json!(deltas)
    }
    if b["topIssues"].is_array() && c["topIssues"].is_array() {
        let index = |v: &Value| {
            list(&v["topIssues"])
                .iter()
                .map(|i| (issue_key(i), i.clone()))
                .collect::<IndexMap<_, _>>()
        };
        let (before, after) = (index(b), index(c));
        let keys = unique(before.keys().chain(after.keys()).map(String::as_str));
        let mut deltas = vec![];
        for k in keys {
            let old = before.get(k).unwrap_or(&Value::Null);
            let new = after.get(k).unwrap_or(&Value::Null);
            let mut d = pick(
                after.get(k).unwrap_or(old),
                &["type", "source", "severity", "ruleId", "message"],
            );
            let (b, c) = (number(&old["count"]), number(&new["count"]));
            d["baselineCount"] = num(b);
            d["currentCount"] = num(c);
            d["delta"] = round(c - b);
            d["subjects"] = json!(unique(
                strings(&old["subjects"]).chain(strings(&new["subjects"]))
            ));
            deltas.push(d)
        }
        output["topIssueDeltas"] = json!(deltas)
    }
    let indices = |v: &Value| {
        list(&v["deliveryImpact"]["indices"])
            .iter()
            .map(|i| (field(i, "id").to_owned(), i.clone()))
            .collect::<IndexMap<_, _>>()
    };
    let (bi, ci) = (indices(b), indices(c));
    let shared = unique(
        bi.keys()
            .filter(|k| ci.contains_key(*k))
            .map(String::as_str),
    );
    if !shared.is_empty() {
        output["deliveryImpactIndexDeltas"] = json!(
            shared
                .iter()
                .map(|k| {
                    let (before, after) = (&bi[*k], &ci[*k]);
                    json!({
                        "id": k,
                        "baselineScore": before["score"],
                        "currentScore": after["score"],
                        "scoreDelta": round(number(&after["score"])-number(&before["score"])),
                        "baselineRisk": before["risk"],
                        "currentRisk": after["risk"]
                    })
                })
                .collect::<Vec<_>>()
        )
    }
    output
}

fn label(id: &str) -> String {
    id.split('-')
        .map(|word| {
            let mut chars = word.chars();
            chars
                .next()
                .map(|c| format!("{}{}", c.to_uppercase(), chars.as_str()))
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Turn snapshot deltas into sorted score and count signals.
pub fn drift_signals(comparison: &Value, threshold: f64) -> Vec<Value> {
    let mut signals = vec![];
    let mut add = |id: String,
                   kind: &str,
                   label: String,
                   delta: &Value,
                   score: bool,
                   details: Option<Value>| {
        let change = number(&delta["delta"]);
        let status = if score {
            if change.abs() < threshold {
                "stable"
            } else if change > 0.0 {
                "improving"
            } else {
                "worsening"
            }
        } else if change < 0.0 {
            "improving"
        } else if change > 0.0 {
            "worsening"
        } else {
            "stable"
        };
        let mut item = pick(delta, &["baseline", "current", "delta"]);
        merge(
            &mut item,
            &json!({
                "id": id, "kind": kind, "label": label,
                "status": status, "magnitude": num(change.abs())
            }),
        );
        if let Some(value) = details {
            item["details"] = value;
        }
        signals.push(item);
    };
    for delta in list(&comparison["scoreDeltas"]) {
        let id = field(delta, "id");
        if id == "workspaceHealth" {
            let details = comparison
                .get("healthDelta")
                .filter(|h| h.is_object())
                .map(|h| {
                    pick(
                        h,
                        &[
                            "baselineStatus",
                            "currentStatus",
                            "baselineGrade",
                            "currentGrade",
                        ],
                    )
                });
            add(
                id.into(),
                "workspace-health",
                "Workspace Health".into(),
                delta,
                true,
                details,
            );
        } else {
            add(id.into(), "metric-score", label(id), delta, true, None);
        }
    }
    for delta in list(&comparison["metricFamilyDeltas"]) {
        let family = field(delta, "family");
        add(
            format!("metric-family:{family}"),
            "metric-family",
            format!("Metric Family: {}", label(family)),
            delta,
            true,
            None,
        );
    }
    for (group, key, title) in [
        ("bySource", "source", "Signal Source"),
        ("byType", "type", "Signal Type"),
        ("bySeverity", "severity", "Signal Severity"),
    ] {
        for delta in list(&comparison["signalDeltas"][group]) {
            let id = field(delta, key);
            let name = if key == "type" { label(id) } else { id.into() };
            let kind = format!("signal-{key}");
            add(
                format!("{kind}:{id}"),
                &kind,
                format!("{title}: {name}"),
                delta,
                false,
                None,
            );
        }
    }
    for issue in list(&comparison["topIssueDeltas"]) {
        let values = json!({"baseline":issue["baselineCount"],"current":issue["currentCount"],"delta":issue["delta"]});
        add(
            format!("top-issue:{}", issue_key(issue)),
            "top-issue",
            format!("Top Issue: {}", field(issue, "message")),
            &values,
            false,
            Some(pick(
                issue,
                &["type", "source", "severity", "ruleId", "subjects"],
            )),
        );
    }
    let before = list(&comparison["baseline"]["violations"]).len();
    let after = list(&comparison["current"]["violations"]).len();
    let new = list(&comparison["newViolations"]).len();
    let resolved = list(&comparison["resolvedViolations"]).len();
    add(
        "violation-footprint".into(),
        "violation-footprint",
        "Violation Footprint".into(),
        &json!({"baseline":before,"current":after,"delta":new as i64-resolved as i64}),
        false,
        Some(json!({"newViolations":new,"resolvedViolations":resolved})),
    );
    if let Some(footprint) = signals.last_mut() {
        footprint["delta"] = json!(after as i64 - before as i64);
    }
    signals.sort_by(|a, b| cmp(field(a, "id"), field(b, "id")));
    signals
}

/// Rank the strongest improving and worsening signals and report the overall trend.
pub fn drift_summary(signals: &[Value]) -> Value {
    let ranked = |status: &str| {
        let mut matching: Vec<_> = signals.iter().filter(|s| s["status"] == status).collect();
        matching.sort_by(|a, b| {
            number(&b["magnitude"])
                .total_cmp(&number(&a["magnitude"]))
                .then_with(|| cmp(field(a, "id"), field(b, "id")))
        });
        let count = matching.len();
        matching.truncate(5);
        (count, matching)
    };
    let (worsening, top_worsening) = ranked("worsening");
    let (improving, top_improving) = ranked("improving");
    json!({
        "overallTrend":match worsening.cmp(&improving){std::cmp::Ordering::Greater=>"worsening",std::cmp::Ordering::Less=>"improving",_=>"stable"},
        "worseningCount":worsening,"improvingCount":improving,
        "stableCount":signals.iter().filter(|s|s["status"]=="stable").count(),
        "topWorsening":top_worsening,"topImproving":top_improving
    })
}
