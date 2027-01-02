//! 命令行 `aaw`：让本机的其他程序把事情交给 AAW。
//!
//! 单独的控制台程序，不链接桌面程序：启动快，终端会等它结束，能看到报错和退出码。
use std::io::{self, Read};
use std::process::ExitCode;

#[path = "../command_path.rs"]
mod command_path;
#[path = "../instance_dir.rs"]
mod instance_dir;
#[path = "../task_triggers/mailbox.rs"]
mod mailbox;

const DATA_LIMIT: u64 = 1024 * 1024;

const HELP: &str = "\
让本机的 AAW 启动一次 Agent。

用法：
  aaw trigger <名称> [选项]

命令：
  trigger          触发一个自动任务

选项：
  -h, --help       显示帮助
  -V, --version    显示版本
";

const TRIGGER_HELP: &str = "\
触发一个自动任务。AAW 没打开时先存着，下次打开再处理。

用法：
  aaw trigger <名称> [选项]

参数：
  <名称>                 自动任务里填写的名称

选项：
  -t, --title <标题>     发生了什么，显示在运行记录里
  -d, --data <内容>      交给 Agent 的内容，文字或 JSON
  -f, --data-file <文件> 从文件读取内容，- 表示标准输入
  -h, --help             显示帮助

示例：
  aaw trigger build-failed --title \"主干构建失败\" --data-file build.log
  npm test 2>&1 | aaw trigger test-report --data-file -

退出码：
  0  已送出
  1  没有送出，例如没有启用这个名称的任务，或由 AAW 启动的 Agent 运行
  2  命令写得不对
";

#[derive(Debug, PartialEq)]
enum Command {
    Print(String),
    Trigger { name: String, title: Option<String>, content: Content },
    /// 安装和卸载程序用，不写进帮助。
    Path { is_listed: bool },
}

#[derive(Debug, PartialEq)]
enum Content {
    None,
    Text(String),
    File(String),
}

fn parse(args: &[String]) -> Result<Command, String> {
    let Some((command, rest)) = args.split_first() else {
        return Ok(Command::Print(HELP.into()));
    };
    match command.as_str() {
        "-h" | "--help" | "help" => Ok(Command::Print(HELP.into())),
        "-V" | "--version" => Ok(Command::Print(format!("aaw {}\n", env!("AAW_DESKTOP_VERSION")))),
        "trigger" => parse_trigger(rest),
        "path" if rest == ["add"] => Ok(Command::Path { is_listed: true }),
        "path" if rest == ["remove"] => Ok(Command::Path { is_listed: false }),
        other => Err(format!("不认识的命令 {other}")),
    }
}

fn parse_trigger(args: &[String]) -> Result<Command, String> {
    let (mut name, mut title, mut content) = (None, None, Content::None);
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let (option, inline) = match arg.split_once('=') {
            Some((option, value)) if option.starts_with("--") => (option, Some(value.to_owned())),
            _ => (arg.as_str(), None),
        };
        let mut value = || inline.clone().or_else(|| args.next().cloned()).ok_or(format!("{option} 后面缺少内容"));
        match option {
            "-h" | "--help" => return Ok(Command::Print(TRIGGER_HELP.into())),
            "-t" | "--title" => title = Some(value()?),
            "-d" | "--data" | "-f" | "--data-file" => {
                if content != Content::None {
                    return Err("--data 和 --data-file 只能用一个".into());
                }
                content = if matches!(option, "-d" | "--data") { Content::Text(value()?) } else { Content::File(value()?) };
            }
            _ if arg.starts_with('-') => return Err(format!("不认识的选项 {option}")),
            _ if name.is_some() => return Err(format!("多出来的参数 {arg}，内容里有空格时要加引号")),
            _ => name = Some(arg.clone()),
        }
    }
    let name = name.ok_or("缺少任务名称")?;
    if !mailbox::is_name(&name) {
        return Err(format!("名称“{name}”不对，只能用字母、数字、- 和 _"));
    }
    Ok(Command::Trigger { name, title, content })
}

fn read(content: Content) -> Result<String, String> {
    let mut bytes = vec![];
    match content {
        Content::None => {}
        Content::Text(text) => bytes = text.into_bytes(),
        Content::File(path) if path == "-" => {
            io::stdin().take(DATA_LIMIT + 1).read_to_end(&mut bytes).map_err(|error| format!("读取标准输入失败：{error}"))?;
        }
        Content::File(path) => {
            std::fs::File::open(&path)
                .and_then(|file| file.take(DATA_LIMIT + 1).read_to_end(&mut bytes))
                .map_err(|error| format!("读取 {path} 失败：{error}"))?;
        }
    }
    if bytes.len() as u64 > DATA_LIMIT {
        return Err("内容超过 1 MB，可以改为传文件路径，让 Agent 自己去读".into());
    }
    Ok(mailbox::decode(&bytes))
}

fn run(command: Command) -> Result<(), String> {
    match command {
        Command::Print(text) => print!("{text}"),
        Command::Trigger { .. } if std::env::var_os("AAW_AGENT").is_some() => {
            return Err("AAW 启动的 Agent 不能触发自动任务，避免循环启动。需要时请用户自己运行这条命令".into());
        }
        Command::Trigger { name, title, content } => {
            let content = read(content)?;
            let instance = instance_dir::instance_dir().map_err(|error| error.to_string())?;
            mailbox::deliver(&mailbox::root(&instance), &name, title.as_deref(), &content)?;
            println!("已送出：{name}");
        }
        Command::Path { is_listed } => {
            let program = std::env::current_exe().map_err(|error| error.to_string())?;
            let folder = program.parent().ok_or("找不到程序所在的文件夹")?;
            command_path::set_listed(folder, is_listed).map_err(|error| format!("用户 PATH 没有修改：{error}"))?;
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned()).collect();
    match parse(&args).map(run) {
        Ok(Ok(())) => ExitCode::SUCCESS,
        Ok(Err(error)) => {
            eprintln!("aaw：{error}");
            ExitCode::from(1)
        }
        Err(error) => {
            eprintln!("aaw：{error}\n运行 aaw trigger --help 查看用法");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_args(list: &[&str]) -> Result<Command, String> {
        parse(&list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn reads_the_usual_ways_to_write_options() {
        let expected = Command::Trigger { name: "build".into(), title: Some("失败 a=b".into()), content: Content::Text("x".into()) };
        assert_eq!(read_args(&["trigger", "build", "--title", "失败 a=b", "--data", "x"]).unwrap(), expected);
        assert_eq!(read_args(&["trigger", "--title=失败 a=b", "-d", "x", "build"]).unwrap(), expected);
        assert!(matches!(read_args(&["trigger", "build", "-f", "-"]).unwrap(),
            Command::Trigger { content: Content::File(path), .. } if path == "-"));
        for list in [&[][..], &["--help"], &["--version"], &["trigger", "--help"]] {
            assert!(matches!(read_args(list).unwrap(), Command::Print(_)));
        }
    }

    #[test]
    fn explains_wrong_usage() {
        for (list, reason) in [
            (&["triger"][..], "不认识的命令"),
            (&["trigger"], "缺少任务名称"),
            (&["trigger", "../x"], "只能用字母"),
            (&["trigger", "build", "--title"], "后面缺少内容"),
            (&["trigger", "build", "--nope"], "不认识的选项"),
            (&["trigger", "build", "主干", "失败"], "多出来的参数"),
            (&["trigger", "build", "-d", "x", "-f", "y"], "只能用一个"),
            (&["path", "clear"], "不认识的命令"),
        ] {
            assert!(read_args(list).unwrap_err().contains(reason), "{list:?}");
        }
    }

    #[test]
    fn refuses_oversized_files() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("log.txt");
        std::fs::write(&file, vec![b'x'; DATA_LIMIT as usize + 1]).unwrap();
        assert!(read(Content::File(file.display().to_string())).unwrap_err().contains("1 MB"));
        assert!(read(Content::File("没有这个文件".into())).unwrap_err().contains("没有这个文件"));
    }
}
