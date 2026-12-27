//! agent-browser 命令返回后，独立后台进程仍要服务同一 Desktop 的后续命令。
//! Job 句柄由当前 Desktop 进程持有，正常退出或崩溃时由 Windows 关闭。

use crate::commands::CommandJob;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::{Output, Stdio};
use std::sync::Mutex;
use tokio::process::{Child, Command};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
        },
        JobObjects::AssignProcessToJobObject,
        Threading::{
            CREATE_NO_WINDOW, CREATE_SUSPENDED, GetProcessIdOfThread, OpenThread, ResumeThread,
            THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
        },
    },
};

enum BrowserJob {
    Idle,
    Active(CommandJob),
    Stopped,
}

static JOB: Mutex<BrowserJob> = Mutex::new(BrowserJob::Idle);

pub(crate) fn shutdown() {
    *JOB.lock().unwrap_or_else(|e| e.into_inner()) = BrowserJob::Stopped;
}

pub(super) async fn output(cmd: Command) -> io::Result<Output> {
    spawn(cmd)?.wait_with_output().await
}

fn spawn(mut cmd: Command) -> io::Result<Child> {
    // 退出和启动互斥。等到已启动的命令都受 Job 管理，再关闭句柄并拒绝迟到的请求。
    let mut job = JOB.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(*job, BrowserJob::Stopped) {
        return Err(io::Error::other("Desktop 正在退出"));
    }
    // 挂入 Job 前禁止执行，避免短命 CLI 抢先派生出不受管理的后台进程。
    let child = cmd
        .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    // 失败时先由 kill_on_drop 终止挂起的进程，再释放锁。
    let pid = child
        .id()
        .ok_or_else(|| io::Error::other("浏览器命令已退出"))?;
    if let BrowserJob::Active(job) = &*job {
        let handle = child
            .raw_handle()
            .ok_or_else(|| io::Error::other("浏览器命令已退出"))?;
        if unsafe { AssignProcessToJobObject(job.0 as _, handle) } == 0 {
            return Err(io::Error::last_os_error());
        }
    } else {
        let handle = crate::acp_process::assign_kill_on_close_job(pid)
            .ok_or_else(|| io::Error::other("无法管理浏览器后台进程"))?;
        *job = BrowserJob::Active(CommandJob(handle));
    }
    resume(pid)?;
    Ok(child)
}

fn resume(pid: u32) -> io::Result<()> {
    // 稳定版 Rust 不公开初始线程句柄。只恢复本次挂起创建的进程的初始线程。
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = OwnedHandle::from_raw_handle(snapshot);
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut found = Thread32First(snapshot.as_raw_handle(), &mut entry);
        while found != 0 {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(
                    THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
                    0,
                    entry.th32ThreadID,
                );
                if thread.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let thread = OwnedHandle::from_raw_handle(thread);
                if GetProcessIdOfThread(thread.as_raw_handle()) == pid
                    && ResumeThread(thread.as_raw_handle()) == 1
                {
                    return Ok(());
                }
                return Err(io::Error::other("浏览器命令初始线程状态异常"));
            }
            found = Thread32Next(snapshot.as_raw_handle(), &mut entry);
        }
    }
    Err(io::Error::other("未找到浏览器命令初始线程"))
}
