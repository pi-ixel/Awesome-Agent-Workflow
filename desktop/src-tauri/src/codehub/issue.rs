// 与前端和模拟 CLI 一致，行号必须是十进制正整数且能被 JavaScript 精确表示。
fn is_valid_line(value: &str) -> bool {
    let number = |s: &str| {
        if s.starts_with('0') || !s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        s.parse::<u64>().ok().filter(|&n| n < (1 << 53))
    };
    match value.split_once('-') {
        None => number(value).is_some(),
        Some((first, last)) => number(first).zip(number(last)).is_some_and(|(a, b)| a < b),
    }
}

// 只接受工作台组装的行级 Issue。不能把写入选项混入查询、追加覆盖参数或省略定位。
pub(super) fn validate<'a>(parts: impl Iterator<Item = &'a str>) -> Result<(), String> {
    let [
        iid,
        "-p",
        project,
        "--body",
        body,
        "--path",
        path,
        "--line",
        line,
        "--side",
        "old" | "new",
    ] = parts.collect::<Vec<_>>()[..]
    else {
        return Err("CodeHub 行级 Issue 参数无效。".into());
    };
    let positive =
        |s: &str| s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<u64>().is_ok_and(|n| n > 0);
    let relative = |s: &str| {
        !s.starts_with('-')
            && !s.contains(['\\', ':'])
            && !s.chars().any(char::is_control)
            && s.split('/').all(|p| !matches!(p.trim(), "" | "." | ".."))
    };
    if !positive(iid)
        || !is_valid_line(line)
        || !project.contains('/')
        || !relative(project)
        || !relative(path)
    {
        return Err("CodeHub 项目、请求编号或代码位置无效。".into());
    }
    // 保留 Markdown 列表，但不能让 CLI 把正文解释为另一个选项。
    if body.trim().is_empty()
        || body.contains('\0')
        || (body.starts_with('-') && !body.starts_with("- "))
        || body.encode_utf16().count() > 4096
    {
        return Err("Issue 内容为空、过长或以命令行选项开头。".into());
    }
    Ok(())
}

pub(super) fn is_create(args: &[String]) -> bool {
    matches!(args, [flag, _, area, verb, ..] if flag == "-H" && area == "review" && verb == "create")
}

// npm 的 .cmd 不能原样传递多行正文。只从已定位的官方包读取 bin，直接交给 Node。
#[cfg(windows)]
pub(super) fn npm_command(
    program: &str,
    args: &[String],
) -> Result<Option<tokio::process::Command>, String> {
    use crate::acp_process::{SpawnTarget, resolve_windows_program};
    use std::path::Path;
    let SpawnTarget::CmdScript { script, .. } = resolve_windows_program(program) else {
        return Ok(None);
    };
    const ERROR: &str = "无法通过此启动器安全提交 Issue，请使用标准 npm 版 CodeHub CLI。";
    let base = Path::new(&script).parent().ok_or(ERROR)?;
    let package = base.join("node_modules/@codehub/codehub-cli");
    if !package.is_dir() {
        // 非 npm 的自定义启动器只允许原有批处理校验能无损传递的短参数。
        if args
            .iter()
            .any(|s| s.contains(['\r', '\n', '"', '%', '!']) || s.ends_with('\\'))
            || args
                .iter()
                .map(|s| s.encode_utf16().count() + 3)
                .sum::<usize>()
                + script.encode_utf16().count()
                > 8000
        {
            return Err(ERROR.into());
        }
        return Ok(None);
    }
    let manifest = std::fs::read(package.join("package.json")).map_err(|_| ERROR)?;
    let json: serde_json::Value = serde_json::from_slice(&manifest).map_err(|_| ERROR)?;
    if json["name"] != "@codehub/codehub-cli" {
        return Err(ERROR.into());
    }
    let bin = &json["bin"];
    let entry = bin
        .as_str()
        .or_else(|| bin["codehub-cli"].as_str())
        .ok_or(ERROR)?;
    if !Path::new(entry).is_relative() {
        return Err(ERROR.into());
    }
    let path = package.join(entry).canonicalize().map_err(|_| ERROR)?;
    if !path.is_file() || !path.starts_with(package.canonicalize().map_err(|_| ERROR)?) {
        return Err(ERROR.into());
    }
    // Node 22 无法加载 Windows 扩展路径。校验归属后转成普通路径，并核对仍指向同一入口。
    let script = crate::panel_files::display_path(&path);
    if !Path::new(&script).is_absolute()
        || Path::new(&script).canonicalize().map_err(|_| ERROR)? != path
    {
        return Err(ERROR.into());
    }
    let node = base.join("node.exe");
    let mut cmd = tokio::process::Command::new(if node.is_file() {
        node
    } else {
        "node.exe".into()
    });
    cmd.arg(script).args(args).creation_flags(0x08000000);
    Ok(Some(cmd))
}

#[cfg(test)]
mod tests {
    use super::super::prepare;

    fn create() -> Vec<String> {
        [
            "-H",
            "open",
            "review",
            "create",
            "1832",
            "-p",
            "group/cloud/sdk",
            "--body",
            "- 处理 \"超时\"\r\n- 95% ! & | < > ^\n第二行",
            "--path",
            "src/示例 文件.ts",
            "--line",
            "41",
            "--side",
            "new",
        ]
        .into_iter()
        .map(String::from)
        .collect()
    }

    #[test]
    fn requires_a_single_complete_position_and_site() {
        let args = create();
        let mut expected = args.clone();
        expected.extend(["--format".into(), "json".into()]);
        assert!(super::is_create(&expected));
        assert!(!super::is_create(&["review".into(), "list".into()]));
        assert_eq!(prepare(args.clone()).unwrap(), expected);
        assert!(prepare(expected).is_err());
        assert!(prepare(args[2..].to_vec()).is_err());
        let mut old = args.clone();
        old[1] = "yellow".into();
        old[14] = "old".into();
        assert!(prepare(old).is_ok());
        for (i, bad) in [
            (1, "other"),
            (3, "reply"),
            (4, "0"),
            (5, "--project"),
            (6, "-p"),
            (6, "../sdk"),
            (7, "--severity"),
            (8, " \n"),
            (8, "--host"),
            (8, "x\0y"),
            (8, &"😀".repeat(2049)),
            (9, "--body"),
            (10, "/absolute"),
            (10, "dir/../x"),
            (10, "--host"),
            (11, "--discussion"),
            (12, "0"),
            (12, "--side"),
            (13, "--line"),
            (14, "left"),
        ] {
            let mut invalid = args.clone();
            invalid[i] = bad.into();
            assert!(prepare(invalid).is_err(), "未拒绝索引 {i} 处的非法参数");
        }
    }

    #[test]
    fn accepts_only_one_line_or_an_increasing_range() {
        let mut args = create();
        for side in ["new", "old"] {
            args[14] = side.into();
            for line in ["1", "9-10", "41-45"] {
                args[12] = line.into();
                assert_eq!(prepare(args.clone()).unwrap()[12], line);
            }
        }
        let mut extra = args.clone();
        extra.extend(["--line".into(), "42".into()]);
        assert!(prepare(extra).is_err());
        for bad in [
            "",
            "01",
            "+1",
            "-1",
            "0-2",
            "1-0",
            "3-3",
            "9-8",
            "10-9",
            "1-02",
            "1-+2",
            "1-",
            "1--2",
            "1-2-3",
            "1,2",
            "1-2.5",
            "1- 2",
            "1-2 --side new",
            "1-9007199254740992",
            "1-18446744073709551616",
        ] {
            args[12] = bad.into();
            assert!(prepare(args.clone()).is_err(), "未拒绝非法行号 {bad:?}");
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn npm_preserves_multiline_issue_arguments_and_rejects_an_external_entry() {
        use super::super::{execute, program_command};
        use std::fs;
        let dir = tempfile::Builder::new()
            .prefix("测试 CLI ")
            .tempdir()
            .unwrap();
        let shim = dir.path().join("codehub-cli.cmd");
        fs::write(&shim, "@exit /b 42").unwrap();
        let args = prepare(create()).unwrap();
        let build = || program_command(shim.to_str().unwrap(), &args);
        assert!(build().is_err());
        let pkg = dir.path().join("node_modules/@codehub/codehub-cli");
        fs::create_dir_all(&pkg).unwrap();
        let manifest = pkg.join("package.json");
        fs::write(
            &manifest,
            r#"{"name":"@codehub/codehub-cli","bin":{"codehub-cli":"./cli.cjs"}}"#,
        )
        .unwrap();
        fs::write(
            pkg.join("cli.cjs"),
            "console.log(JSON.stringify(process.argv.slice(2)))",
        )
        .unwrap();
        let cmd = build().unwrap();
        let script = cmd.as_std().get_args().next().unwrap();
        assert!(!script.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(
            fs::canonicalize(script).unwrap(),
            pkg.join("cli.cjs").canonicalize().unwrap()
        );
        let result = execute(cmd, None, Some(dir.path()), 10000).await;
        assert!(result.ok, "{}", result.stderr);
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&result.stdout).unwrap(),
            args
        );
        fs::write(
            &manifest,
            r#"{"name":"@codehub/codehub-cli","bin":"../../../codehub-cli.cmd"}"#,
        )
        .unwrap();
        assert!(build().is_err());
    }
}
