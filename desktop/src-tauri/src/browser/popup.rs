//! 按会话、来源页和控制权代次关联原生新窗口请求。
use super::{
    host::{self, BrowserHost, NativeBounds},
    model::{Controller, PageSource, TabLifecycle},
    runtime::BrowserRuntime,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tauri::{AppHandle, Emitter, Manager};

type Key = (String, String);
#[derive(Default)]
pub(super) struct Registry {
    children: BTreeMap<Key, (Key, String, String)>,
    selected: BTreeMap<String, String>,
    documents: BTreeMap<Key, u64>,
    actions: BTreeMap<Key, Pending>,
    blocked: BTreeMap<String, std::collections::VecDeque<Blocked>>,
    history: BTreeMap<String, std::collections::VecDeque<Value>>,
    sequence: u64,
    delivery: BTreeMap<String, crate::diagnostics::DeliveryMonitor>,
    evictions: BTreeMap<String, (u64, u64, u64)>,
    aliases: BTreeMap<String, String>,
}
struct Blocked {
    summary: Value,
    url: Option<String>,
    source: String,
    generation: u64,
    id: String,
}
impl Registry {
    pub fn selected(&self, session: &str) -> Option<&str> {
        self.selected.get(session).map(String::as_str)
    }
    pub fn select(&mut self, session: &str, tab: &str) {
        self.selected.insert(session.into(), tab.into());
    }
    pub fn navigation(&mut self, session: &str, tab: &str, stage: &str) {
        if !matches!(
            stage,
            "Started"
                | "Finished"
                | "HistoryChanged"
                | "Closed"
                | "NavigationFailed"
                | "NavigationDenied"
        ) {
            return;
        }
        let child = (session.to_owned(), tab.to_owned());
        if let Some((source, operation, popup)) = self.children.get(&child).cloned() {
            self.record(
                &source,
                Some(&operation),
                Some(&popup),
                "popup.navigation",
                json!({"tabId":tab,"stage":stage}),
            );
        }
    }
    pub fn closed(&mut self, session: &str, tab: &str) {
        self.navigation(session, tab, "Closed");
        self.children.remove(&(session.to_owned(), tab.to_owned()));
        self.invalidate(session, tab);
        if self.selected(session) == Some(tab) {
            self.selected.remove(session);
        }
    }
    #[cfg(not(windows))]
    pub fn unsupported(&mut self, session: &str, tab: &str, generation: u64, url: String) {
        let key = (session.into(), tab.into());
        let id = uuid::Uuid::new_v4().to_string();
        self.record(
            &key,
            None,
            Some(&id),
            "popup.received",
            json!({"entry":"Tauri","generation":generation}),
        );
        self.block(&key, generation, &id, url, "POPUP_UNSUPPORTED");
        self.record(
            &key,
            None,
            Some(&id),
            "popup.completed",
            json!({"outcome":"blocked","reason":"POPUP_UNSUPPORTED"}),
        );
    }
    pub fn summaries(&self, session: &str) -> Vec<Value> {
        self.blocked
            .get(session)
            .into_iter()
            .flatten()
            .map(|r| r.summary.clone())
            .collect()
    }
    pub fn revoke(&mut self, session: &str, reason: &str) {
        let keys = self
            .actions
            .keys()
            .filter(|(owner, _)| owner == session)
            .cloned()
            .collect::<Vec<_>>();
        for key in keys {
            self.revoke_action(&key, reason);
        }
    }
    fn revoke_action(&mut self, key: &Key, reason: &str) {
        if let Some(action) = self.actions.get_mut(key)
            && action.generation != 0
        {
            action.generation = 0;
            let id = action.id.clone();
            self.record(
                key,
                Some(&id),
                None,
                "popup.revoked",
                json!({"reason":reason,"outcome":"cancelled"}),
            );
        }
    }
    pub fn invalidate(&mut self, session: &str, tab: &str) {
        *self
            .documents
            .entry((session.into(), tab.into()))
            .or_default() += 1;
        if let Some(q) = self.blocked.get_mut(session) {
            q.retain(|r| r.source != tab)
        }
        self.revoke_action(&(session.into(), tab.into()), "STALE_DOCUMENT");
    }
    fn block(&mut self, key: &Key, generation: u64, id: &str, url: String, reason: &str) {
        let target = tauri::Url::parse(&url).ok().filter(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.username().is_empty()
                && u.password().is_none()
        });
        let can_open = target.is_some()
            && matches!(
                reason,
                "POPUP_LIMIT_EXCEEDED" | "POPUP_UNATTRIBUTED" | "POPUP_UNSUPPORTED"
            );
        let summary = json!({"popupId":id,"sourceTabId":key.1,"reason":reason,"target":target.map(|u|u.origin().ascii_serialization()).unwrap_or_else(||"不可用地址".into()),"canOpen":can_open,"timestampMs":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis()});
        let q = self.blocked.entry(key.0.clone()).or_default();
        if q.len() >= 32 {
            q.pop_back();
        }
        q.push_front(Blocked {
            summary,
            url: can_open.then_some(url),
            source: key.1.clone(),
            generation,
            id: id.into(),
        });
    }
    pub fn consume(&mut self, session: &str, id: &str) -> Result<(String, String, u64), String> {
        let q = self.blocked.get_mut(session).ok_or("POPUP_EXPIRED")?;
        let index = q.iter().position(|r| r.id == id).ok_or("POPUP_EXPIRED")?;
        let item = q.remove(index).ok_or("POPUP_EXPIRED")?;
        Ok((
            item.url.ok_or("NAVIGATION_DENIED")?,
            item.source,
            item.generation,
        ))
    }
    pub fn takeover(&mut self, session: &str, source: &str, id: &str, op: &str, outcome: &str) {
        self.record(
            &(session.into(), source.into()),
            Some(op),
            Some(id),
            "popup.takeover",
            json!({"parentPopupId":id,"outcome":outcome}),
        );
    }
    pub fn events(&self, session: &str, tab: &str) -> Vec<&Value> {
        self.history
            .get(session)
            .into_iter()
            .flatten()
            .filter(|e| e["sourceTabId"] == tab)
            .collect()
    }
    pub fn loss(&self, session: &str) -> Value {
        let mut loss = self
            .delivery
            .get(session)
            .map(|m| m.snapshot())
            .unwrap_or_else(|| json!({"count":0}));
        if let Some((count, first, last)) = self.evictions.get(session) {
            loss["historyTruncated"] =
                json!({"count":count,"firstSequence":first,"lastSequence":last});
        }
        loss
    }
    pub fn clear(&mut self, session: &str) {
        self.evictions.remove(session);
        self.delivery.remove(session);
        self.selected.remove(session);
        self.children.retain(|(s, _), _| s != session);
        self.documents.retain(|(s, _), _| s != session);
        self.blocked.remove(session);
        self.history.remove(session);
        self.aliases.remove(session);
        self.actions.retain(|(s, _), _| s != session);
    }
    fn record(
        &mut self,
        key: &Key,
        op: Option<&str>,
        popup: Option<&str>,
        event: &str,
        details: Value,
    ) {
        let alias = self
            .aliases
            .entry(key.0.clone())
            .or_insert_with(|| uuid::Uuid::new_v4().to_string());
        self.sequence += 1;
        let mut row = json!({"schemaVersion":1,"sequence":self.sequence,"event":event,"sessionAlias":alias,
            "timestampMs":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(),
            "operationId":op,"popupId":popup,"sourceTabId":key.1,"platform":std::env::consts::OS,"version":env!("CARGO_PKG_VERSION")});
        if let Some(fields) = details.as_object() {
            row.as_object_mut().unwrap().extend(fields.clone())
        }
        let level = match row["outcome"].as_str() {
            Some("failed") => "error",
            Some("cancelled") => "warn",
            _ => "info",
        };
        row["level"] = json!(level);
        self.delivery.entry(key.0.clone()).or_default().append(
            self.sequence,
            level,
            "browser-popup",
            event,
            row.clone(),
        );
        let history = self.history.entry(key.0.clone()).or_default();
        if history.len() >= 256
            && let Some(old) = history.pop_front()
        {
            let seq = old["sequence"].as_u64().unwrap_or_default();
            let loss = self.evictions.entry(key.0.clone()).or_insert((0, seq, seq));
            loss.0 += 1;
            loss.2 = seq;
        }
        history.push_back(row);
    }
}
struct Pending {
    blocked_count: u64,
    started: std::time::Instant,
    blocked: Vec<Value>,
    id: String,
    generation: u64,
    control: u64,
    target: Option<tokio::sync::oneshot::Receiver<Value>>,
}

fn current(rt: &BrowserRuntime, key: &Key) -> Option<(u64, u64)> {
    let space = rt.spaces.get(&key.0)?;
    let tab = space.tabs.get(&key.1)?;
    (space.agent_active
        && !space.manual_takeover
        && tab.control.controller == Controller::Agent
        && tab.lifecycle == TabLifecycle::Ready
        && tab.local_preview.is_none())
    .then_some((tab.generation, tab.control.generation))
}

pub(super) struct Action<'a> {
    host: &'a BrowserHost,
    key: Key,
    id: String,
}
impl Drop for Action<'_> {
    fn drop(&mut self) {
        if let Ok(mut rt) = self.host.runtime.lock()
            && rt
                .popups
                .actions
                .get(&self.key)
                .is_some_and(|a| a.id == self.id)
        {
            rt.popups.actions.remove(&self.key);
            rt.popups.record(
                &self.key,
                Some(&self.id),
                None,
                "action.returned",
                json!({"outcome":"cancelled","reason":"ACTION_ABORTED"}),
            );
        }
    }
}

pub(super) fn begin<'a>(
    host: &'a BrowserHost,
    session: &str,
    tab: &str,
    name: &str,
) -> Result<Option<Action<'a>>, String> {
    let key = (session.to_owned(), tab.to_owned());
    let mut rt = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
    let Some((generation, control)) = current(&rt, &key) else {
        return Ok(None);
    };
    if rt.popups.actions.contains_key(&key) {
        return Err("TAB_ACTION_BUSY".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    rt.popups.record(
        &key,
        Some(&id),
        None,
        "action.started",
        json!({"generation":generation,"controlGeneration":control,"action":name}),
    );
    rt.popups.actions.insert(
        key.clone(),
        Pending {
            blocked_count: 0,
            started: std::time::Instant::now(),
            blocked: vec![],
            id: id.clone(),
            generation,
            control,
            target: None,
        },
    );
    rt.popups.record(
        &key,
        Some(&id),
        None,
        "action.dispatched",
        json!({"action":name}),
    );
    Ok(Some(Action { host, key, id }))
}

#[cfg(windows)]
pub(super) fn receive(
    rt: &mut BrowserRuntime,
    session: &str,
    tab: &str,
    generation: u64,
    initiated: bool,
    url: String,
) -> Option<Request> {
    let key = (session.to_owned(), tab.to_owned());
    let lease = current(rt, &key);
    if !rt
        .spaces
        .get(session)
        .is_some_and(|space| space.agent_active)
    {
        return None;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let action = rt.popups.actions.get(&key);
    let op = action
        .filter(|a| {
            lease == Some((a.generation, a.control))
                && generation == a.generation
                && (initiated || a.target.is_some())
        })
        .map(|a| a.id.clone());
    let reason = if host::validate_navigation_target(&url).is_err() {
        Some("NAVIGATION_DENIED")
    } else if rt
        .spaces
        .get(session)
        .and_then(|s| s.tabs.get(tab))
        .is_some_and(|t| t.local_preview.is_some())
    {
        Some("LOCAL_PREVIEW_BLOCKED")
    } else if lease.is_none_or(|(g, _)| g != generation) {
        Some("STALE_DOCUMENT")
    } else if op.is_none() {
        Some("POPUP_UNATTRIBUTED")
    } else if action.is_some_and(|a| a.target.is_some()) {
        Some("POPUP_LIMIT_EXCEEDED")
    } else if !initiated {
        Some("POPUP_UNATTRIBUTED")
    } else {
        None
    };
    let registry = &mut rt.popups;
    registry.record(&key,op.as_deref(),Some(&id),"popup.received",json!({"generation":generation,"userInitiated":initiated,"controlGeneration":lease.map(|(_,control)|control),"entry":"WebView2","blank":url=="about:blank"}));
    registry.record(&key,op.as_deref(),Some(&id),"popup.decided",json!({"decision":if reason.is_some(){"block"}else{"allow"},"reason":reason,"remaining":if reason.is_none()||reason==Some("POPUP_LIMIT_EXCEEDED"){Some(0)}else{None}}));
    if let Some(reason) = reason {
        if op.is_none() && initiated {
            registry.record(
                &key,
                None,
                Some(&id),
                "popup.late",
                json!({"reason":reason,"outcome":"unattributed"}),
            );
        }
        if op.is_some()
            && let Some(a) = registry.actions.get_mut(&key)
        {
            a.blocked_count += 1;
            if a.blocked.len() < 32 {
                a.blocked
                    .push(json!({"popupId":id,"sourceTabId":tab,"reason":reason}));
            }
        }
        registry.block(&key, generation, &id, url, reason);
        registry.record(
            &key,
            op.as_deref(),
            Some(&id),
            "popup.feedback",
            json!({"stage":"snapshot","outcome":"available"}),
        );
        registry.record(
            &key,
            op.as_deref(),
            Some(&id),
            "popup.completed",
            json!({"outcome":"blocked","reason":reason}),
        );
        return None;
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    registry.actions.get_mut(&key)?.target = Some(receive);
    Some(Request {
        id,
        op: op?,
        document: registry.documents.get(&key).copied(),
        key,
        lease: lease?,
        url,
        send,
    })
}

#[cfg(windows)]
pub(super) struct Request {
    pub id: String,
    op: String,
    key: Key,
    lease: (u64, u64),
    document: Option<u64>,
    url: String,
    send: tokio::sync::oneshot::Sender<Value>,
}
#[cfg(windows)]
impl Request {
    pub fn start(self, app: AppHandle) {
        tauri::async_runtime::spawn(async move {
            let started = std::time::Instant::now();
            self.record(&app, "popup.registration", json!({"stage":"start"}));
            let result = self.open(&app).await;
            self.record(&app,"popup.completed",json!({"outcome":if result["reason"]=="CONTROL_CHANGED"{"cancelled"}else if result.get("reason").is_some(){"failed"}else{"opened"},"reason":result["reason"],"tabId":result["tabId"],"durationMs":started.elapsed().as_millis()}));
            if result.get("reason").is_some() {
                super::webview2::abandon_window(&app, self.id.clone());
            }
            let _ = self.send.send(result);
        });
    }
    fn record(&self, app: &AppHandle, event: &str, details: Value) {
        if let Ok(mut rt) = app.state::<BrowserHost>().runtime.lock() {
            rt.popups
                .record(&self.key, Some(&self.op), Some(&self.id), event, details);
        }
    }
    async fn open(&self, app: &AppHandle) -> Value {
        let host = app.state::<BrowserHost>();
        let (session, source) = &self.key;
        let valid = || {
            !self.send.is_closed()
                && host.runtime.lock().is_ok_and(|rt| {
                    current(&rt, &self.key) == Some(self.lease)
                        && rt.popups.documents.get(&self.key).copied() == self.document
                })
        };
        let failed = |reason: &str| json!({"popupId":self.id,"sourceTabId":source,"stage":"registration","reason":reason,"message":"新标签创建失败，请勿重复执行原操作"});
        if !valid() {
            return failed("CONTROL_CHANGED");
        }
        let bounds = NativeBounds {
            x: 0.,
            y: 0.,
            width: 800.,
            height: 600.,
        };
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
        let Ok(_site_guard) = tokio::time::timeout_at(deadline, host.site_lifecycle.read()).await
        else {
            return failed("REGISTER_TIMEOUT");
        };
        if !valid() {
            return failed("CONTROL_CHANGED");
        }
        let tab = match host::create_validated_tab(
            app,
            &host,
            session,
            &self.url,
            bounds,
            PageSource::Agent,
            None,
            Some((source, deadline)),
        )
        .await
        {
            Ok(tab) => tab,
            Err(error) => {
                return failed(match error.as_str() {
                    "REGISTER_TIMEOUT"
                    | "SESSION_TAB_BUDGET_EXCEEDED"
                    | "GLOBAL_TAB_BUDGET_EXCEEDED"
                    | "CONTROL_NOT_GRANTED"
                    | "NAVIGATION_DENIED" => &error,
                    _ => "CREATE_FAILED",
                });
            }
        };
        if let Ok(mut rt) = host.runtime.lock() {
            rt.popups.children.insert(
                (session.clone(), tab.tab_id.clone()),
                (self.key.clone(), self.op.clone(), self.id.clone()),
            );
        }
        self.record(
            app,
            "popup.registration",
            json!({"stage":"registered","tabId":tab.tab_id}),
        );
        let close = || {
            let _ = host::close_tab_impl(app, &host, session, &tab.tab_id);
        };
        if !valid() {
            close();
            return failed("CONTROL_CHANGED");
        }
        let Ok(view) = host::find_webview(app, &host, session, &tab.tab_id) else {
            close();
            return failed("CREATE_FAILED");
        };
        match tokio::time::timeout_at(
            deadline,
            super::webview2::attach_window(&view, self.id.clone(), deadline),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(_)) => {
                close();
                return failed("ATTACH_FAILED");
            }
            Err(_) => {
                close();
                return failed("REGISTER_TIMEOUT");
            }
        }
        if !valid() {
            close();
            return failed("CONTROL_CHANGED");
        }
        let activate = host.runtime.lock().is_ok_and(|mut rt| {
            if rt.popups.selected(session).is_some_and(|s| s != source) {
                return false;
            }
            rt.popups.select(session, &tab.tab_id);
            true
        });
        #[cfg(all(windows, feature = "webview2-profile-ci"))]
        let deliver =
            !super::bench::FAIL_SELECTION.swap(false, std::sync::atomic::Ordering::SeqCst);
        #[cfg(not(all(windows, feature = "webview2-profile-ci")))]
        let deliver = true;
        let active = activate
            && deliver
            && app
                .emit(
                    "aaw://browser-select",
                    json!({"sessionId":session,"tabId":tab.tab_id}),
                )
                .is_ok();
        if activate
            && !active
            && let Ok(mut rt) = host.runtime.lock()
            && rt.popups.selected(session) == Some(&tab.tab_id)
        {
            rt.popups.select(session, source);
        }
        self.record(app,"popup.selection",json!({"tabId":tab.tab_id,"active":active,"reason":if !activate{Some("SOURCE_NOT_SELECTED")}else if !active{Some("SELECT_FAILED")}else{None}}));
        json!({"popupId":self.id,"sourceTabId":source,"tabId":tab.tab_id,"url":self.url,"active":active,"selectionError":(activate && !active).then_some("SELECT_FAILED"),"loading":tab.navigation.is_loading})
    }
}
impl Action<'_> {
    pub(super) async fn finish(self, reply: &mut Value) -> Result<(), String> {
        let action = {
            let mut rt = self
                .host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?;
            if !rt
                .popups
                .actions
                .get(&self.key)
                .is_some_and(|a| a.id == self.id)
            {
                reply["operationId"] = json!(self.id);
                reply["failedPopups"] =
                    json!([{"sourceTabId":self.key.1,"reason":"SESSION_CLOSED"}]);
                return Ok(());
            }
            rt.popups
                .actions
                .remove(&self.key)
                .ok_or("ACTION_CANCELLED")?
        };
        reply["operationId"] = json!(self.id);
        let count = action.blocked_count + u64::from(action.target.is_some());
        if !action.blocked.is_empty() {
            reply["blockedPopups"] = json!(action.blocked);
            if action.blocked_count > action.blocked.len() as u64 {
                reply["blockedPopupCount"] = json!(action.blocked_count);
            }
        }
        if let Some(receiver) = action.target {
            let result = receiver
                .await
                .unwrap_or_else(|_| json!({"reason":"CREATE_FAILED"}));
            let field = if result.get("reason").is_some() {
                "failedPopups"
            } else {
                "openedTabs"
            };
            reply[field] = json!([result]);
        }
        if let Ok(mut rt) = self.host.runtime.lock() {
            rt.popups.record(&self.key,Some(&self.id),None,"action.returned",json!({"durationMs":action.started.elapsed().as_millis(),"callbacks":count,"blocked":action.blocked_count,"opened":u8::from(reply.get("openedTabs").is_some()),"failed":u8::from(reply.get("failedPopups").is_some()),"reason":(count==0).then_some("NO_CALLBACK_OBSERVED")}));
        }
        Ok(())
    }
}
