use super::*;
use std::{process::Stdio, sync::LazyLock};
use tokio::io::AsyncReadExt;
#[derive(Default)]
struct Job {
    cancel: bool,
    progress: String,
}
type Jobs = HashMap<(String, String), Arc<Mutex<Job>>>;
static JOBS: LazyLock<Mutex<Jobs>> = LazyLock::new(Mutex::default);
pub(super) async fn status(parent: &str, id: String, cancel: bool) -> Result<Reply, String> {
    let job = JOBS
        .lock()
        .await
        .get(&(parent.into(), id))
        .cloned()
        .ok_or("未找到克隆任务")?;
    let mut state = job.lock().await;
    state.cancel |= cancel;
    Ok(reply(state.progress.clone()))
}
pub(super) async fn start(
    project: &str,
    parent: &Path,
    target: &Path,
    id: Option<String>,
    args: &[&str],
) -> Result<(), String> {
    let key = (
        project.to_owned(),
        id.unwrap_or_else(|| target.display().to_string()),
    );
    let job = Arc::new(Mutex::new(Job {
        progress: "正在连接远程仓库".into(),
        cancel: false,
    }));
    {
        let mut jobs = JOBS.lock().await;
        if jobs.contains_key(&key) {
            return Err("克隆任务已启动".into());
        }
        jobs.insert(key.clone(), job.clone());
    }
    let result = execute(parent, target, args, job).await;
    JOBS.lock().await.remove(&key);
    result
}
async fn execute(
    parent: &Path,
    target: &Path,
    args: &[&str],
    job: Arc<Mutex<Job>>,
) -> Result<(), String> {
    let temp = tempfile::Builder::new()
        .prefix(".aaw-clone-")
        .tempdir_in(parent)
        .map_err(|e| e.to_string())?;
    #[cfg(test)]
    let began = std::time::Instant::now();
    #[cfg(test)]
    let log = |phase: &str| {
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "fixture-git {phase} ms={}", began.elapsed().as_millis());
    };
    #[cfg(test)]
    log("start");
    let mut cmd = crate::panel_git_runtime::clone_command().await?;
    #[cfg(test)]
    {
        log("runtime");
        cmd.env("GIT_TRACE2_EVENT", "2");
    }
    cmd.current_dir(temp.path())
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    #[cfg(test)]
    log("spawned");
    let mut pipe = child.stderr.take().ok_or("无法读取克隆进度")?;
    let mut buf = [0; 4096];
    let mut eof = false;
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(100));
    let started = std::time::Instant::now();
    loop {
        tokio::select! {
        result=child.wait()=>{
        if job.lock().await.cancel{return Err("已取消克隆".into())}
        if !result.map_err(|e|e.to_string())?.success(){return Err("克隆失败，请检查地址、分支和凭据".into())}
        break
        },
        result=pipe.read(&mut buf),if !eof=>{
        let n=result.map_err(|e|e.to_string())?;
        eof=n==0;
        for line in String::from_utf8_lossy(&buf[..n]).split(['\r','\n']){
        #[cfg(test)]
        if let Ok(event) = serde_json::from_str::<serde_json::Value>(line) {
            match event["event"].as_str() {
                Some("start") => log("git-main"),
                Some("child_start") => log("child-start"),
                Some("child_exit") => log("child-exit"),
                Some("error") => log("error"),
                Some("exit") => log("exit"),
                _ => {}
            }
        }
        for (phase,label) in [("Receiving objects","接收对象"),("Resolving deltas","解析差异"),("Updating files","检出文件"),("Compressing objects","压缩对象"),("Counting objects","统计对象")]{
        if let Some((_,tail))=line.split_once(phase){
        let percent=tail.trim_start_matches([':', ' ']).split('%').next().and_then(|v|v.parse::<u8>().ok()).filter(|p|*p<=100);
        job.lock().await.progress=percent.map_or_else(||label.to_string(),|p|format!("{label} {p}%"));
        }
        }
        }
        },
        _=tick.tick()=>{
        let cancel=job.lock().await.cancel;
        if cancel||started.elapsed().as_secs()>1800{
        if let Some(pid)=child.id(){
        #[cfg(windows)]
        let _=tokio::process::Command::new("taskkill.exe").creation_flags(0x08000000).args(["/T","/F","/PID",&pid.to_string()]).output().await;
        #[cfg(unix)]
        let _=tokio::process::Command::new("kill").args(["-KILL","--",&format!("-{pid}")]).output().await;
        }
        let _=child.kill().await;
        return Err(if cancel{"已取消克隆"}else{"克隆超时"}.into())
        }
        }
        }
    }
    if target.symlink_metadata().is_ok() {
        return Err("目标目录已存在".into());
    }
    std::fs::rename(temp.path().join("repo"), target).map_err(|e| e.to_string())
}
