use super::{
    host::{BrowserHost, NativeBounds},
    model::Tab,
};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State, Url};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct LocalPreview {
    pub(super) entry: PathBuf,
    root: PathBuf,
    single_file: bool,
    pub(super) url: Url,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) enum PreviewNavigation {
    InPlace,
    Web,
    Deny,
}

#[cfg(windows)]
// 原生导航回调只提供 URL。普通链接才会转交，其他跨协议导航由宿主拦截。
pub(super) const LINK_SCRIPT: &str = r#"(() => {
    if (location.protocol !== 'file:') return;
    let clickResult = null;
    function report(details) {
        if (clickResult) Object.assign(clickResult, details);
        else window.chrome.webview.postMessage(JSON.stringify(details));
    }
    Object.defineProperty(window, '__aawClickLocalPreview', {
        value(element) {
            const previous = clickResult;
            clickResult = {};
            try {
                element.click();
                return clickResult;
            } finally {
                clickResult = previous;
            }
        }
    });
    function openLink(event) {
        if (event.defaultPrevented || (!event.isTrusted && !clickResult)) return;
        const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
        if (!link?.hasAttribute('href') || !/^https?:/i.test(link.href)) return;
        event.preventDefault();
        report({type: 'local-preview-link', url: link.href});
    }
    // 在事件冒泡到 Tauri 的系统浏览器入口之前交给内嵌浏览器。
    document.addEventListener('click', openLink);
    document.addEventListener('auxclick', event => { if (event.button === 1) openLink(event); });
    window.addEventListener('submit', event => {
        if (event.defaultPrevented || !(event.target instanceof HTMLFormElement)) return;
        const action = event.submitter?.hasAttribute('formaction')
            ? event.submitter.formAction : event.target.action;
        if (!/^https?:/i.test(action)) return;
        event.preventDefault();
        report({type: 'local-preview-blocked', error: 'LOCAL_PREVIEW_FORM_UNSUPPORTED'});
    });
})();"#;

pub(super) fn is_local_path(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let mut parts = path.components();
        path.is_absolute()
            && matches!(parts.next(), Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            && parts.all(|part| !part.as_os_str().to_string_lossy().contains(':'))
    }
    #[cfg(not(windows))]
    path.is_absolute()
}

fn url_path(url: &Url) -> Option<PathBuf> {
    if url.scheme() != "file" || url.host_str().is_some() {
        return None;
    }
    let path = url.to_file_path().ok()?;
    is_local_path(&path).then_some(path)
}

fn within_root(path: &Path, root: &Path) -> bool {
    path.strip_prefix(root).is_ok_and(|relative| {
        !relative.as_os_str().is_empty()
            && relative
                .components()
                .all(|part| !part.as_os_str().to_string_lossy().starts_with('.'))
    })
}

impl LocalPreview {
    fn prepare(target: &str) -> Result<Self, String> {
        let input = if target
            .get(..5)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file:"))
        {
            Some(Url::parse(target).map_err(|_| "无效的本地文件地址")?)
        } else {
            None
        };
        let path = match &input {
            Some(url) => url_path(url).ok_or("只支持本机磁盘上的 HTML 文件")?,
            None => PathBuf::from(target),
        };
        if !is_local_path(&path) {
            return Err("只支持本机磁盘上的 HTML 文件".into());
        }
        let root = path
            .parent()
            .and_then(|parent| parent.canonicalize().ok())
            .filter(|root| is_local_path(root))
            .ok_or("找不到 HTML 文件所在目录")?;
        let entry = path.canonicalize().map_err(|_| "无法访问 HTML 文件")?;
        if !within_root(&entry, &root)
            || !entry
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("html"))
            || !entry.is_file()
        {
            return Err("无法打开 HTML 文件".into());
        }
        let mut url = Url::from_file_path(crate::panel_files::display_path(&entry))
            .map_err(|_| "无效的本地文件地址")?;
        if let Some(input) = input {
            url.set_query(input.query());
            url.set_fragment(input.fragment());
        }
        Ok(Self {
            entry,
            root,
            single_file: false,
            url,
        })
    }

    #[cfg(windows)]
    pub(super) fn prepare_agent(target: &str, roots: &[PathBuf]) -> Result<Self, String> {
        let mut preview = Self::prepare(target)?;
        preview.single_file = !roots.iter().any(|root| within_root(&preview.entry, root));
        Ok(preview)
    }

    #[cfg(windows)]
    pub(super) fn requires_file_selection(&self) -> bool {
        self.single_file
    }

    #[cfg(windows)]
    pub(super) fn matches_file(target: &str, chosen: &Path) -> bool {
        Self::prepare(target)
            .ok()
            .zip(chosen.canonicalize().ok())
            .is_some_and(|(preview, chosen)| preview.entry == chosen)
    }

    pub(super) fn allows(&self, url: &Url) -> bool {
        url_path(url)
            .and_then(|path| path.canonicalize().ok())
            .is_some_and(|path| {
                path.is_file()
                    && if self.single_file {
                        path == self.entry
                    } else {
                        within_root(&path, &self.root)
                    }
            })
    }

    pub(super) fn navigation(&self, url: &Url) -> PreviewNavigation {
        match url.scheme() {
            "http" | "https" => PreviewNavigation::Web,
            "about" => PreviewNavigation::InPlace,
            "file" if self.allows(url) => PreviewNavigation::InPlace,
            _ => PreviewNavigation::Deny,
        }
    }
}

#[tauri::command]
pub async fn browser_open_html_preview(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    path: String,
    bounds: NativeBounds,
) -> Result<Tab, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, state, session_id, path, bounds);
        Err("当前平台不支持受限的本地 HTML 预览".into())
    }
    #[cfg(windows)]
    {
        use super::host::{create_local_tab, navigate_user_tab_to, recover_tab_for};
        use super::model::TabLifecycle;

        let preview = tauri::async_runtime::spawn_blocking(move || LocalPreview::prepare(&path))
            .await
            .map_err(|error| error.to_string())??;
        let _opening = state.local_preview_opening.lock().await;
        let previous = state
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .spaces
            .get(&session_id)
            .and_then(|space| {
                space.tabs.values().find(|tab| {
                    matches!(tab.lifecycle, TabLifecycle::Ready | TabLifecycle::Crashed)
                        && tab
                            .local_preview
                            .as_ref()
                            .is_some_and(|local| local.entry == preview.entry)
                })
            })
            .map(|tab| (tab.tab_id.clone(), tab.lifecycle.clone()));
        if let Some((tab_id, lifecycle)) = previous {
            if lifecycle == TabLifecycle::Crashed {
                recover_tab_for(&app, &state, &session_id, &tab_id, bounds).await?;
            }
            return navigate_user_tab_to(&app, &state, &session_id, &tab_id, preview.url);
        }
        create_local_tab(
            &app,
            &state,
            &session_id,
            preview,
            bounds,
            super::model::PageSource::User,
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn project_preview_allows_assets_but_picker_grants_only_the_selected_html() {
        let fixture = tempfile::tempdir().unwrap();
        let project = fixture.path().join("project");
        let outside = fixture.path().join("outside");
        for folder in [&project, &outside] {
            std::fs::create_dir(folder).unwrap();
            std::fs::write(folder.join("index.html"), "page").unwrap();
            std::fs::write(folder.join("style.css"), "body {}").unwrap();
        }
        let roots = [project.canonicalize().unwrap()];
        let from_project =
            LocalPreview::prepare_agent(project.join("index.html").to_str().unwrap(), &roots)
                .unwrap();
        let picked =
            LocalPreview::prepare_agent(outside.join("index.html").to_str().unwrap(), &roots)
                .unwrap();
        assert!(!from_project.requires_file_selection());
        assert!(from_project.allows(&from_project.url.join("style.css").unwrap()));
        assert!(picked.requires_file_selection());
        assert!(picked.allows(&picked.url));
        assert!(!picked.allows(&picked.url.join("style.css").unwrap()));
        assert!(!LocalPreview::matches_file(
            picked.url.as_str(),
            &project.join("index.html")
        ));
        assert!(LocalPreview::matches_file(
            picked.url.as_str(),
            &outside.join("index.html")
        ));
    }

    #[test]
    fn local_html_urls_round_trip_and_assets_stay_in_the_preview_directory() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("site");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let entry = root.join("页面 #1.html");
        std::fs::write(&entry, "page").unwrap();
        std::fs::write(root.join("assets/style.css"), "body {}").unwrap();
        std::fs::write(root.join(".env"), "private").unwrap();
        std::fs::write(fixture.path().join("private.txt"), "private").unwrap();
        let preview = LocalPreview::prepare(entry.to_str().unwrap()).unwrap();
        assert_eq!(preview.url.scheme(), "file");
        assert!(preview.url.as_str().contains("%23"));
        assert_eq!(
            LocalPreview::prepare(preview.url.as_str()).unwrap(),
            preview
        );
        assert!(preview.allows(&preview.url.join("assets/style.css").unwrap()));
        assert!(!preview.allows(&preview.url.join("../private.txt").unwrap()));
        assert!(!preview.allows(&preview.url.join("./.env").unwrap()));
        assert!(!preview.allows(&Url::parse("file://server/share/index.html").unwrap()));
        assert_eq!(
            preview.navigation(&Url::parse("https://example.test/").unwrap()),
            PreviewNavigation::Web,
        );
        assert_eq!(preview.navigation(&preview.url), PreviewNavigation::InPlace);
        assert_eq!(
            preview.navigation(&preview.url.join("../private.txt").unwrap()),
            PreviewNavigation::Deny,
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(fixture.path().join("private.txt"), root.join("alias.txt"))
                .unwrap();
            assert!(!preview.allows(&preview.url.join("alias.txt").unwrap()));
        }
    }
}
