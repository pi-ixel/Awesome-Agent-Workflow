use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TabLifecycle {
    Creating,
    Ready,
    Crashed,
    Closing,
    Closed,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Controller {
    Agent,
    User,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PageSource {
    Agent,
    User,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestStatus {
    Pending,
    Completed,
    Cancelled,
    Stale,
    Failed,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlLease {
    pub controller: Controller,
    pub generation: u64,
    pub owner_session_id: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabNavigation {
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub is_loading: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub(super) struct TabPresentation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub tab_id: String,
    pub session_id: String,
    pub generation: u64,
    pub lifecycle: TabLifecycle,
    pub committed_url: Option<String>,
    #[serde(skip)]
    pub(super) local_preview: Option<super::preview::LocalPreview>,
    #[serde(skip)]
    pub(super) presentation: TabPresentation,
    #[serde(default)]
    pub navigation: TabNavigation,
    pub control: ControlLease,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSpace {
    pub browser_id: String,
    pub window_id: String,
    pub workspace_id: String,
    pub session_id: String,
    pub generation: u64,
    pub agent_active: bool,
    pub manual_takeover: bool,
    pub agent_handoff: bool,
    pub tabs: BTreeMap<String, Tab>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserRequest {
    pub request_id: String,
    pub session_id: String,
    pub tab_id: String,
    pub tab_generation: u64,
    pub status: RequestStatus,
    pub side_effect: String,
    pub late_cancel_recorded: bool,
}
