//! Scoped policy and conformance exceptions and their review lifecycle.

use crate::{
    signals::{rank, scope as signal_scope},
    wire::*,
};
use std::collections::HashMap;

fn status(e: &Value, as_of: i64) -> Result<&'static str, EvaluationError> {
    for (field_name, status) in [("expiresAt", "expired"), ("reviewBy", "stale")] {
        let date = field(&e["review"], field_name);
        if date.is_empty() {
            continue;
        }
        let time = millis(date).ok_or_else(|| {
            EvaluationError::new(format!(
                "Invalid governance exception lifecycle date \"{date}\"."
            ))
        })?;
        if time < as_of {
            return Ok(status);
        }
    }
    Ok("active")
}
fn ids(v: &Value) -> Vec<&str> {
    unique(strings(v).map(str::trim).filter(|s| !s.is_empty()))
}
fn best_match<'a>(
    exceptions: &[&'a Value],
    f: &Value,
    source: &str,
) -> Result<Option<&'a Value>, EvaluationError> {
    let policy = source == "policy";
    let r = if policy { &f["reference"] } else { f };
    let mut matches = vec![];
    for e in exceptions {
        let s = &e["scope"];
        if e["source"] != source || s["source"] != source {
            continue;
        }
        if (policy || !field(s, "ruleId").is_empty()) && s["ruleId"] != f["ruleId"] {
            continue;
        }
        if !policy && !field(s, "category").is_empty() && s["category"] != f["category"] {
            continue;
        }
        if ["nodeId", "relationId"].iter().any(|k| {
            !field(s, k).is_empty()
                && field(s, k)
                    != if policy {
                        field(r, k).trim()
                    } else {
                        field(r, k)
                    }
        }) {
            continue;
        }
        if ["relatedNodeIds", "relatedRelationIds"]
            .iter()
            .any(|k| s[*k].is_array() && ids(&s[*k]) != ids(&r[*k]))
        {
            continue;
        }
        let mut fields = vec![source.to_owned(), field(s, "ruleId").trim().to_owned()];
        let mut specificity = 0;
        if !policy {
            fields.push(field(s, "category").trim().to_owned());
            specificity += usize::from(!field(s, "category").is_empty())
                + usize::from(!field(s, "ruleId").is_empty());
        }
        for key in ["nodeId", "relationId"] {
            let id = field(s, key).trim();
            fields.push(id.to_owned());
            specificity += usize::from(!id.is_empty());
        }
        for key in ["relatedNodeIds", "relatedRelationIds"] {
            let related = ids(&s[key]);
            specificity += usize::from(!related.is_empty());
            fields.push(related.join(","));
        }
        if specificity == 0 {
            return Err(EvaluationError::new(if policy {
                "Policy exception scope must define nodeId, relationId, relatedNodeIds, or relatedRelationIds."
            } else {
                "Conformance exception scope must define ruleId, category, nodeId, relationId, relatedNodeIds, or relatedRelationIds."
            }));
        }
        matches.push((specificity, fields.join("|"), *e));
    }
    matches.sort_by(|(a, k, e), (b, l, f)| {
        b.cmp(a)
            .then_with(|| cmp(k, l))
            .then_with(|| cmp(field(e, "id"), field(f, "id")))
    });
    Ok(matches.first().map(|m| m.2))
}

/// Match active, stale and expired exceptions at a supplied Unix timestamp in milliseconds.
pub fn apply_exceptions(
    exceptions: &[Value],
    violations: &[Value],
    conformance: &[Value],
    as_of: i64,
) -> Result<Value, EvaluationError> {
    let mut statuses = json!({});
    let (mut active, mut inactive) = (vec![], vec![]);
    for e in exceptions {
        let status = status(e, as_of)?;
        statuses[field(e, "id")] = json!(status);
        if status == "active" {
            active.push(e)
        } else {
            inactive.push(e)
        }
    }
    let mut result = json!({"declaredExceptions": exceptions, "exceptionStatuses": statuses});
    for (source, group, findings) in [
        ("policy", "PolicyViolations", violations),
        ("conformance", "ConformanceFindings", conformance),
    ] {
        let (mut entries, mut open, mut suppressed, mut reactivated) =
            (vec![], vec![], vec![], vec![]);
        for f in findings {
            let entry = if let Some(e) = best_match(&active, f, source)? {
                let item = json!({
                    "finding": f,
                    "outcome": "suppressed",
                    "matchedExceptionId": e["id"],
                    "matchedExceptionStatus": "active"
                });
                suppressed.push(item.clone());
                item
            } else {
                open.push(f);
                json!({"finding": f, "outcome": "active"})
            };
            entries.push(entry);
            if let Some(e) = best_match(&inactive, f, source)? {
                reactivated.push(json!({
                    "finding": f,
                    "outcome": "active",
                    "matchedExceptionId": e["id"],
                    "matchedExceptionStatus": statuses[field(e,"id")]
                }))
            }
        }
        let key = if source == "policy" {
            "policyViolations"
        } else {
            "conformanceFindings"
        };
        result[key] = json!(entries);
        result[format!("active{group}")] = json!(open);
        result[format!("suppressed{group}")] = json!(suppressed);
        result[format!("reactivated{group}")] = json!(reactivated);
    }
    Ok(result)
}
fn report_finding(entry: &Value, policy: bool) -> Value {
    let f = &entry["finding"];
    let r = if policy { &f["reference"] } else { f };
    let mut v = pick(f, &["ruleId", "category", "severity", "message"]);
    v["kind"] = json!(if policy {
        "policy-violation"
    } else {
        "conformance-finding"
    });
    v["source"] = json!(if policy { "policy" } else { "conformance" });
    v["exceptionId"] = entry["matchedExceptionId"].clone();
    v["status"] = entry["matchedExceptionStatus"].clone();
    for (key, many) in [
        ("nodeId", "relatedNodeIds"),
        ("relationId", "relatedRelationIds"),
    ] {
        let id = field(r, key);
        let id = if policy { id.trim() } else { id };
        if !id.is_empty() {
            v[key] = json!(id)
        }
        if policy {
            v[many] = json!(unique(
                std::iter::once(id)
                    .chain(strings(&r[many]).map(str::trim))
                    .filter(|s| !s.is_empty())
            ))
        } else {
            let mut all: Vec<_> = strings(&r[many]).collect();
            all.sort_by(|a, b| cmp(a, b));
            v[many] = json!(all)
        }
    }
    let plugin = if policy {
        field(f, "sourcePluginId")
    } else {
        field(&f["metadata"], "sourcePluginId").trim()
    };
    if !plugin.is_empty() {
        v["sourcePluginId"] = json!(plugin)
    }
    v
}
/// Summarize usage, suppressed findings and reactivated findings for an assessment.
pub fn exception_report(application: &Value) -> Value {
    let mut counts = HashMap::<&str, usize>::new();
    let statuses = &application["exceptionStatuses"];
    let mut result = json!({});
    let mut summary = json!({});
    for prefix in ["suppressed", "reactivated"] {
        let mut findings = vec![];
        for (group, count_key) in [
            ("PolicyViolations", "PolicyViolationCount"),
            ("ConformanceFindings", "ConformanceFindingCount"),
        ] {
            let entries = list(&application[format!("{prefix}{group}")]);
            summary[format!("{prefix}{count_key}")] = json!(entries.len());
            for e in entries {
                *counts.entry(field(e, "matchedExceptionId")).or_default() += 1;
                findings.push(report_finding(e, group == "PolicyViolations"))
            }
        }
        findings.sort_by(|a, b| {
            rank(&["policy", "conformance"], field(a, "source"))
                .cmp(&rank(&["policy", "conformance"], field(b, "source")))
                .then_with(|| {
                    rank(&["error", "warning", "info"], field(a, "severity"))
                        .cmp(&rank(&["error", "warning", "info"], field(b, "severity")))
                })
                .then_with(|| cmp(field(a, "ruleId"), field(b, "ruleId")))
                .then_with(|| cmp(&signal_scope(a), &signal_scope(b)))
                .then_with(|| cmp(field(a, "message"), field(b, "message")))
        });
        result[format!("{prefix}Findings")] = json!(findings)
    }
    let mut declared: Vec<_> = list(&application["declaredExceptions"]).iter().collect();
    declared.sort_by(|a, b| cmp(field(a, "id"), field(b, "id")));
    summary["declaredCount"] = json!(declared.len());
    let (mut used, mut unused) = (vec![], vec![]);
    for e in declared {
        let id = field(e, "id");
        let count = *counts.get(id).unwrap_or(&0);
        let mut usage = pick(e, &["id", "source", "reason", "owner", "review"]);
        usage["matchCount"] = json!(count);
        usage["status"] = statuses[id].clone();
        if count > 0 {
            used.push(usage)
        } else {
            unused.push(usage)
        }
    }
    for status in ["active", "stale", "expired"] {
        summary[format!("{status}ExceptionCount")] = json!(
            statuses
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, v)| *v == status)
                .count()
        )
    }
    summary["matchedCount"] = json!(used.len());
    summary["unusedExceptionCount"] = json!(unused.len());
    result["summary"] = summary;
    result["used"] = json!(used);
    result["unused"] = json!(unused);
    result
}
