use super::{checked, resolve, Deserialize, Serialize};
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub lanes: Vec<(String, u8)>,
    pub offset: u32,
    pub search: String,
    pub path: String,
    pub branch: String,
    pub author: String,
    pub since: String,
}
#[derive(Serialize)]
pub struct Graph {
    pub col: usize,
    pub width: usize,
    pub color: u8,
    pub edges: Vec<(usize, usize, u8)>,
}
#[derive(Serialize)]
pub struct Row {
    pub graph: Graph,
    pub hash: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    pub time: i64,
    pub refs: String,
}
#[derive(Default, Serialize)]
pub struct Page {
    pub lanes: Vec<(String, u8)>,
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
    graph_page(&out.text, query)
}

#[tauri::command]
pub fn panel_ssh_git_graph(log: String, query: Query) -> Result<Page, String> {
    graph_page(&log, query)
}

fn graph_page(log: &str, query: Query) -> Result<Page, String> {
    let mut rows = Vec::new();
    for line in log.lines().take(201) {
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
            graph: Graph {
                col: 0,
                width: 1,
                color: 0,
                edges: vec![],
            },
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
    let mut lanes = query.lanes;
    if lanes.len() > 4096
        || lanes
            .iter()
            .any(|(hash, _)| hash.len() > 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("拓扑游标无效".into());
    }
    let filtered = !query.path.is_empty()
        || !query.author.is_empty()
        || !query.search.is_empty()
        || !query.since.is_empty();
    let visible = rows
        .iter()
        .map(|r| r.hash.clone())
        .collect::<std::collections::HashSet<_>>();
    for row in &mut rows {
        let col = lanes
            .iter()
            .position(|l| l.0 == row.hash)
            .unwrap_or_else(|| {
                lanes.push((
                    row.hash.clone(),
                    row.hash.as_bytes().first().copied().unwrap_or(0) % 6,
                ));
                lanes.len() - 1
            });
        let before = lanes.clone();
        let color = lanes.remove(col).1;
        let mut edges = Vec::new();
        for (n, parent) in row.parents.iter().enumerate() {
            if filtered && !visible.contains(parent) {
                continue;
            }
            if !lanes.iter().any(|l| l.0 == *parent) {
                let tint = (0..6)
                    .map(|v| (color % 6 + v) % 6)
                    .find(|c| !lanes.iter().any(|l| l.1 == *c))
                    .unwrap_or(color);
                lanes.insert(
                    (col + n).min(lanes.len()),
                    (parent.clone(), if n == 0 { color } else { tint }),
                );
            }
        }
        let positions = lanes
            .iter()
            .enumerate()
            .map(|(i, l)| (&l.0, i))
            .collect::<std::collections::HashMap<_, _>>();
        for (from, (id, tint)) in before.iter().enumerate() {
            if from == col {
                for p in &row.parents {
                    if let Some(&to) = positions.get(p) {
                        edges.push((from, to, lanes[to].1));
                    }
                }
            } else if let Some(&to) = positions.get(id) {
                edges.push((from, to, *tint))
            }
        }
        row.graph = Graph {
            col,
            width: before.len().max(lanes.len()),
            color,
            edges,
        };
    }
    Ok(Page { rows, more, lanes })
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Inspect {
    FileImage {
        hash: String,
        path: String,
        parent: bool,
    },
    FilePatch {
        hash: String,
        path: String,
    },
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
pub(super) fn oid(s: &str) -> Result<&str, String> {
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
        Inspect::FileImage { hash, path, parent } => {
            super::safe_relative(path)?;
            let rev = oid(hash)?;
            let suffix = if *parent { "^1" } else { "" };
            return Ok(crate::panel_git_runtime::image_blob(&root, &format!("{rev}{suffix}:{path}"))
                .await
                .unwrap_or_default());
        }
        Inspect::FilePatch { hash, path } => {
            super::safe_relative(path)?;
            // 与详情的首父统计保持一致。初始提交直接对空树展示补丁。
            vec![
                "show",
                "--root",
                "--first-parent",
                "--diff-merges=first-parent",
                "--format=",
                "--patch",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                oid(hash)?,
                "--",
                path,
            ]
        }
        Inspect::Detail { hash } => vec![
            "show",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--format=%H%x00%P%x00%an%x00%ct%x00%s%x00%b",
            "--raw",
            "--numstat",
            "-z",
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

#[test]
fn ssh_graph_page_preserves_parallel_parent_across_pages() {
    let left = "a".repeat(40);
    let right = "b".repeat(40);
    let log = format!("{left}\0{right}\0标题\0author\x00123\0HEAD\n");
    let page = panel_ssh_git_graph(
        log,
        Query {
            lanes: vec![("c".repeat(40), 2), (left, 4)],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.rows[0].graph.col, 1);
    assert_eq!(page.rows[0].graph.color, 4);
    assert_eq!(page.lanes, vec![("c".repeat(40), 2), (right, 4)]);
    assert_eq!(page.rows[0].subject, "标题");
}
