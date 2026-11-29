//! 工具契约与宿主能力之间的转发。调用身份由页面令牌或受管进程提供。

mod legacy;

use super::{caps, manifest::ToolManifest, ToolSession, ToolsHost, CONTRACT_GENERATION};
use std::path::Path;
use tauri::{http::Response, AppHandle};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Binding(u32);

impl Binding {
    // 未声明的既有包固定使用这一代，宿主升级时不随“当前版本”漂移。
    pub(super) const DEFAULT: Self = Self(3);

    pub(super) fn resolve(manifest: &ToolManifest) -> Result<Self, String> {
        let legacy = manifest.preload.is_some();
        let binding = manifest.bridge_contract.map(Self).unwrap_or(if legacy {
            Self(1)
        } else {
            Self::DEFAULT
        });
        if !(1..=CONTRACT_GENERATION).contains(&binding.0) {
            return Err(format!("宿主不支持第 {} 代工具桥接。", binding.0));
        }
        if legacy && (binding.0 != 1 || manifest.runtime.is_some() || manifest.build.is_some()) {
            return Err("旧 preload 只支持第 1 代页面桥接。".into());
        }
        Ok(binding)
    }

    pub(super) fn page_script(self, manifest: &ToolManifest, dir: &Path) -> Result<String, String> {
        match (self, manifest.preload.as_deref()) {
            (Self(1), Some(entry)) => legacy::script(dir, &manifest.id, entry),
            _ => Ok(String::new()),
        }
    }

    pub(super) fn call(
        self,
        host: &ToolsHost,
        app: &AppHandle,
        tool_id: &str,
        session: Option<&ToolSession>,
        operation: &str,
        body: &[u8],
    ) -> Response<Vec<u8>> {
        match self {
            // 三代已知能力的调用参数与结果相同。旧 preload 的差异由页面适配还原。
            Self(1..=3) => caps::dispatch(host, Some(app), tool_id, session, operation, body),
            _ => super::protocol::empty(400),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_undeclared_packages_independently_of_the_host_version() {
        let mut manifest = ToolManifest::default();
        assert_eq!(Binding::resolve(&manifest), Ok(Binding(3)));
        manifest.preload = Some("preload.js".into());
        assert_eq!(Binding::resolve(&manifest), Ok(Binding(1)));
        manifest.bridge_contract = Some(2);
        assert!(Binding::resolve(&manifest).is_err());
        manifest.preload = None;
        assert_eq!(Binding::resolve(&manifest), Ok(Binding(2)));
    }
}
