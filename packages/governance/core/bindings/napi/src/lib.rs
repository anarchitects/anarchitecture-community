use anarchitects_governance_core::CORE_BUILT_IN_RULE_PACK_ID;
use napi_derive::napi;

#[napi]
pub fn built_in_rule_pack_id() -> &'static str {
    CORE_BUILT_IN_RULE_PACK_ID
}
