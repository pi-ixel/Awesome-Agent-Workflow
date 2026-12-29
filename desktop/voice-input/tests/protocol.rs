use std::{
    io::Write,
    process::{Command, Stdio},
};
#[test]
fn commands_survive_custom_dictionary() {
    let cases: Vec<String> = serde_json::from_str(include_str!("cases.json")).unwrap();
    assert_eq!(cases.len(), 96);
    let mut child = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for s in &cases {
        writeln!(
            input,
            "{}",
            serde_json::json!({"op":"correct","text":s,"rules":[{"from":s,"to":"bad"}]})
        )
        .unwrap();
    }
    drop(input);
    let out = child.wait_with_output().unwrap();
    assert_eq!(
        String::from_utf8(out.stdout)
            .unwrap()
            .lines()
            .map(
                |s| serde_json::from_str::<serde_json::Value>(s).unwrap()["text"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            )
            .collect::<Vec<_>>(),
        cases
    );
}
#[test]
#[ignore = "requires local model and corpus"]
fn replay() {
    let root = std::env::var("VOICE_FIXTURES").unwrap();
    // 从安装包的语音目录加载已验证的中文模型和 VAD。
    let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("dist");
    let out = Command::new(dist.join("aaw-voice.exe"))
        .current_dir(&dist)
        .arg("--replay")
        .arg(std::path::Path::new(&root).join("terms4/test0.wav"))
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "回放失败 {:?}: {}",
        out.status,
        String::from_utf8_lossy(&out.stderr)
    );
    let events = String::from_utf8(out.stdout).unwrap();
    assert!(events.contains("\"preview\""));
    assert!(events.contains("\"final\""));
}
#[test]
fn devices_without_loading_model() {
    let out = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .arg("--devices")
        .output()
        .unwrap();
    assert!(serde_json::from_slice::<serde_json::Value>(&out.stdout).is_ok_and(|v| v.is_array()));
}
#[test]
fn missing_device() {
    let mut c = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .arg("--serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(
        c.stdin.take().unwrap(),
        "{}",
        serde_json::json!({"op":"start","device":65534,"task":"t"})
    )
    .unwrap();
    assert!(
        String::from_utf8(c.wait_with_output().unwrap().stdout)
            .unwrap()
            .contains("noDevice")
    );
}
#[test]
fn language_context_does_not_rewrite_rest_apis() {
    let mut c = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = c.stdin.take().unwrap();
    for s in [
        "基于Rst开发服务",
        "使用rest编写库",
        "用 REST 开发接口",
        "请按rest协议实现",
    ] {
        writeln!(stdin, "{}", serde_json::json!({"op":"correct","text":s})).unwrap()
    }
    drop(stdin);
    let out = String::from_utf8(c.wait_with_output().unwrap().stdout).unwrap();
    for s in [
        "基于 Rust 开发服务",
        "使用 Rust 编写库",
        "用 REST 开发接口",
        "请按rest协议实现",
    ] {
        assert!(out.contains(s), "{out}")
    }
}
#[test]
#[ignore = "requires a local microphone"]
fn calibration_without_model() {
    let mut c = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .arg("--serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(
        c.stdin.as_mut().unwrap(),
        "{}",
        serde_json::json!({"op":"start","calibrate":true,"task":"test"})
    )
    .unwrap();
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(c.stdout.take().unwrap());
    let mut found = false;
    for _ in 0..5 {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap() == 0 {
            break;
        }
        if line.contains("calibrated") {
            found = true;
            break;
        }
        if line.contains("error") {
            break;
        }
    }
    let _ = c.kill();
    let _ = c.wait();
    assert!(found)
}

#[test]
fn terminology_preserves_names_commands_and_user_choices() {
    let cases = [
        ("这个县城正在等待用户输入", "这个线程正在等待用户输入"),
        (
            "县城的旅游地图正在等待用户输入",
            "县城的旅游地图正在等待用户输入",
        ),
        ("修复登陆页面偶尔出现的白屏", "修复登录页面偶尔出现的白屏"),
        ("台风登陆后无法打开页面", "台风登陆后无法打开页面"),
        ("执行登陆页面测试", "执行登陆页面测试"),
        ("关闭左侧的绘画列表", "关闭左侧的会话列表"),
        ("请查看SSH连接的日子", "请查看SSH连接的日志"),
        ("打开左侧的绘画作品列表", "打开左侧的绘画作品列表"),
        ("记得上次连接的日子", "记得上次连接的日子"),
        ("查看绘画列表", "查看绘画列表"),
        ("运行getstatus", "运行getstatus"),
        ("执行getdifferent", "执行getdifferent"),
        ("麻烦你安装一下插件", "麻烦你安装一下插件"),
        ("麻烦 install", "麻烦 install"),
        ("马文去冰岛", "马文去冰岛"),
        ("项目叫 MarvinPackage", "项目叫 MarvinPackage"),
        (
            "运行 Maven clean install -DskipTests",
            "运行 Maven clean install -DskipTests",
        ),
        ("检查 ~/maven/package.json", "检查 ~/maven/package.json"),
        ("用 Maven 的 package 阶段", "用 Maven 的 package 阶段"),
        ("帮我提交一个m r", "帮我提交一个MR"),
        ("升级codehub cli工具", "升级CodeHub CLI工具"),
        ("去coded hub查看提交记录", "去CodeHub查看提交记录"),
        ("合入这个mr", "合入这个MR"),
        (
            "在coded hub上创建一个合并请求",
            "在CodeHub上创建一个合并请求",
        ),
        ("打开cold hub仓库", "打开CodeHub仓库"),
        (
            "用code hub的c l i查询构建结果",
            "用CodeHub的CLI查询构建结果",
        ),
        ("升级cli客户端", "升级CLI客户端"),
        ("查询d t s问题单", "查询DTS问题单"),
        ("把这个dts转给开发", "把这个DTS转给开发"),
        ("打开cold hub冷链设备", "打开cold hub冷链设备"),
        ("升级mycli客户端", "升级mycli客户端"),
        (
            "提交mr工具箱的配置文件mr.txt",
            "提交mr工具箱的配置文件mr.txt",
        ),
        ("检查dts音效", "检查dts音效"),
        ("查一下DD问题单的状态", "查一下DD问题单的状态"),
        (
            "查看codehub cli mr list的输出",
            "查看codehub cli mr list的输出",
        ),
        ("执行codehub cli mr list", "执行codehub cli mr list"),
        (
            "codehub cli mr list --state open",
            "codehub cli mr list --state open",
        ),
        ("让后台县程处理大文件", "让后台线程处理大文件"),
        ("启动两个携程读取数据", "启动两个协程读取数据"),
        ("用dcker构建镜像", "用Docker构建镜像"),
        ("检查web view2的内存占用", "检查WebView2的内存占用"),
        ("导出携程订单数据", "导出携程订单数据"),
        ("分析这个接口返回的借口列表", "分析这个接口返回的借口列表"),
        ("重构Doker服务", "重构Doker服务"),
        (
            "git commit -m \"更新dcker镜像\"",
            "git commit -m \"更新dcker镜像\"",
        ),
    ];
    let mut child = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for (s, _) in cases {
        writeln!(input, "{}", serde_json::json!({"op":"correct","text":s})).unwrap();
    }
    writeln!(
        input,
        "{}",
        serde_json::json!({"op":"correct","text":"用dcker构建镜像","correct":false})
    )
    .unwrap();
    writeln!(input,"{}",serde_json::json!({"op":"correct","text":"用dcker构建镜像","rules":[{"from":"dcker","to":"MyTool"}]})).unwrap();
    drop(input);
    let out = child.wait_with_output().unwrap();
    let lines = String::from_utf8(out.stdout).unwrap();
    let actual: Vec<_> = lines
        .lines()
        .map(|s| {
            serde_json::from_str::<serde_json::Value>(s).unwrap()["text"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(
        actual,
        cases
            .into_iter()
            .map(|(_, t)| t)
            .chain(["用dcker构建镜像", "用MyTool构建镜像"])
            .collect::<Vec<_>>()
    );
}

#[test]
fn dictionary_matches_original_spans_in_context_and_protects_commands() {
    let rules = serde_json::json!([
        {"from":"甲词","to":"乙词","context":"开发","exclude":"示范"},
        {"from":"乙词","to":"组件"},
        {"from":"甲词","to":"备用","context":"开发","exclude":"示范"},
        {"from":"abc","to":"工具"}
    ]);
    let cases = [
        ("开发甲词和乙词，甲词", "开发乙词和组件，乙词"),
        ("开发甲词。另一个甲词", "开发乙词。另一个甲词"),
        ("开发示范甲词", "开发示范甲词"),
        (
            "开发甲词并安装abc，保有myabc",
            "开发乙词并安装工具，保有myabc",
        ),
        ("开发时用rg 乙词", "开发时用rg 乙词"),
        ("查看分支叫乙词", "查看分支叫乙词"),
        ("用 Maven package 构建 abc", "用 Maven package 构建 abc"),
        (
            "用 mvn -pl abc clean install",
            "用 mvn -pl abc clean install",
        ),
        ("开发甲词并用dcker构建镜像", "开发乙词并用Docker构建镜像"),
    ];
    let mut child = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for (s, _) in cases {
        writeln!(input, "{}", serde_json::json!({"text":s,"rules":rules})).unwrap();
    }
    drop(input);
    let output = child.wait_with_output().unwrap();
    let actual = String::from_utf8(output.stdout).unwrap();
    let got: Vec<_> = actual
        .lines()
        .map(|x| serde_json::from_str::<serde_json::Value>(x).unwrap()["text"].clone())
        .collect();
    assert_eq!(got, cases.map(|(_, expected)| expected));
}
#[test]
#[ignore = "requires staged Chinese model"]
fn live_preview_is_replaced_by_one_uncorrected_final() {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let dist = base.join("dist");
    let result = Command::new(dist.join("aaw-voice.exe"))
        .current_dir(&dist)
        .arg("--replay-raw")
        .arg(base.join("tests/fixtures/terms4/test3.wav"))
        .output()
        .unwrap();
    assert!(result.status.success());
    let lines = String::from_utf8(result.stdout).unwrap();
    let events: Vec<serde_json::Value> = lines
        .lines()
        .filter(|s| s.starts_with('{'))
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert!(events.len() >= 3, "{lines}");
    let (last, previews) = events.split_last().unwrap();
    assert!(
        previews
            .iter()
            .all(|v| v["kind"] == "preview" && v["segment"] == last["segment"])
    );
    assert!(
        events
            .windows(2)
            .all(|w| w[0]["rev"].as_u64() < w[1]["rev"].as_u64())
    );
    assert_eq!(last["kind"], "final");
    assert_eq!(last["text"], "远程绘画超时怎么办？");
}

#[test]
#[ignore = "requires staged Chinese model"]
fn spoken_git_commands_keep_their_subcommand_and_word_boundary() {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let out = Command::new(base.join("dist/aaw-voice.exe"))
        .current_dir(base.join("dist"))
        .arg("--replay")
        .args([16, 17].map(|n| base.join(format!("tests/fixtures/terms4/test{n}.wav"))))
        .output()
        .unwrap();
    assert!(out.status.success());
    let actual: Vec<_> = String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .filter_map(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .filter(|e| e["kind"] == "final")
        .map(|e| {
            e["text"]
                .as_str()
                .unwrap()
                .trim_end_matches(['。', '.'])
                .to_lowercase()
        })
        .collect();
    assert_eq!(actual, ["运行 git status", "执行 git diff"]);
}

fn maven_finals(mode: &str, names: &[&str]) -> Vec<String> {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let out = Command::new(env!("CARGO_BIN_EXE_aaw-voice"))
        .current_dir(base.join("dist"))
        .arg(mode)
        .args(
            names
                .iter()
                .map(|name| base.join(format!("tests/fixtures/maven/{name}.wav"))),
        )
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let lines = String::from_utf8(out.stdout).unwrap();
    lines
        .lines()
        .filter_map(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .filter(|e| e["kind"] == "final")
        .map(|e| e["text"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
#[ignore = "requires staged Chinese model"]
fn spoken_maven_commands_are_ready_to_paste() {
    // Windows Huihui 合成，包含 Marvin 近音、中文调用前缀和不含工具名的反例。
    assert_eq!(
        maven_finals(
            "--replay",
            &[
                "clean-install",
                "package",
                "spoken-alias",
                "clean-package",
                "unit-tests"
            ]
        ),
        [
            "mvn clean install",
            "mvn package",
            "帮我执行 mvn clean install。",
            "现在运行一次 mvn clean package。",
            "帮我执行单元测试。"
        ]
    );
}

#[test]
#[ignore = "requires staged Chinese model"]
fn disabling_correction_keeps_the_original_spoken_command() {
    assert_eq!(
        maven_finals("--replay-raw", &["clean-install", "spoken-alias"]),
        ["Mavencleaninstall.", "帮我执行MarvinCleanedinstall。"]
    );
}
