//! Profile normalization and the eight built-in Governance rules.

use crate::wire::*;
use regress::Regex;
use std::collections::HashMap;

/// Normalize the four default rules, applying explicitly supplied configurations as shallow overrides.
pub fn normalize_profile(profile: &Value, overrides: &Value) -> Result<Value, EvaluationError> {
    fn missing(value: Option<&Value>, property: &str) -> EvaluationError {
        let subject = if value.is_none() { "undefined" } else { "null" };
        EvaluationError::invalid(format!(
            "Cannot read properties of {subject} (reading '{property}')"
        ))
    }
    let layers = profile["layers"].as_array().ok_or_else(|| {
        if profile["layers"].is_null() {
            missing(profile.get("layers"), "map")
        } else {
            EvaluationError::invalid("Governance profile requires a layers array.")
        }
    })?;
    if profile["ownership"].is_null() {
        return Err(missing(profile.get("ownership"), "required"));
    }
    if profile["health"].is_null() {
        return Err(missing(profile.get("health"), "statusThresholds"));
    }
    let mut derived_layers = json!({});
    for (index, layer) in layers.iter().enumerate() {
        derived_layers[string(layer)] = json!(&layers[index..]);
    }
    let layer_map = profile
        .get("allowedLayerDependencies")
        .filter(|v| !v.is_null())
        .unwrap_or(&derived_layers);
    let mut domain_options = json!({});
    if let Some(map) = profile.get("allowedDomainDependencies") {
        domain_options["allowedDependencies"] = map.clone()
    }
    let mut rules = json!({
        "domain-boundary": {"enabled": true, "severity": "error", "options": domain_options},
        "layer-boundary": {
            "enabled": true,
            "severity": "warning",
            "options": {
                "allowedDependencies": layer_map,
                "layers": layers,
                "usesExplicitDependencies": profile.get("allowedLayerDependencies").is_some()
            }
        },
        "ownership-presence": {
            "enabled": true,
            "severity": "warning",
            "options": pick(&profile["ownership"], &["required"])
        },
        "documentation-gap": {
            "enabled": true,
            "severity": "warning",
            "options": {"metadataKeys": ["documentation"], "requireAny": true}
        }
    });
    if let Some(config) = profile["rules"].as_object() {
        for (k, v) in config {
            if rules.get(k).is_none() {
                rules[k] = json!({})
            }
            merge(&mut rules[k], v)
        }
    }
    let mut result = pick(profile, &["name", "description"]);
    result["rules"] = rules;
    result["scoring"] = pick(&profile["health"], &["statusThresholds"]);
    if let Some(weights) = profile.get("metrics") {
        result["scoring"]["metricWeights"] = weights.clone();
    }
    result["exceptions"] = json!(list(&overrides["exceptions"]));
    result["nodeOverrides"] = overrides
        .get("nodeOverrides")
        .filter(|x| !x.is_null())
        .cloned()
        .unwrap_or(json!({}));
    Ok(result)
}
pub(crate) fn allowed(map: &Value, source: &str, target: &str) -> bool {
    [source, "*"]
        .iter()
        .any(|key| strings(&map[*key]).any(|s| s == "*" || s == target))
}
pub(crate) fn documented(node: &Value, options: &Value) -> (bool, Vec<String>) {
    let mut keys = unique(
        strings(&options["metadataKeys"])
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    );
    if keys.is_empty() {
        keys.push("documentation")
    }
    let matched: Vec<_> = keys
        .iter()
        .filter(|k| {
            let v = &node["metadata"][**k];
            v == true || v == "true"
        })
        .map(|k| k.to_string())
        .collect();
    (
        if options["requireAny"] == false {
            matched.len() == keys.len()
        } else {
            !matched.is_empty()
        },
        matched,
    )
}
fn asset(n: &Value) -> bool {
    match field(&n["metadata"]["governance"], "kind").trim() {
        "asset" => true,
        "context" | "evidence" => false,
        _ => !matches!(
            field(n, "kind"),
            "package-manager-package" | "typescript-tsconfig"
        ),
    }
}
fn name(n: &Value) -> &str {
    n["name"].as_str().unwrap_or(field(n, "id"))
}
fn boundary(rule: &str, config: &Value, workspace: &Value) -> Vec<Value> {
    let nodes: HashMap<_, _> = list(&workspace["nodes"])
        .iter()
        .map(|n| (field(n, "id"), n))
        .collect();
    let mut relations: Vec<_> = list(&workspace["relations"])
        .iter()
        .filter(|r| r["kind"] == "dependency")
        .collect();
    relations.sort_by(|a, b| {
        cmp(field(a, "id"), field(b, "id"))
            .then_with(|| cmp(field(a, "sourceNodeId"), field(b, "sourceNodeId")))
            .then_with(|| cmp(field(a, "targetNodeId"), field(b, "targetNodeId")))
    });
    let options = &config["options"];
    let mut violations = vec![];
    for r in relations {
        let (Some(a), Some(b)) = (
            nodes.get(field(r, "sourceNodeId")),
            nodes.get(field(r, "targetNodeId")),
        ) else {
            continue;
        };
        let class = |n: &Value| {
            let c = &n["classification"];
            if rule == "domain-boundary" {
                c["domain"].as_str().unwrap_or(field(c, "scope")).to_owned()
            } else {
                field(c, "layer").to_owned()
            }
        };
        let (s, t) = (class(a), class(b));
        if s.is_empty() || t.is_empty() {
            continue;
        }
        let (an, bn) = (name(a), name(b));
        let map = &options["allowedDependencies"];
        let mut details = json!({
            "sourceSubject": a["id"],
            "targetSubject": b["id"],
            "dependencyType": r["metadata"]["dependencyType"].as_str().filter(|t|!t.is_empty()).unwrap_or("dependency")
        });
        let (message, recommendation) = if rule == "domain-boundary" {
            if s == t || allowed(map, &s, &t) {
                continue;
            }
            details["sourceDomain"] = json!(s);
            details["targetDomain"] = json!(t);
            (
                format!("Node {an} in domain {s} depends on {bn} in domain {t}."),
                "Move the dependency behind an API or adjust domain boundaries in the governance profile.",
            )
        } else {
            let layers = &options["layers"];
            if !strings(layers).any(|l| l == s)
                || !strings(layers).any(|l| l == t)
                || strings(&map[&s]).any(|l| l == t)
            {
                continue;
            }
            details["sourceLayer"] = json!(s);
            details["targetLayer"] = json!(t);
            let advice = if options["usesExplicitDependencies"] == true {
                details["allowedTargets"] = json!(list(&map[&s]));
                "Refactor the dependency or update allowedLayerDependencies in the governance profile when the dependency is intentional."
            } else {
                details["order"] = layers.clone();
                "Refactor dependency direction so higher-level layers depend on same or lower-level layers only."
            };
            (
                format!("Layer violation: {an} ({s}) depends on {bn} ({t})."),
                advice,
            )
        };
        violations.push(json!({
            "id": format!("{}:{rule}",field(r,"id")),
            "ruleId": rule,
            "subjectId": a["id"],
            "severity": config["severity"],
            "category": "boundary",
            "message": message,
            "reference": {"relationId": r["id"], "relatedNodeIds": [a["id"],b["id"]]},
            "details": details,
            "recommendation": recommendation
        }));
    }
    violations
}
// The native parser uses one diagnostic for both kinds of unbalanced group.
fn group_error(source: &str) -> &'static str {
    let (mut depth, mut class, mut escaped) = (0usize, false, false);
    for c in source.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        match c {
            '\\' => escaped = true,
            '[' => class = true,
            ']' => class = false,
            '(' if !class => depth += 1,
            ')' if !class && depth == 0 => return "Unmatched ')'",
            ')' if !class => depth -= 1,
            _ => {}
        }
    }
    "Unterminated group"
}

fn compile_pattern(source: &str) -> Result<Regex, EvaluationError> {
    Regex::from_unicode(
        source.encode_utf16().map(u32::from),
        regress::Flags::default(),
    )
    .map_err(|error| {
        let reason = match error.text.as_str() {
            "Unbalanced parenthesis" => group_error(source),
            "Unbalanced bracket" => "Unterminated character class",
            "Range values reversed, start char code is greater than end char code." => {
                "Range out of order in character class"
            }
            "Invalid group modifier" => "Invalid group",
            "Invalid quantifier" => "numbers out of order in {} quantifier",
            "Invalid token at named capture group identifier" => "Invalid capture group name",
            "Incomplete escape" => r"\ at end of pattern",
            "Quantifier not allowed here" | "Invalid atom character" => "Nothing to repeat",
            other => other,
        };
        EvaluationError {
            name: "SyntaxError",
            message: format!("Invalid regular expression: /{source}/: {reason}"),
        }
    })
}

// The shipped name and tag expressions have no Unicode flag. Match UTF-16 code units.
fn matches_pattern(pattern: &Regex, text: &str) -> bool {
    pattern
        .find_from_ucs2(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}

fn wire_text(value: Option<&Value>) -> Result<std::borrow::Cow<'_, str>, EvaluationError> {
    if let Some(text) = value.and_then(Value::as_str) {
        return Ok(text.into());
    }
    crate::workspace::id_component(value)
        .map(Into::into)
        .map_err(|e| EvaluationError::invalid(e.to_string()))
}

fn sort_nodes(nodes: &mut [&Value]) -> Result<(), EvaluationError> {
    // All supported IDs are strings. An invalid receiver throws in localeCompare,
    // while an invalid argument is converted to text. A lone missing ID is valid
    // on the wire and the reference never calls the comparator for that element.
    if nodes.len() < 2 {
        return Ok(());
    }
    for node in &nodes[1..] {
        let reason = match node.get("id") {
            Some(Value::String(_)) => continue,
            None => "Cannot read properties of undefined (reading 'localeCompare')",
            Some(Value::Null) => "Cannot read properties of null (reading 'localeCompare')",
            _ => "e.id.localeCompare is not a function",
        };
        return Err(EvaluationError::invalid(reason));
    }
    let first_id = wire_text(nodes[0].get("id"))?;
    fn key(node: &Value) -> Option<&str> {
        node.get("id").and_then(Value::as_str)
    }
    nodes.sort_by(|left, right| {
        cmp(
            key(left).unwrap_or(&first_id),
            key(right).unwrap_or(&first_id),
        )
    });
    Ok(())
}

fn ownership_sources(workspace: &Value) -> String {
    let mut labels = vec![];
    for c in list(&workspace["capabilities"])
        .iter()
        .filter(|c| c["id"] == "capability:ownership")
    {
        let data = &c["data"];
        for source in data["source"]
            .as_str()
            .into_iter()
            .chain(strings(&data["sources"]))
        {
            let source = source.trim().to_lowercase();
            if !source.is_empty() {
                labels.push(match source.as_str() {
                    "codeowners" => "CODEOWNERS".into(),
                    "project-metadata" => "project metadata".into(),
                    _ => source,
                })
            }
        }
    }
    unique(labels.iter().map(String::as_str)).join(", ")
}

const RULES: [&str; 8] = [
    "domain-boundary",
    "layer-boundary",
    "ownership-presence",
    "documentation-gap",
    "project-name-convention",
    "tag-convention",
    "missing-domain",
    "missing-layer",
];

/// Evaluate the built-in policy operation against canonical workspace JSON.
pub fn evaluate_policies(
    workspace: &Value,
    profile: &Value,
) -> Result<Vec<Value>, EvaluationError> {
    evaluate(workspace, profile, false)
}
/// Evaluate the registered built-in pack. In 0.4.4 its ownership rule applies to governed assets.
pub fn evaluate_builtin_pack(workspace: &Value, profile: &Value) -> Result<Value, EvaluationError> {
    Ok(json!({
        "violations": evaluate(workspace, profile, true)?,
        "signals": [],
        "measurements": []
    }))
}
fn evaluate(workspace: &Value, profile: &Value, pack: bool) -> Result<Vec<Value>, EvaluationError> {
    if profile.is_null() {
        return Ok(vec![]);
    }
    evaluate_normalized(workspace, &normalize_profile(profile, &Value::Null)?, pack)
}

pub(crate) fn evaluate_normalized(
    workspace: &Value,
    normalized: &Value,
    pack: bool,
) -> Result<Vec<Value>, EvaluationError> {
    let nodes = workspace["nodes"]
        .as_array()
        .ok_or_else(|| EvaluationError::invalid("Canonical workspace requires a nodes array."))?;
    if !workspace["relations"].is_array() {
        return Err(EvaluationError::invalid(
            "Canonical workspace requires a relations array.",
        ));
    }
    let mut nodes: Vec<_> = nodes.iter().collect();
    let mut sorted = false;
    let sources = ownership_sources(workspace);
    let mut out = vec![];
    for rule in RULES {
        let config = &normalized["rules"][rule];
        let enabled = if matches!(
            rule,
            "domain-boundary" | "layer-boundary" | "ownership-presence" | "documentation-gap"
        ) {
            config["enabled"] != false
        } else {
            config["enabled"] == true
        };
        if !enabled {
            continue;
        }
        if rule.ends_with("-boundary") {
            out.extend(boundary(rule, config, workspace));
            continue;
        }
        let opts = &config["options"];
        let pattern_key = if rule == "project-name-convention" {
            "pattern"
        } else {
            "valuePattern"
        };
        let pattern = if matches!(rule, "project-name-convention" | "tag-convention") {
            opts[pattern_key]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(compile_pattern)
                .transpose()?
        } else {
            None
        };
        if rule == "ownership-presence" && opts["required"] != true {
            continue;
        }
        if rule == "project-name-convention" && pattern.is_none() {
            continue;
        }
        if matches!(rule, "missing-domain" | "missing-layer") && opts["required"] != true {
            continue;
        }
        if !sorted {
            sort_nodes(&mut nodes)?;
            sorted = true;
        }
        for n in &nodes {
            if (pack || rule != "ownership-presence") && !asset(n) {
                continue;
            }
            let id = wire_text(n.get("id"))?;
            let name_field = n
                .get("name")
                .filter(|v| !v.is_null())
                .or_else(|| n.get("id"));
            let name = wire_text(name_field)?;
            let mut add = |suffix: &str,
                           category: &str,
                           message: String,
                           details: Option<Value>,
                           recommendation: &str| {
                let mut v = json!({
                    "id": format!("{id}:{suffix}"),
                    "ruleId": rule,
                    "severity": config["severity"].as_str().unwrap_or("warning"),
                    "category": category,
                    "message": message,
                    "reference": {},
                    "recommendation": recommendation
                });
                if let Some(id) = n.get("id") {
                    v["subjectId"] = id.clone();
                    v["reference"]["nodeId"] = id.clone();
                }
                if let Some(d) = details {
                    v["details"] = d
                }
                out.push(v)
            };
            match rule {
                "ownership-presence"
                    if opts["required"] == true
                        && field(&n["ownership"], "team").is_empty()
                        && list(&n["ownership"]["contacts"]).is_empty() =>
                {
                    if sources.is_empty() {
                        add(
                            rule,
                            "ownership",
                            format!(
                                "Node {name} has no canonical ownership metadata or configuration."
                            ),
                            None,
                            "Add canonical ownership metadata or configuration for the node.",
                        )
                    } else {
                        add(
                            rule,
                            "ownership",
                            format!(
                                "Node {name} has no canonical ownership data from the active ownership sources ({sources})."
                            ),
                            None,
                            &format!(
                                "Add canonical ownership metadata or configuration, or ensure an active ownership source covers the node ({sources})."
                            ),
                        )
                    }
                }
                "documentation-gap" => {
                    let (present, matched) = documented(n, opts);
                    if !present {
                        let mut keys: Vec<_> = strings(&opts["metadataKeys"]).collect();
                        keys.sort_by(|a, b| cmp(a, b));
                        add(
                            rule,
                            "documentation",
                            format!("Missing documentation metadata for node {name}."),
                            Some(json!({
                                "metadataKeys": keys,
                                "requireAny": opts["requireAny"]!=false,
                                "matchedMetadataKeys": matched
                            })),
                            "Populate the configured documentation metadata on the node.",
                        )
                    }
                }
                "missing-domain" | "missing-layer" if opts["required"] == true => {
                    let key = &rule[8..];
                    if field(&n["classification"], key).is_empty() {
                        add(
                            rule,
                            "metadata",
                            format!("Node {name} is missing {key} metadata."),
                            None,
                            &format!("Populate canonical {key} classification for the node."),
                        )
                    }
                }
                "project-name-convention"
                    if pattern.as_ref().is_some_and(|p| !matches_pattern(p, &name)) =>
                {
                    add(
                        "node-name-convention",
                        "convention",
                        opts["message"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                format!(
                                    "Node {name} does not match the configured naming convention."
                                )
                            }),
                        Some({
                            let mut details = pick(opts, &["pattern"]);
                            if let Some(value) = name_field {
                                details["nodeName"] = value.clone()
                            }
                            details
                        }),
                        "Rename the node or update the configured name pattern when the convention is intentional.",
                    )
                }
                "tag-convention" => {
                    let tags =
                        unique(strings(&n["tags"]).chain(strings(&n["classification"]["tags"])));
                    let sep = opts["prefixSeparator"].as_str().unwrap_or(":");
                    for prefix in strings(&opts["requiredPrefixes"]) {
                        if !tags
                            .iter()
                            .any(|t| t.starts_with(&format!("{prefix}{sep}")))
                        {
                            add(
                                &format!("tag-convention-required:{prefix}"),
                                "metadata",
                                format!(
                                    "Node {name} is missing a tag with required prefix {prefix}."
                                ),
                                Some(json!({"requiredPrefix": prefix, "tags": tags})),
                                "Add a tag with the required prefix or relax the configured requiredPrefixes list.",
                            )
                        }
                    }
                    for tag in tags {
                        let (prefix, value) = tag.split_once(sep).unwrap_or((tag, tag));
                        if !list(&opts["allowedPrefixes"]).is_empty()
                            && !strings(&opts["allowedPrefixes"]).any(|p| p == prefix)
                        {
                            add(
                                &format!("tag-convention-allowed:{tag}"),
                                "metadata",
                                format!(
                                    "Node {name} uses tag {tag} with disallowed prefix {prefix}."
                                ),
                                Some(json!({
                                    "tag": tag,
                                    "prefix": prefix,
                                    "allowedPrefixes": opts["allowedPrefixes"]
                                })),
                                "Rename the tag to use an allowed prefix or expand the allowedPrefixes rule configuration.",
                            )
                        }
                        if pattern.as_ref().is_some_and(|p| !matches_pattern(p, value)) {
                            add(
                                &format!("tag-convention-value:{tag}"),
                                "metadata",
                                format!(
                                    "Node {name} has tag {tag} with a value that does not match the configured pattern."
                                ),
                                Some(json!({
                                    "tag": tag,
                                    "value": value,
                                    "valuePattern": opts["valuePattern"]
                                })),
                                "Normalize the tag value or update the configured valuePattern when the convention is intentional.",
                            )
                        }
                    }
                }
                _ => {}
            }
        }
    }
    Ok(out)
}
