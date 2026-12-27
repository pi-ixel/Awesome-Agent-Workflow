//! editor.v1 runs on the same attached provider, session and authorized snapshot as H1.
use super::{Workspace, source_uri};
type DisplayPath = fn(&std::path::Path) -> String;
use hyper_lsp_core::{Cancellation, Document, Position, Range, Status, editor::*};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex},
};

struct Resume {
    id: String,
    fingerprint: [u8; 32],
    skip: usize,
}
// A scope and its attached workers share only single-use receipts. Never
// lock the analyzer cache to cancel an in-flight request or an idle cursor.
#[derive(Clone, Default)]
pub(crate) struct Continuations(Arc<Mutex<BTreeMap<String, Resume>>>);

impl Continuations {
    pub(crate) fn cancel(&self, request_id: &str) {
        if let Ok(mut entries) = self.0.lock() {
            entries.remove(request_id);
        }
    }
    pub(crate) fn clear(&self) {
        if let Ok(mut entries) = self.0.lock() {
            entries.clear();
        }
    }
}

fn operation(kind: Kind) -> &'static str {
    match kind {
        Kind::Completion => "completion",
        Kind::SignatureHelp => "signatureHelp",
        Kind::Hover => "hover",
        Kind::Diagnostics => "diagnostics",
        Kind::CodeActions => "codeActions",
        Kind::Format => "format",
    }
}

#[derive(serde::Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Input {
    Completion {
        position: Position,
        trigger: Option<char>,
    },
    SignatureHelp {
        position: Position,
    },
    Hover {
        position: Position,
    },
    Diagnostics {
        scope: String,
    },
    CodeActions {
        diagnostic_id: String,
        range: Range,
    },
    Format {
        selection: Option<Range>,
        newline: String,
        style: String,
    },
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request<'a> {
    request_id: &'a str,
    doc_id: &'a str,
    buffer_version: u64,
    path: &'a str,
    text: &'a str,
    action: Input,
    cursor: Option<&'a str>,
}

// Core uses the UTF-16 columns of the original document. CM uses LF and hides
// the BOM. CRLF alone leaves columns unchanged and needs no offset table.
struct Coordinates<'a> {
    raw: &'a str,
    view: &'a str,
    bom: bool,
    mac: bool,
}
impl<'a> Coordinates<'a> {
    fn new(raw: &'a str, view: &'a str) -> Outcome<Self> {
        if raw == view {
            return Ok(Self {
                raw,
                view,
                bom: false,
                mac: false,
            });
        }
        let body = raw.strip_prefix('\u{feff}').unwrap_or(raw);
        let mut input = body.bytes().peekable();
        let mut mac = false;
        for byte in view.bytes() {
            match input.next() {
                Some(b'\r') if byte == b'\n' => {
                    if input.next_if_eq(&b'\n').is_none() {
                        mac = true
                    }
                }
                Some(b) if b == byte => {}
                _ => return Err(Status::Stale),
            }
        }
        if input.next().is_some() {
            return Err(Status::Stale);
        }
        Ok(Self {
            raw,
            view,
            bom: body.len() != raw.len(),
            mac,
        })
    }
    fn project(&self, mut p: Position, into_source: bool) -> Outcome<Position> {
        if self.mac {
            let (from, to) = if into_source {
                (self.view, self.raw)
            } else {
                (self.raw, self.view)
            };
            let offset = hyper_lsp_core::byte_offset(from, p).map_err(|_| Status::Stale)?;
            let bom = if self.bom { 3 } else { 0 };
            let mut i = bom;
            let mut j = 0;
            while if into_source { j < offset } else { i < offset } {
                if self.raw.as_bytes().get(i..i + 2) == Some(b"\r\n") {
                    i += 1
                }
                i += 1;
                j += 1;
            }
            return hyper_lsp_core::position(to, if into_source { i } else { j })
                .map_err(|_| Status::Stale);
        }
        if p.line == 0 && self.bom {
            p.character = if into_source {
                p.character.checked_add(1).ok_or(Status::Error)?
            } else {
                p.character.saturating_sub(1)
            };
        }
        Ok(p)
    }
    fn range(&self, r: Range, source: bool) -> Outcome<Range> {
        Ok(Range {
            start: self.project(r.start, source)?,
            end: self.project(r.end, source)?,
        })
    }
    fn action(&self, action: Input) -> Outcome<Action> {
        Ok(match action {
            Input::Completion { position, trigger } => Action::Completion {
                position: self.project(position, true)?,
                trigger,
            },
            Input::SignatureHelp { position } => {
                Action::SignatureHelp(self.project(position, true)?)
            }
            Input::Hover { position } => Action::Hover(self.project(position, true)?),
            Input::Diagnostics { scope } if scope == "file" => Action::Diagnostics(Scope::File),
            Input::Diagnostics { scope } if scope == "project" => {
                Action::Diagnostics(Scope::Project)
            }
            Input::Diagnostics { .. } => return Err(Status::Unsupported),
            Input::CodeActions {
                diagnostic_id,
                range,
            } => Action::CodeActions {
                diagnostic_id,
                range: self.range(range, true)?,
            },
            Input::Format {
                selection,
                newline,
                style,
            } => {
                if style != "default" || !matches!(newline.as_str(), "\n" | "\r\n") {
                    return Err(Status::Unsupported);
                }
                // A selection is explicit. An invalid or empty range must never
                // turn into a whole-document format.
                let selection = selection
                    .map(|r| {
                        if r.start >= r.end {
                            return Err(Status::Error);
                        }
                        for point in [r.start, r.end] {
                            hyper_lsp_core::byte_offset(self.view, point)
                                .map_err(|_| Status::Error)?;
                        }
                        self.range(r, true)
                    })
                    .transpose()?;
                Action::Format {
                    selection,
                    newline,
                    style,
                }
            }
        })
    }
    fn edit(&self, e: Edit) -> Outcome<Value> {
        let range = self.range(e.range, false)?;
        let expected = e.expected.replace("\r\n", "\n").replace('\r', "\n");
        Ok(json!({"range":range,"expected":expected,"insert":e.insert}))
    }
    fn format_edits(&self, edits: Vec<Edit>) -> Outcome<Vec<Value>> {
        let mut result = Vec::with_capacity(edits.len());
        for mut edit in edits {
            // The editor owns serialization. Converting CRLF to LF in its
            // normalized view is not a content change or an undo step.
            if edit.insert.contains('\r') {
                edit.insert = edit.insert.replace("\r\n", "\n").replace('\r', "\n");
            }
            if edit.expected.contains('\r') {
                edit.expected = edit.expected.replace("\r\n", "\n").replace('\r', "\n");
            }
            if edit.expected != edit.insert {
                let range = self.range(edit.range, false)?;
                result.push(json!({"range":range,"expected":edit.expected,"insert":edit.insert}));
            }
        }
        Ok(result)
    }
    fn edits(&self, edits: Vec<Edit>) -> Outcome<Vec<Value>> {
        edits.into_iter().map(|e| self.edit(e)).collect()
    }
}
impl Workspace {
    pub(crate) fn capabilities(&self) -> Outcome<Value> {
        let c = self
            .assistance
            .as_ref()
            .ok_or(Status::Unsupported)?
            .capabilities();
        if c.major != 1 || c.max_page == 0 {
            return Err(Status::Unsupported);
        }
        Ok(
            json!({"operations":c.operations.into_iter().map(operation).collect::<Vec<_>>(),
            "provider":c.provider,"config":c.config,"indexVersion":c.index_version,"protocol":PROTOCOL}),
        )
    }
    fn entry(
        &self,
        e: Entry,
        doc: &str,
        coords: &Coordinates<'_>,
        display_path: DisplayPath,
    ) -> Outcome<Value> {
        let location = |l: Location| -> Outcome<Value> {
            let path = self
                .resolve_path(&l.document.uri)
                .map_err(|_| Status::Stale)?;
            let range = if l.document.uri == doc {
                coords.range(l.range, false)?
            } else {
                l.range
            };
            Ok(json!({"path":display_path(&self.root.join(path)),"range":range}))
        };
        Ok(match e {
            Entry::Completion {
                id,
                label,
                qualified_name,
                kind,
                type_name,
                sort_key,
                replace,
                imports,
            } => json!({
                "op":"completion","id":id,"label":label,"qualifiedName":qualified_name,"kind":kind,
                "typeName":type_name,"sortKey":sort_key,"replace":coords.edit(replace)?,"imports":coords.edits(imports)?}),
            Entry::SignatureHelp {
                signatures,
                active_signature,
                active_parameter,
            } => json!({"op":"signatureHelp",
                "signatures":signatures,"activeSignature":active_signature,"activeParameter":active_parameter}),
            Entry::Hover {
                declaration,
                signature,
                summary,
                source,
            } => json!({"op":"hover",
                "declaration":coords.range(declaration,false)?,"signature":signature,"summary":summary,"source":location(source)?}),
            Entry::Diagnostic {
                id,
                location: point,
                severity,
                rule,
                message,
                related,
                fix_ids,
            } => json!({"op":"diagnostics",
                "id":id,"location":location(point)?,"severity":match severity{Severity::Error=>"error",Severity::Warning=>"warning",
                    Severity::Information=>"information",Severity::Hint=>"hint"},"rule":rule,"message":message,
                "related":related.into_iter().map(location).collect::<Outcome<Vec<_>>>()?,"fixIds":fix_ids}),
            Entry::CodeAction { id, title, edits } => {
                json!({"op":"codeActions","id":id,"title":title,"edits":coords.edits(edits)?})
            }
            Entry::Format { id, edits } => {
                json!({"op":"format","id":id,"edits":coords.format_edits(edits)?})
            }
        })
    }

    pub(crate) fn assist(
        &mut self,
        name: &str,
        payload: &Value,
        generation: &(dyn Fn() -> u64 + Sync),
        cancel: &Cancellation,
        display_path: DisplayPath,
    ) -> Outcome<Value> {
        let req = Request::deserialize(payload).map_err(|_| Status::Error)?;
        let format = matches!(&req.action, Input::Format { .. });
        if format && (req.cursor.is_some() || req.buffer_version == 0) {
            return Err(Status::Error);
        }
        let initial_generation = generation();
        let path = display_path(&self.root.join(name));
        if !self.valid
            // locate() has already checked the authorized root, components
            // and canonical file. Windows accepts both separator spellings.
            || std::path::Path::new(req.path) != std::path::Path::new(&path)
            || req.doc_id.is_empty()
            || req.request_id.is_empty()
            || initial_generation == 0
            || cancel.cancelled()
        {
            return Err(Status::Stale);
        }
        let key = source_uri(self.language, &self.root, name).map_err(|_| Status::Stale)?;
        let snap = self
            .handle
            .read(&self.session, &key)
            .map_err(|_| Status::Stale)?;
        let coords = Coordinates::new(&snap.text, req.text)?;
        let provider = self.assistance.as_deref().ok_or(Status::Unsupported)?;
        let editor = Editor::new(&self.handle, &self.session, generation, Some(provider));
        let limit = provider.capabilities().max_page.min(150);
        let action = coords.action(req.action)?;
        let mut ticket = editor.query(
            req.request_id,
            (!matches!(&action, Action::Diagnostics(Scope::Project))).then(|| Document {
                uri: key.clone(),
                version: snap.version,
            }),
            action,
            limit,
        );
        if ticket.request().generation != initial_generation
            || ticket.request().revision != snap.revision
        {
            return Err(Status::Stale);
        }
        let mut hash = Sha256::new();
        hash.update(
            serde_json::to_vec(&(
                snap.revision,
                generation(),
                &path,
                req.request_id,
                req.doc_id,
                req.buffer_version,
                &payload["action"],
            ))
            .map_err(|_| Status::Error)?,
        );
        hash.update(req.text.as_bytes());
        let fingerprint: [u8; 32] = hash.finalize().into();
        let previous = self
            .continuations
            .0
            .lock()
            .map_err(|_| Status::Stale)?
            .remove(req.request_id);
        let skip = match req.cursor {
            None => 0,
            Some(cursor) => {
                previous
                    .filter(|p| p.id == cursor && p.fingerprint == fingerprint)
                    .ok_or(Status::Stale)?
                    .skip
            }
        };
        // Core deliberately binds tickets to one borrowed Editor. Resume by
        // replaying the authenticated chain, never by accepting a provider cursor
        // from the renderer. Only a single page is resident between advances.
        let mut seen = BTreeSet::new();
        #[cfg(test)]
        let provider_start = std::time::Instant::now();
        let mut page = editor.run(ticket, cancel);
        #[cfg(test)]
        if std::env::var("EDITOR_UI_MODE").as_deref() == Ok("editor-off") {
            eprintln!("AB provider={} epoch={initial_generation} elapsed_us={} cancelled={}",payload["action"]["op"].as_str().unwrap_or("-"),provider_start.elapsed().as_micros(),cancel.cancelled());
        }
        for _ in 0..skip {
            editor.revalidate(&page, cancel)?;
            ticket = page.next.take().ok_or(Status::Stale)?;
            if !seen.insert(ticket.request().cursor.clone()) {
                return Err(Status::Error);
            }
            drop(page);
            page = editor.run(ticket, cancel);
        }
        editor.revalidate(&page, cancel)?;
        // Format is one transaction. Never combine alternatives, accept a
        // prefix of a patch, or promote a limited result to complete.
        if format
            && (page.next.is_some()
                || !matches!(page.items.as_slice(), [] | [Entry::Format { .. }])
                || (!page.complete && page.reason.as_deref().is_none_or(|s| s.trim().is_empty())))
        {
            return Err(Status::Error);
        }
        let mut items = Vec::with_capacity(page.items.len());
        for entry in std::mem::take(&mut page.items) {
            if cancel.cancelled() {
                return Err(Status::Cancelled);
            }
            items.push(self.entry(entry, &key, &coords, display_path)?);
        }
        editor.revalidate(&page, cancel)?;
        let next = if let Some(t) = page.next {
            if seen.contains(&t.request().cursor) {
                return Err(Status::Error);
            }
            let id = super::nonce().to_string();
            let mut entries = self.continuations.0.lock().map_err(|_| Status::Stale)?;
            if cancel.cancelled() {
                return Err(Status::Cancelled);
            }
            entries.insert(
                req.request_id.to_owned(),
                Resume {
                    id: id.clone(),
                    fingerprint,
                    skip: skip + 1,
                },
            );
            Some(id)
        } else {
            None
        };
        Ok(
            json!({"requestId":req.request_id,"docId":req.doc_id,"bufferVersion":req.buffer_version,
            "items":items,"nextCursor":next,"complete":page.complete,"reason":page.reason}),
        )
    }
}

use serde::Deserialize;
#[cfg(test)]
mod format_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn positions_match_editor_without_losing_bom_or_utf16() {
        let coords = Coordinates::new("\u{feff}a🧭\r\nb\rc", "a🧭\nb\nc").unwrap();
        for (line, character) in [(0, 0), (0, 3), (1, 0), (2, 1)] {
            let p = Position { line, character };
            assert_eq!(
                coords
                    .project(coords.project(p, true).unwrap(), false)
                    .unwrap(),
                p
            );
        }
        assert!(Coordinates::new("abc", "abd").is_err());
    }
}
