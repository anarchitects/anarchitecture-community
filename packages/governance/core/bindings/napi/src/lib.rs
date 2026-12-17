use anarchitects_governance_core::{
    CORE_BUILT_IN_RULE_PACK_ID, EvaluationError, assessment, metrics, policy, signals,
};
use napi::{Env, Error, JsSyntaxError, Result, Status};
use napi_derive::napi;
use serde_json::{Value, json};

#[napi]
pub fn built_in_rule_pack_id() -> &'static str {
    CORE_BUILT_IN_RULE_PACK_ID
}

fn decode(input: &str) -> Result<Value> {
    serde_json::from_str(input).map_err(|error| Error::new(Status::InvalidArg, error.to_string()))
}

fn array<'a>(input: &'a Value, field: &str) -> Result<&'a Vec<Value>> {
    input[field].as_array().ok_or_else(|| {
        Error::new(
            Status::InvalidArg,
            format!("Expected an array for {field}."),
        )
    })
}

fn evaluation_error(env: Env, error: EvaluationError) -> Error {
    if error.name == "SyntaxError" {
        return JsSyntaxError::from(Error::from_reason(error.message))
            .into_unknown(env)
            .into();
    }
    let status = if error.name == "TypeError" {
        Status::InvalidArg
    } else {
        Status::GenericFailure
    };
    Error::new(status, error.message)
}

#[napi]
pub fn assessment_workspace(env: Env, input: String) -> Result<String> {
    Ok(assessment::assessment_workspace(&decode(&input)?)
        .map_err(|error| evaluation_error(env, error))?
        .to_string())
}

#[napi]
pub fn evaluate_policies(env: Env, input: String) -> Result<String> {
    let data = decode(&input)?;
    let violations = policy::evaluate_policies(&data["workspace"], &data["profile"])
        .map_err(|error| evaluation_error(env, error))?;
    Ok(json!(violations).to_string())
}

#[napi]
pub fn assess_policy(env: Env, input: String) -> Result<String> {
    let data = decode(&input)?;
    Ok(assessment::assess_policy(&data, &data["workspace"])
        .map_err(|error| evaluation_error(env, error))?
        .to_string())
}

#[napi]
pub fn assessment_signals(env: Env, input: String) -> Result<String> {
    let data = decode(&input)?;
    let signals = assessment::assessment_signals(&data, &data["workspace"], &data["application"])
        .map_err(|error| evaluation_error(env, error))?;
    Ok(json!(signals).to_string())
}

#[napi]
pub fn merge_assessment_signals(input: String) -> Result<String> {
    let data = decode(&input)?;
    Ok(json!(signals::merged_signal_indices(array(&data, "signals")?)).to_string())
}

#[napi]
pub fn assessment_measurements(input: String) -> Result<String> {
    let data = decode(&input)?;
    Ok(json!(metrics::calculate_metrics(
        &data["workspace"],
        array(&data, "signals")?,
        &data["profile"]
    ))
    .to_string())
}

#[napi]
pub fn finish_assessment(input: String) -> Result<String> {
    let data = decode(&input)?;
    let report = assessment::finish_assessment(
        &data,
        &data["workspace"],
        &data["application"],
        array(&data, "violations")?,
        array(&data, "signals")?,
        array(&data, "measurements")?,
    );
    Ok(report.to_string())
}
