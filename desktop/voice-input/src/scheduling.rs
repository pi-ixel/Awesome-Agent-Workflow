// 并行解码时调用线程和模型工作线程互相等待，只在本进程听写期间一起调整。
// 保留宿主已指定的非默认优先级。系统不允许调整时，沿用原调度。
use std::ffi::c_void;

const NORMAL: u32 = 0x20;
const ABOVE_NORMAL: u32 = 0x8000;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentProcess() -> *mut c_void;
    fn GetPriorityClass(process: *mut c_void) -> u32;
    fn SetPriorityClass(process: *mut c_void, class: u32) -> i32;
}

pub struct Dictation(bool);

impl Dictation {
    pub fn begin() -> Self {
        // SAFETY: 当前进程伪句柄在进程生存期间有效，无需关闭。
        unsafe {
            let process = GetCurrentProcess();
            Self(
                GetPriorityClass(process) == NORMAL && SetPriorityClass(process, ABOVE_NORMAL) != 0,
            )
        }
    }
}

impl Drop for Dictation {
    fn drop(&mut self) {
        // SAFETY: 仅恢复本次听写曾修改且外部没有再次调整的优先级。
        unsafe {
            let process = GetCurrentProcess();
            if self.0 && GetPriorityClass(process) == ABOVE_NORMAL {
                SetPriorityClass(process, NORMAL);
            }
        }
    }
}
