//! Portable AI handoff payloads and request scoping.

use crate::wire::*;
use std::cmp::Ordering;
use std::collections::HashSet;

/// Package caller-supplied analysis with the request, use case, scope and metadata.
pub fn ai_handoff(use_case: &str, input: &Value) -> Value {
    let mut payload = json!({"useCase": use_case});
    merge(&mut payload, &pick(input, &["request", "analysis"]));
    for k in ["metadata", "payloadScope"] {
        if let Some(v) = input.get(k).filter(|v| !v.is_null()) {
            payload[k] = v.clone()
        }
    }
    payload
}
fn limit(value: &Value, total: usize) -> usize {
    value.as_f64().map(|n| n.max(0.0) as usize).unwrap_or(total)
}
fn truncation(total: usize, selected: usize, limit: usize) -> Value {
    json!({
        "totalCount": total,
        "selectedCount": selected,
        "limit": limit,
        "truncated": selected<total
    })
}
fn slice(
    items: &[Value],
    max: &Value,
    compare: impl Fn(&Value, &Value) -> Ordering,
) -> (Value, Value) {
    let limit = limit(max, items.len());
    let mut result = items.to_vec();
    result.sort_by(compare);
    result.truncate(limit);
    let meta = truncation(items.len(), result.len(), limit);
    (Value::Array(result), meta)
}
fn compare_fields(a: &Value, b: &Value, keys: &[&str]) -> Ordering {
    keys.iter()
        .map(|k| cmp(field(a, k), field(b, k)))
        .find(|v| !v.is_eq())
        .unwrap_or(Ordering::Equal)
}
fn priority(a: &Value, b: &Value) -> Ordering {
    let rank = |v: &Value| match field(v, "severity") {
        "error" => 3,
        "warning" => 2,
        "info" => 1,
        _ => 0,
    };
    rank(b)
        .cmp(&rank(a))
        .then_with(|| compare_fields(a, b, &["source", "type", "target"]))
}
fn magnitude(a: &Value, b: &Value, key: &str) -> Ordering {
    let n = |v: &Value| v[key].as_f64().unwrap_or_default().abs();
    n(b).total_cmp(&n(a))
        .then_with(|| cmp(field(a, "id"), field(b, "id")))
}
fn select<'a>(input: &'a Value, key: &str) -> &'a Value {
    input
        .get(key)
        .filter(|v| !v.is_null())
        .unwrap_or(&input["request"]["inputs"][key])
}
fn redact(snapshot: &Value) -> Value {
    let mut s = pick(
        snapshot,
        &[
            "timestamp",
            "repo",
            "branch",
            "commitSha",
            "pluginVersion",
            "metricSchemaVersion",
        ],
    );
    merge(
        &mut s,
        &json!({"metrics": {}, "scores": {}, "violations": []}),
    );
    s
}
/// Build the scoped root-cause, drift or scorecard request from its released wire contract.
pub fn scoped_request(kind: &str, input: &Value) -> Result<Value, EvaluationError> {
    let mut request = input["request"].clone();
    if request["kind"] != kind {
        let actual = request["kind"].as_str().unwrap_or("undefined");
        return Err(EvaluationError::new(format!(
            "Expected an AI analysis request of kind \"{kind}\", received \"{actual}\"."
        )));
    }
    let dest = &mut request["inputs"];
    let mut scope = json!({});
    match kind {
        "root-cause" => {
            let violations = list(select(input, "topViolations"));
            let nodes: HashSet<_> = if input["nodeScope"].is_array() {
                strings(&input["nodeScope"]).collect()
            } else {
                violations
                    .iter()
                    .flat_map(|v| [field(v, "source"), field(v, "target")])
                    .filter(|s| !s.is_empty())
                    .collect()
            };
            let filtered: Vec<_> = list(select(input, "relations"))
                .iter()
                .filter(|r| {
                    ["sourceNodeId", "targetNodeId"]
                        .iter()
                        .any(|k| nodes.contains(field(r, k)))
                })
                .cloned()
                .collect();
            let (items, metadata) = slice(&filtered, &input["relationLimit"], |a, b| {
                compare_fields(a, b, &["sourceNodeId", "targetNodeId", "kind", "id"])
            });
            dest["relations"] = items;
            dest["topViolations"] = json!(violations);
            scope["relations"] = metadata;
            scope["nodeScopeCount"] = json!(nodes.len());
            scope["violations"] = truncation(
                dest["snapshot"]["violations"]
                    .as_array()
                    .map(Vec::len)
                    .unwrap_or(violations.len()),
                violations.len(),
                limit(&input["topViolationsLimit"], violations.len()),
            );
        }
        "drift" | "scorecard" => {
            let mut comparison = select(input, "comparison").clone();
            let drift = kind == "drift";
            if drift {
                let (items, metadata) =
                    slice(list(&input["signals"]), &input["signalLimit"], |a, b| {
                        magnitude(a, b, "magnitude")
                    });
                dest["metadata"]["signals"] = items;
                scope["signals"] = metadata;
                if !input["summary"].is_null() {
                    dest["metadata"]["driftSummary"] = input["summary"].clone()
                }
            } else {
                let mut snapshot = select(input, "snapshot").clone();
                let (items, metadata) = slice(
                    list(&snapshot["violations"]),
                    &input["violationLimit"],
                    priority,
                );
                if snapshot.is_object() {
                    snapshot["violations"] = items;
                    dest["snapshot"] = snapshot
                }
                scope["snapshotViolations"] = metadata;
            }
            for k in [
                "metricDeltas",
                "scoreDeltas",
                "newViolations",
                "resolvedViolations",
            ] {
                let is_delta = k.ends_with("Deltas");
                let (items, metadata) = if is_delta {
                    slice(list(&comparison[k]), &input["deltaLimit"], |a, b| {
                        magnitude(a, b, "delta")
                    })
                } else {
                    slice(list(&comparison[k]), &input["violationLimit"], priority)
                };
                if is_delta || drift {
                    scope[k] = metadata
                }
                if comparison.is_object() {
                    comparison[k] = if is_delta || drift { items } else { json!([]) }
                }
            }
            if comparison.is_object() {
                for k in ["baseline", "current"] {
                    comparison[k] = redact(&comparison[k])
                }
                dest["comparison"] = comparison
            }
        }
        _ => {
            return Err(EvaluationError::new(format!(
                "Unsupported scoped request kind \"{kind}\"."
            )));
        }
    }
    let mut combined = json!({});
    merge(&mut combined, &dest["metadata"]["payloadScope"]);
    merge(&mut combined, &scope);
    dest["metadata"]["payloadScope"] = combined;
    Ok(json!({"request": request, "payloadScope": scope}))
}
