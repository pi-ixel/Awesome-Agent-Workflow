//! 项目路径的比较。记录里保存路径原样；判断「是不是同一个目录」一律走这里。
//! 规则与 Desktop 的 `pathKey`（`src/shared/panelPaths.ts`）一致。

/// 只用于比较的写法：统一斜杠；Windows 盘符与 UNC 路径忽略大小写。
/// 不能当作真实路径使用。
fn comparison_key(path: &str) -> String {
    let value = path.replace('\\', "/");
    let root = if value.starts_with("//") {
        "//"
    } else if value.starts_with('/') {
        "/"
    } else {
        ""
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in value[root.len()..].split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| !last.ends_with(':')) {
                    parts.pop();
                }
            }
            _ => parts.push(part),
        }
    }
    let key = format!("{root}{}", parts.join("/"));
    // 远程项目与项目编号区分大小写。
    if key.starts_with("//aaw-remote/") || key.starts_with("//aaw-project/") {
        return key;
    }
    let bytes = key.as_bytes();
    let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if drive || root == "//" { key.to_lowercase() } else { key }
}

/// 两个写法指的是不是同一个项目目录。
pub fn same_project(left: &str, right: &str) -> bool {
    left == right || comparison_key(left) == comparison_key(right)
}

#[cfg(test)]
mod tests {
    use super::same_project;

    #[test]
    fn windows_paths_ignore_case_and_slashes() {
        assert!(same_project(r"D:\Dev\MyApp", "d:/dev/myapp"));
        assert!(same_project(r"D:\Dev\MyApp\", "D:/Dev/./MyApp"));
        assert!(same_project(r"\\Server\Share\App", "//server/share/app"));
        assert!(!same_project(r"D:\Dev\MyApp", "d:/dev/myapp2"));
    }

    #[test]
    fn posix_remote_and_project_references_keep_case() {
        assert!(!same_project("/home/App", "/home/app"));
        assert!(!same_project("//aaw-remote/rp_1/home/App", "//aaw-remote/rp_1/home/app"));
        assert!(!same_project("//aaw-project/id/D%3A%2FApp", "//aaw-project/id/d%3a%2fapp"));
    }
}
