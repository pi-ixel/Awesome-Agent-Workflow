use super::*;
pub(super) fn dispatch(_scope: &Arc<Scope>, _op: &str) -> Result<Value> {
    Err(STALE.into())
}
