//! 兼容旧包随附的纯 JS CommonJS 模块。模块只从当前工具包解析。

use crate::tools::{limits::LIMITS, protocol};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, VecDeque},
    path::{Component, Path, PathBuf},
    sync::LazyLock,
};

static REQUIRE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\brequire\s*\(\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*\)"#).unwrap()
});

fn relative(path: &Path) -> Option<String> {
    let mut safe = PathBuf::new();
    for part in path.components() {
        match part {
            Component::Normal(name) => safe.push(name),
            Component::CurDir => {}
            Component::ParentDir if safe.pop() => {}
            _ => return None,
        }
    }
    let name = safe.to_str()?.replace('\\', "/");
    (!name.is_empty() && !name.contains([':', '%'])).then_some(name)
}

fn read(root: &Path, name: &str) -> Option<String> {
    let file = protocol::resolve_file(root, name)?;
    let source = protocol::read_capped(&file)?;
    String::from_utf8(source).ok()
}

fn resolve_path(root: &Path, path: &Path) -> Option<String> {
    let name = relative(path)?;
    let mut candidates = vec![
        name.clone(),
        format!("{name}.js"),
        format!("{name}.cjs"),
        format!("{name}.json"),
    ];
    if let Some(main) = read(root, &format!("{name}/package.json"))
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|package| package.get("main")?.as_str().map(str::to_owned))
        .and_then(|main| relative(&path.join(main)))
    {
        candidates.extend([
            main.clone(),
            format!("{main}.js"),
            format!("{main}.cjs"),
            format!("{main}/index.js"),
        ]);
    }
    candidates.extend([format!("{name}/index.js"), format!("{name}/index.cjs")]);
    candidates.into_iter().find(|name| {
        (name.ends_with(".js") || name.ends_with(".cjs") || name.ends_with(".json"))
            && protocol::resolve_file(root, name).is_some()
    })
}

fn resolve_import(root: &Path, importer: &str, dependency: &str) -> Option<String> {
    if dependency.starts_with(['/', '\\']) || dependency.contains([':', '%', '\\']) {
        return None;
    }
    let parent = Path::new(importer).parent()?;
    if dependency.starts_with("./") || dependency.starts_with("../") {
        return resolve_path(root, &parent.join(dependency));
    }
    if !dependency
        .split('/')
        .all(|part| !part.is_empty() && part != "." && part != "..")
    {
        return None;
    }
    parent
        .ancestors()
        .find_map(|dir| resolve_path(root, &dir.join("node_modules").join(dependency)))
}

pub(super) fn script(root: &Path, tool_id: &str, entry: &str) -> Result<String, String> {
    let entry = relative(Path::new(entry))
        .filter(|name| {
            (name.ends_with(".js") || name.ends_with(".cjs"))
                && name.as_str() == entry.trim_start_matches("./")
        })
        .ok_or("旧 preload 入口必须是工具包内的相对 JS 路径。")?;
    let mut pending = VecDeque::from([entry.clone()]);
    let mut modules = BTreeMap::new();
    let mut total_bytes = 0u64;
    while let Some(name) = pending.pop_front() {
        if modules.contains_key(&name) {
            continue;
        }
        let content = read(root, &name).ok_or_else(|| format!("找不到旧工具模块：{name}。"))?;
        total_bytes += content.len() as u64;
        if total_bytes > LIMITS.response_bytes || modules.len() >= 512 {
            return Err("旧工具的 JavaScript 依赖超过兼容桥接的加载上限。".into());
        }
        let (content, imports) = if name.ends_with(".json") {
            let value: Value = serde_json::from_str(&content)
                .map_err(|error| format!("旧工具的 {name} 不是有效的 JSON：{error}"))?;
            (
                format!("module.exports = JSON.parse({});", json!(value.to_string())),
                BTreeMap::new(),
            )
        } else {
            let mut imports = BTreeMap::new();
            for captures in REQUIRE.captures_iter(&content) {
                let dependency = captures
                    .get(1)
                    .or_else(|| captures.get(2))
                    .unwrap()
                    .as_str();
                let target = resolve_import(root, &name, dependency).ok_or_else(|| {
                    format!("旧工具模块 {name} 的依赖 {dependency} 无法在工具包内加载。兼容桥接支持随包分发的纯 JavaScript 依赖。")
                })?;
                if imports
                    .insert(dependency.to_string(), target.clone())
                    .is_none()
                {
                    pending.push_back(target);
                }
            }
            (content, imports)
        };
        modules.insert(name, (content, imports));
    }
    let modules = modules.into_iter().map(|(name, (source, imports))| {
        format!("[{}, {}, function(require, module, exports, aawBridge, __filename, __dirname) {{\n{}\n}}]", json!(name), json!(imports), source)
    }).collect::<Vec<_>>().join(",\n");
    Ok(format!(
        r#"
;(function(id, entry, packages) {{
  if (window !== window.top) return;
  if (!((location.protocol === "aaw-tool:" && location.hostname === id)
        || location.hostname === "aaw-tool." + id)) return;
  const registered = new Map(packages.map(([name, imports, run]) => [name, {{ imports, run }}]));
  const cache = new Map();
  const bridge = Object.freeze({{
    expose(name, methods) {{
      if (typeof name !== "string" || !methods || typeof methods !== "object" || name in window) return;
      const proxy = Object.fromEntries(Object.entries(methods).map(([key, member]) => [
        key, typeof member === "function" ? (...args) => {{
          const result = member.apply(methods, structuredClone(args));
          return result instanceof Promise ? result.then(value => structuredClone(value)) : structuredClone(result);
        }} : structuredClone(member)
      ]));
      Object.defineProperty(window, name, {{ value: Object.freeze(proxy), enumerable: true }});
    }}
  }});
  function load(name) {{
    if (cache.has(name)) return cache.get(name).exports;
    const module = {{ exports: {{}} }};
    cache.set(name, module);
    const {{ imports, run }} = registered.get(name);
    const require = (dependency) => {{
      if (!Object.hasOwn(imports, dependency)) throw new Error("旧工具依赖不可用：" + dependency);
      return load(imports[dependency]);
    }};
    try {{
      run(require, module, module.exports, bridge, name, name.slice(0, Math.max(0, name.lastIndexOf("/"))));
    }} catch (error) {{
      cache.delete(name);
      throw error;
    }}
    return module.exports;
  }}
  load(entry);
}})({id}, {entry_json}, [{modules}]);
"#,
        id = json!(tool_id),
        entry_json = json!(entry)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn prepares_only_dependencies_of_the_legacy_entry() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::create_dir_all(dir.join("node_modules/example")).unwrap();
        fs::write(
            dir.join("preload.js"),
            "require('example'); require('example/package.json');",
        )
        .unwrap();
        fs::write(
            dir.join("node_modules/example/package.json"),
            r#"{"main":"main.cjs"}"#,
        )
        .unwrap();
        fs::write(
            dir.join("node_modules/example/main.cjs"),
            "module.exports = 42;",
        )
        .unwrap();
        fs::write(dir.join("unused.js"), "throw new Error('unused sentinel');").unwrap();
        let generated = script(dir, "example", "preload.js").unwrap();
        assert!(generated.contains("module.exports = 42"));
        assert!(!generated.contains("unused sentinel"));
        fs::write(dir.join("preload.js"), "require('node:fs');").unwrap();
        assert!(script(dir, "example", "preload.js")
            .unwrap_err()
            .contains("node:fs"));
    }
}
