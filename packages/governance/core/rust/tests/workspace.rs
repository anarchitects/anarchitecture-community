use anarchitects_governance_core::{GovernanceRuntimeReference, normalize_workspace};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../tests/conformance/v1/cases.json");

#[test]
fn replays_published_workspace_cases() {
    let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
    let mut ran = 0;
    for case in cases
        .iter()
        .filter(|case| case["operation"] == "buildGovernanceWorkspace")
    {
        let id = case["id"].as_str().unwrap();
        let result = normalize_workspace(&case["args"][0]);
        if let Some(expected) = case.get("error") {
            assert_eq!(expected["name"], "TypeError", "{id}");
            assert_eq!(result.unwrap_err().to_string(), expected["message"], "{id}");
        } else {
            assert_eq!(
                serde_json::to_value(result.unwrap()).unwrap(),
                case["expected"],
                "{id}"
            );
        }
        ran += 1;
    }
    assert!(ran > 0, "missing workspace fixtures");
}

#[test]
fn reads_diagnostic_references_and_preserves_checkpoint_bytes() {
    let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
    let case = cases
        .iter()
        .find(|case| case["id"] == "workspace-precedence-and-provenance")
        .unwrap();
    let workspace = normalize_workspace(&case["args"][0]).unwrap();
    let diagnostic = &workspace.diagnostics.unwrap()[0];
    let reference: GovernanceRuntimeReference =
        serde_json::from_value(diagnostic["reference"].clone()).unwrap();
    assert_eq!(reference.node_id.as_deref(), Some("external"));
    assert_eq!(
        serde_json::to_value(reference).unwrap(),
        diagnostic["reference"]
    );
    let checkpoint = &diagnostic["evidence"][0]["metadata"]["utf8"];
    assert_eq!(
        checkpoint.as_str().unwrap().as_bytes(),
        "{ \"z\": 1, \"é\": \"e\u{301}\" }\r\n".as_bytes()
    );
}

#[test]
fn rejects_malformed_collections_like_the_published_bundle() {
    let cases = [
        (json!({"nodes": {}}), "a is not iterable"),
        (json!({"relations": {}}), "o.forEach is not a function"),
    ];
    for (input, message) in cases {
        assert_eq!(
            normalize_workspace(&input).unwrap_err().to_string(),
            message
        );
    }
}
