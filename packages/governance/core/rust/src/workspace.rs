use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fmt;

/// Normalized JSON wire model. Optional values distinguish omission from explicit null.
#[derive(Debug, Serialize)]
pub struct GovernanceWorkspace {
    pub id: Value,
    pub name: Value,
    pub root: Value,
    pub nodes: Vec<GovernanceNode>,
    pub relations: Vec<GovernanceRelation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagnostics: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extensions: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Value>,
}

/// Adapter-supplied values shared by nodes and relations, including opaque extension envelopes.
#[derive(Debug, Serialize)]
pub struct GovernanceProvenance {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub perspective: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authority: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extensions: Option<Value>,
}

impl GovernanceProvenance {
    fn from_input(input: &Value) -> Self {
        Self {
            perspective: input.get("perspective").cloned(),
            source: input.get("source").cloned(),
            evidence: input.get("evidence").cloned(),
            authority: input.get("authority").cloned(),
            confidence: input.get("confidence").cloned(),
            extensions: input.get("extensions").cloned(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GovernanceNode {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    pub kind: Value,
    pub tags: Value,
    pub metadata: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub technology: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_system: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub classification: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ownership: Option<Value>,
    #[serde(flatten)]
    pub provenance: GovernanceProvenance,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GovernanceRelation {
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_node_id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_node_id: Option<Value>,
    pub kind: Value,
    pub metadata: Value,
    #[serde(flatten)]
    pub provenance: GovernanceProvenance,
}

/// The portable reference carried by diagnostics and other Core records.
/// IDs may refer to entities outside the supplied workspace.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GovernanceRuntimeReference {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub related_node_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub related_relation_ids: Option<Vec<String>>,
}

/// A malformed adapter result rejected by the pinned workspace operation.
#[derive(Debug, PartialEq, Eq)]
pub struct NormalizationError(&'static str);

impl fmt::Display for NormalizationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for NormalizationError {}

fn non_null<'a>(input: &'a Value, key: &str) -> Option<&'a Value> {
    input.get(key).filter(|v| !v.is_null())
}

fn normalize_node(input: &Value) -> Result<GovernanceNode, NormalizationError> {
    if input.is_null() {
        return Err(NormalizationError(
            "Cannot read properties of null (reading 'id')",
        ));
    }
    Ok(GovernanceNode {
        id: input.get("id").cloned(),
        kind: non_null(input, "kind")
            .cloned()
            .unwrap_or_else(|| json!("unknown")),
        tags: non_null(input, "tags")
            .cloned()
            .unwrap_or_else(|| json!([])),
        metadata: non_null(input, "metadata")
            .cloned()
            .unwrap_or_else(|| json!({})),
        name: input.get("name").cloned(),
        technology: input.get("technology").cloned(),
        source_system: input.get("sourceSystem").cloned(),
        root: input.get("root").cloned(),
        path: input.get("path").cloned(),
        classification: input.get("classification").cloned(),
        ownership: input.get("ownership").cloned(),
        provenance: GovernanceProvenance::from_input(input),
    })
}

fn number_text(value: &serde_json::Number) -> String {
    // Consumers can enable serde_json's arbitrary_precision and supply literals
    // beyond the JavaScript Number range. JavaScript converts them to infinities.
    let number = value.as_f64().unwrap_or_else(|| {
        if value.to_string().starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        }
    });
    ryu_js::Buffer::new().format(number).to_owned()
}

// JavaScript template interpolation is observable even when an endpoint is missing.
pub(crate) fn id_component(value: Option<&Value>) -> Result<String, NormalizationError> {
    Ok(match value {
        None => "undefined".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(entries)) => {
            let parts: Result<Vec<_>, _> = entries
                .iter()
                .map(|v| {
                    if v.is_null() {
                        Ok(String::new())
                    } else {
                        id_component(Some(v))
                    }
                })
                .collect();
            parts?.join(",")
        }
        Some(Value::Object(obj)) if obj.contains_key("toString") => {
            return Err(NormalizationError(
                "Cannot convert object to primitive value",
            ));
        }
        Some(Value::Object(_)) => "[object Object]".into(),
        Some(Value::Number(n)) => number_text(n),
        Some(other) => other.to_string(),
    })
}

fn normalize_relation(
    input: &Value,
    index: usize,
) -> Result<GovernanceRelation, NormalizationError> {
    if input.is_null() {
        return Err(NormalizationError(
            "Cannot read properties of null (reading 'kind')",
        ));
    }
    let source = input.get("sourceNodeId");
    let target = input.get("targetNodeId");
    let kind = non_null(input, "kind")
        .cloned()
        .unwrap_or_else(|| json!("unknown"));
    let id = match non_null(input, "id") {
        Some(id) => id.clone(),
        None => Value::String(format!(
            "canonical:{}->{}:{}:{index}",
            id_component(source)?,
            id_component(target)?,
            id_component(Some(&kind))?
        )),
    };
    Ok(GovernanceRelation {
        id,
        source_node_id: source.cloned(),
        target_node_id: target.cloned(),
        kind,
        metadata: non_null(input, "metadata")
            .cloned()
            .unwrap_or_else(|| json!({})),
        provenance: GovernanceProvenance::from_input(input),
    })
}

// Map.set in 0.4.4 replaces an existing slot without moving it. JSON objects and
// arrays have distinct identity on input, even when their contents compare equal.
#[derive(PartialEq, Eq, Hash)]
enum IdKey {
    Number(String),
    Other(Option<Value>),
}

#[derive(Default)]
struct Slots(HashMap<IdKey, usize>);

impl Slots {
    fn insert<T>(
        &mut self,
        values: &mut Vec<T>,
        value: T,
        id_of: impl FnOnce(&T) -> Option<&Value>,
    ) {
        let id = id_of(&value);
        if matches!(id, Some(Value::Object(_) | Value::Array(_))) {
            values.push(value);
            return;
        }
        let key = match id {
            Some(Value::Number(n)) => IdKey::Number(number_text(n)),
            other => IdKey::Other(other.cloned()),
        };
        let index = *self.0.entry(key).or_insert(values.len());
        if index == values.len() {
            values.push(value);
        } else {
            values[index] = value;
        }
    }
}

/// Normalize an adapter result using the portable JSON contract from Core 0.4.4.
pub fn normalize_workspace(input: &Value) -> Result<GovernanceWorkspace, NormalizationError> {
    if input.is_null() {
        return Err(NormalizationError(
            "Cannot read properties of null (reading 'nodes')",
        ));
    }
    let nested = &input["workspace"];
    let select = |top: &str, key: &str| non_null(input, top).or_else(|| nested.get(key));
    let scalar = |top, key, fallback: &str| {
        select(top, key)
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or_else(|| json!(fallback))
    };

    let mut nodes = Vec::new();
    let mut node_slots = Slots::default();
    match select("nodes", "nodes") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) => {
            for item in items {
                node_slots.insert(&mut nodes, normalize_node(item)?, |node| node.id.as_ref());
            }
        }
        // Strings are iterable in JavaScript. Every character normalizes to the same missing ID.
        Some(Value::String(s)) => {
            if !s.is_empty() {
                nodes.push(normalize_node(&Value::Object(Default::default()))?);
            }
        }
        _ => return Err(NormalizationError("a is not iterable")),
    }
    let mut relations = Vec::new();
    let mut relation_slots = Slots::default();
    match select("relations", "relations") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) => {
            for (index, item) in items.iter().enumerate() {
                let relation = normalize_relation(item, index)?;
                relation_slots.insert(&mut relations, relation, |r| Some(&r.id));
            }
        }
        _ => return Err(NormalizationError("o.forEach is not a function")),
    }
    Ok(GovernanceWorkspace {
        id: scalar("workspaceId", "id", "workspace"),
        name: scalar("workspaceName", "name", "workspace"),
        root: scalar("workspaceRoot", "root", ""),
        nodes,
        relations,
        capabilities: select("capabilities", "capabilities").cloned(),
        diagnostics: select("diagnostics", "diagnostics").cloned(),
        extensions: select("extensions", "extensions").cloned(),
        metadata: select("metadata", "metadata").cloned(),
    })
}
