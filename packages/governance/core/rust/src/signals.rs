//! Deterministic graph, conformance and policy signals.

use crate::{policy::allowed, wire::*};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

pub(crate) const SOURCES: [&str; 4] = ["graph", "conformance", "policy", "extension"];
pub(crate) const SEVERITIES: [&str; 3] = ["info", "warning", "error"];
pub(crate) const TYPES: [&str; 13] = [
    "structural-dependency",
    "cross-domain-dependency",
    "missing-domain-context",
    "circular-dependency",
    "conformance-violation",
    "domain-boundary-violation",
    "layer-boundary-violation",
    "ownership-gap",
    "documentation-gap",
    "node-name-convention-violation",
    "tag-convention-violation",
    "missing-domain-violation",
    "missing-layer-violation",
];
pub(crate) fn rank(order: &[&str], key: &str) -> usize {
    order.iter().position(|v| *v == key).unwrap_or(usize::MAX)
}
fn clean(s: &Value) -> Option<&str> {
    s.as_str().map(str::trim).filter(|s| !s.is_empty())
}
pub(crate) fn scope(s: &Value) -> String {
    [
        field(s, "nodeId"),
        field(s, "relationId"),
        &strings(&s["relatedNodeIds"]).collect::<Vec<_>>().join(","),
        &strings(&s["relatedRelationIds"])
            .collect::<Vec<_>>()
            .join(","),
    ]
    .join("|")
}
fn compare(a: &Value, b: &Value) -> Ordering {
    rank(&SOURCES, field(a, "source"))
        .cmp(&rank(&SOURCES, field(b, "source")))
        .then_with(|| {
            rank(&SEVERITIES, field(a, "severity")).cmp(&rank(&SEVERITIES, field(b, "severity")))
        })
        .then_with(|| cmp(field(a, "type"), field(b, "type")))
        .then_with(|| cmp(&scope(a), &scope(b)))
        .then_with(|| cmp(field(a, "id"), field(b, "id")))
}
fn related<'a>(ids: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    unique(ids.map(str::trim).filter(|s| !s.is_empty()))
}

// JSON.stringify uses ECMAScript number spelling and enumerates array-index properties first.
fn identity_json(v: &Value) -> String {
    match v {
        Value::Number(n) => ryu_js::Buffer::new()
            .format(n.as_f64().unwrap_or(0.0))
            .to_owned(),
        Value::Array(a) => format!(
            "[{}]",
            a.iter().map(identity_json).collect::<Vec<_>>().join(",")
        ),
        Value::Object(o) => {
            let mut keys: Vec<_> = o.keys().collect();
            keys.sort_by_key(|k| {
                k.parse::<u32>()
                    .ok()
                    .filter(|n| *n < u32::MAX && n.to_string() == k.as_str())
                    .unwrap_or(u32::MAX)
            });
            format!(
                "{{{}}}",
                keys.iter()
                    .map(|k| format!("{}:{}", json!(k), identity_json(&o[*k])))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        }
        _ => v.to_string(),
    }
}
fn finalize(d: &Value, identity: Option<String>) -> Value {
    let mut p = pick(d, &["type"]);
    for key in ["nodeId", "relationId"] {
        if let Some(v) = clean(&d[key]) {
            p[key] = json!(v)
        }
    }
    for key in ["relatedNodeIds", "relatedRelationIds"] {
        p[key] = json!(related(strings(&d[key])))
    }
    merge(&mut p, &pick(d, &["severity", "category", "message"]));
    if let Some(obj) = d["metadata"].as_object().filter(|o| !o.is_empty()) {
        let mut keys: Vec<_> = obj.keys().collect();
        keys.sort_by(|a, b| cmp(a, b));
        let mut m = json!({});
        for k in keys {
            m[k] = obj[k].clone()
        }
        p["metadata"] = m;
    }
    p["source"] = d["source"].clone();
    if let Some(id) = clean(&d["sourcePluginId"]) {
        p["sourcePluginId"] = json!(id)
    }
    p["createdAt"] = json!(iso(millis(field(d, "createdAt")).unwrap_or(0)));
    let bytes = identity
        .map(|s| json!(s).to_string())
        .unwrap_or_else(|| identity_json(&p));
    let id = format!(
        "signal-{}",
        &format!("{:x}", Sha256::digest(bytes.as_bytes()))[..12]
    );
    let mut result = json!({"id": id});
    merge(&mut result, &p);
    for key in ["relatedNodeIds", "relatedRelationIds"] {
        if list(&result[key]).is_empty() {
            result.as_object_mut().unwrap().shift_remove(key);
        }
    }
    result
}
/// Build structural dependency signals and domain-context findings from a graph snapshot.
pub fn graph_signals(snapshot: &Value, allowed_domains: &Value) -> Vec<Value> {
    let nodes: HashMap<_, _> = list(&snapshot["nodes"])
        .iter()
        .map(|n| (field(n, "id"), n))
        .collect();
    let mut out = vec![];
    for r in list(&snapshot["relations"]) {
        let s = field(r, "sourceNodeId");
        let t = field(r, "targetNodeId");
        let domain = |id: &str| {
            nodes.get(id).and_then(|n| {
                clean(&n["domain"])
                    .or_else(|| clean(&n["classification"]["domain"]))
                    .or_else(|| clean(&n["classification"]["scope"]))
            })
        };
        let (sd, td) = (domain(s), domain(t));
        let mut add =
            |kind: &str, severity: &str, category: &str, message: String, metadata: Value| {
                let mut d = json!({
                    "type": kind,
                    "nodeId": s,
                    "relatedNodeIds": [s,t],
                    "source": "graph",
                    "createdAt": snapshot["extractedAt"],
                    "category": category,
                    "severity": severity,
                    "message": message,
                    "metadata": metadata
                });
                if let Some(id) = clean(&r["id"]) {
                    d["relationId"] = json!(id);
                    d["relatedRelationIds"] = json!([id]);
                }
                out.push(finalize(&d, None));
            };
        let mut metadata = json!({});
        if let Some(dep) = r["metadata"]["dependencyType"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            metadata["dependencyType"] = json!(dep)
        }
        add(
            "structural-dependency",
            "info",
            "dependency",
            format!("Dependency: {s} -> {t}."),
            metadata,
        );
        if clean(&r["kind"]).is_some_and(|k| k != "dependency") {
            continue;
        }
        match (sd, td) {
            (Some(a), Some(b)) if a != b && !allowed(allowed_domains, a, b) => add(
                "cross-domain-dependency",
                "warning",
                "boundary",
                format!("Cross-domain dependency: {s} ({a}) -> {t} ({b})."),
                json!({"sourceDomain": a, "targetDomain": b}),
            ),
            (None, _) | (_, None) => {
                let mut m = json!({
                    "missingSourceDomain": sd.is_none(),
                    "missingTargetDomain": td.is_none()
                });
                if let Some(v) = sd {
                    m["sourceDomain"] = json!(v)
                }
                if let Some(v) = td {
                    m["targetDomain"] = json!(v)
                }
                add(
                    "missing-domain-context",
                    "warning",
                    "boundary",
                    format!("Missing domain context for dependency: {s} -> {t}."),
                    m,
                )
            }
            _ => {}
        }
    }
    out.sort_by(compare);
    out
}
/// Normalize conformance findings and derive IDs from their exact wire identities.
pub fn conformance_signals(snapshot: &Value) -> Vec<Value> {
    let mut out = vec![];
    for f in list(&snapshot["findings"]) {
        let mut d = pick(
            f,
            &[
                "nodeId",
                "relationId",
                "relatedNodeIds",
                "relatedRelationIds",
                "severity",
                "category",
                "message",
            ],
        );
        d["type"] = json!("conformance-violation");
        d["source"] = json!("conformance");
        d["createdAt"] = snapshot["extractedAt"].clone();
        let mut m = json!({});
        if !field(f, "ruleId").is_empty() {
            m["ruleId"] = f["ruleId"].clone()
        }
        merge(&mut m, &f["metadata"]);
        d["metadata"] = m;
        out.push(finalize(&d, None));
    }
    out.sort_by(compare);
    out
}
/// Convert known policy violations into stable signals at the supplied timestamp.
pub fn policy_signals(violations: &[Value], created_at: &str) -> Vec<Value> {
    let mut out = vec![];
    for v in violations {
        let rule = field(v, "ruleId");
        let (kind, category) = match rule {
            "domain-boundary" => ("domain-boundary-violation", "boundary"),
            "layer-boundary" => ("layer-boundary-violation", "boundary"),
            "ownership-presence" => ("ownership-gap", "ownership"),
            "documentation-gap" => ("documentation-gap", "documentation"),
            "project-name-convention" => ("node-name-convention-violation", "convention"),
            "tag-convention" => ("tag-convention-violation", "metadata"),
            "missing-domain" => ("missing-domain-violation", "metadata"),
            "missing-layer" => ("missing-layer-violation", "metadata"),
            _ => continue,
        };
        let r = &v["reference"];
        let mut d = pick(v, &["message", "severity", "sourcePluginId"]);
        d["type"] = json!(kind);
        d["category"] = json!(category);
        d["source"] = json!("policy");
        d["createdAt"] = json!(created_at);
        for (one, many) in [
            ("nodeId", "relatedNodeIds"),
            ("relationId", "relatedRelationIds"),
        ] {
            if let Some(id) = clean(&r[one]) {
                d[one] = json!(id)
            }
            d[many] = json!(related(clean(&r[one]).into_iter().chain(strings(&r[many]))));
        }
        let mut m = json!({"ruleId": rule});
        merge(&mut m, &v["details"]);
        if !field(v, "recommendation").is_empty() {
            m["recommendation"] = v["recommendation"].clone()
        }
        d["metadata"] = m;
        let key = format!("{rule}|{}|{}", scope(&d), field(v, "message"));
        out.push(finalize(&d, Some(key)));
    }
    out.sort_by(compare);
    out
}
/// Select the first occurrence per ID in report order. A host can use the
/// indices to keep the original signal objects returned by callbacks.
pub fn merged_signal_indices(signals: &[Value]) -> Vec<usize> {
    let mut seen = HashSet::new();
    let mut indices: Vec<_> = (0..signals.len())
        .filter(|&i| seen.insert(&signals[i]["id"]))
        .collect();
    indices.sort_by(|&a, &b| compare(&signals[a], &signals[b]));
    indices
}

pub fn merge_signals(groups: impl IntoIterator<Item = Value>) -> Vec<Value> {
    let mut signals: Vec<_> = groups.into_iter().collect();
    merged_signal_indices(&signals)
        .into_iter()
        .map(|i| signals[i].take())
        .collect()
}
