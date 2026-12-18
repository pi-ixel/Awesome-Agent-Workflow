use super::{Deserialize, Serialize, checked, resolve};
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub offset: u32,
    pub search: String,
    pub path: String,
    pub branch: String,
    pub author: String,
    pub since: String,
}
#[derive(Serialize)]
pub struct Row {
    pub hash: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    pub time: i64,
    pub refs: String,
}
#[derive(Default, Serialize)]
pub struct Page {
    pub rows: Vec<Row>,
    pub more: bool,
}
#[tauri::command]
pub async fn panel_git_history(project: String, query: Query) -> Result<Page, String> {
    let (root, _) = resolve(&project).await?.ok_or("非 Git 仓库")?;
    let skip = format!("--skip={}", query.offset);
    let grep = format!("--grep={}", query.search);
    let mut args = vec![
        "log",
        "--topo-order",
        "--max-count=201",
        &skip,
        "--decorate=short",
        "--format=%H%x00%P%x00%s%x00%an%x00%ct%x00%D",
    ];
    let author = format!("--author={}", query.author);
    let since = format!("--since={}", query.since);
    args.extend(["--fixed-strings", "-i"]);
    if !query.author.is_empty() {
        args.push(&author)
    }
    if !query.since.is_empty() {
        args.push(&since)
    }
    if !query.search.is_empty() {
        args.push(&grep)
    }
    if query.branch.is_empty() {
        args.push("--all")
    } else {
        if query.branch.starts_with('-')
            || query.branch.contains("..")
            || query.branch.contains(':')
        {
            return Err("分支无效".into());
        }
        if (4..=64).contains(&query.branch.len())
            && query.branch.bytes().all(|c| c.is_ascii_hexdigit())
        {
            args.push("--no-walk");
        }
        args.push(&query.branch)
    }
    args.push("--");
    if !query.path.is_empty() {
        super::safe_relative(&query.path)?;
        args.push(&query.path)
    }
    let out = checked(&root, &args).await?;
    if out.truncated {
        return Err("提交记录过长".into());
    }
    let mut rows = Vec::new();
    for line in out.text.lines() {
        let mut fields = line.split('\0');
        let hash = fields.next().ok_or("提交缺少哈希")?.to_owned();
        let parents = fields
            .next()
            .ok_or("提交缺少父节点")?
            .split_whitespace()
            .map(String::from)
            .collect();
        let subject = fields.next().ok_or("提交缺少标题")?.to_owned();
        let author = fields.next().ok_or("提交缺少作者")?.to_owned();
        let time = fields
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or("提交缺少时间")?;
        let refs = fields.next().unwrap_or_default().to_owned();
        rows.push(Row {
            hash,
            parents,
            subject,
            author,
            time,
            refs,
        });
    }
    let more = rows.len() > 200;
    rows.truncate(200);
    Ok(Page { rows, more })
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Inspect {
    Detail {
        hash: String,
    },
    Blame {
        path: String,
        hash: String,
    },
    Compare {
        base: String,
        target: Option<String>,
        path: String,
    },
}
fn oid(s: &str) -> Result<&str, String> {
    if matches!(s.len(), 40 | 64) && s.bytes().all(|v| v.is_ascii_hexdigit()) {
        Ok(s)
    } else {
        Err("提交哈希无效".into())
    }
}
#[tauri::command]
pub async fn panel_git_inspect(project: String, request: Inspect) -> Result<String, String> {
    let (root, _) = resolve(&project).await?.ok_or("非 Git 仓库")?;
    let args = match &request {
        Inspect::Detail { hash } => vec![
            "show",
            "--no-ext-diff",
            "--no-textconv",
            "--format=%B",
            "--name-only",
            "--first-parent",
            "--no-renames",
            oid(hash)?,
            "--",
        ],
        Inspect::Blame { hash, path } => {
            super::safe_relative(path)?;
            let mut args = vec!["blame", "--line-porcelain", "--no-textconv"];
            if !hash.is_empty() {
                args.push(oid(hash)?);
            }
            args.extend(["--", path.as_str()]);
            args
        }
        Inspect::Compare { base, target, path } => {
            let mut args = vec![
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                oid(base)?,
            ];
            if let Some(hash) = target {
                args.push(oid(hash)?)
            }
            args.push("--");
            if !path.is_empty() {
                super::safe_relative(path)?;
                args.push(path)
            }
            args
        }
    };
    let out = checked(&root, &args).await?;
    if out.truncated {
        return Err("内容过长，请缩小文件范围".into());
    }
    Ok(out.text)
}
