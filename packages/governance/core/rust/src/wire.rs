//! Operations shared by the released JSON contracts.
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use icu_collator::{Collator, CollatorBorrowed};
pub(crate) use serde_json::{Value, json};
use std::{cmp::Ordering, sync::LazyLock};

pub(crate) fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(crate) fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
pub(crate) fn strings(v: &Value) -> impl Iterator<Item = &str> {
    list(v).iter().filter_map(Value::as_str)
}
pub(crate) fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    string(&v[k])
}
pub(crate) fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut result = json!({});
    for k in keys {
        if let Some(x) = v.get(k) {
            result[*k] = x.clone()
        }
    }
    result
}
pub(crate) fn merge(target: &mut Value, source: &Value) {
    if let Some(fields) = source.as_object() {
        for (k, v) in fields {
            target[k] = v.clone()
        }
    }
}
pub(crate) fn cmp(a: &str, b: &str) -> Ordering {
    static COLLATOR: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| {
        Collator::try_new(Default::default(), Default::default()).expect("compiled root collation")
    });
    COLLATOR.compare(a, b)
}
pub(crate) fn unique<'a>(values: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = std::collections::HashSet::new();
    let mut result: Vec<_> = values.into_iter().filter(|x| seen.insert(*x)).collect();
    result.sort_by(|a, b| cmp(a, b));
    result
}
pub(crate) fn num(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() < 9_007_199_254_740_992.0 {
        json!(v as i64)
    } else {
        json!(v)
    }
}
pub(crate) fn millis(s: &str) -> Option<i64> {
    let s = s.trim();
    // ECMAScript date-only forms default an omitted day or month to 01 (UTC).
    let date = match s.len() {
        4 if s.bytes().all(|c| c.is_ascii_digit()) => format!("{s}-01-01"),
        7 if s.as_bytes()[4] == b'-' => format!("{s}-01"),
        _ => s.to_owned(),
    };
    let local_time = || {
        ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"]
            .iter()
            .find_map(|format| {
                let time = NaiveDateTime::parse_from_str(s, format).ok()?;
                Local
                    .from_local_datetime(&time)
                    .earliest()
                    .map(|t| t.timestamp_millis())
            })
    };
    DateTime::parse_from_rfc3339(s)
        .or_else(|_| DateTime::parse_from_rfc2822(s))
        .map(|d| d.timestamp_millis())
        .ok()
        .or_else(local_time)
        .or_else(|| {
            NaiveDate::parse_from_str(&date, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
                .map(|d| d.and_utc().timestamp_millis())
        })
}
pub(crate) fn iso(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .unwrap_or(DateTime::UNIX_EPOCH)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub(crate) fn now() -> String {
    iso(Utc::now().timestamp_millis())
}

#[derive(Debug, Clone)]
pub struct EvaluationError {
    pub name: &'static str,
    pub message: String,
}
impl EvaluationError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self {
            name: "Error",
            message: message.into(),
        }
    }
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self {
            name: "TypeError",
            message: message.into(),
        }
    }
}
impl std::fmt::Display for EvaluationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for EvaluationError {}
