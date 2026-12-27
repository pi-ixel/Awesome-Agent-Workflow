using System;
using System.Runtime.InteropServices;
using System.Text;
public static class I1Desktop {
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
struct Startup {
 public int cb; public string reserved,desktop,title;
 public int x,y,cx,cy,xCount,yCount,attr,flags;public short show,res;
 public IntPtr aux,stdin,stdout,stderr;
}
[StructLayout(LayoutKind.Sequential)]
struct Info {public IntPtr process,thread;public int pid,tid;}
[DllImport("user32.dll",SetLastError=true, CharSet=CharSet.Unicode)]
static extern IntPtr CreateDesktopW(string name,IntPtr device, IntPtr devMode,int flags,int rights, IntPtr sa);
[DllImport("user32.dll",SetLastError=true)] static extern bool CloseDesktop(IntPtr d);
[DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr p,IntPtr t,bool inherit,int flags, IntPtr env,string cwd,ref Startup si,out Info info);
[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr p);
[DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr p,uint ms);
[DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr p,out int code);
[DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
static IntPtr desk, handle;
public static int Start(string exe,string nonce,string cwd,IntPtr log) {
 var name="AawI1"+nonce;
 desk=CreateDesktopW(name,IntPtr.Zero,IntPtr.Zero,0,0x00000083,IntPtr.Zero);
 if (desk==IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
 var si=new Startup{desktop=name,cb=Marshal.SizeOf(typeof(Startup)),flags=0x101,show=0,stdout=log,stderr=log};
 var cmd=new StringBuilder("\""+exe+"\" --exact storage_location::isolated_ui::offline_webview --ignored --nocapture --test-threads=1");
 Info pi;
 if(!CreateProcessW(exe,cmd,IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,cwd,ref si,out pi))
  throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
 handle=pi.process;CloseHandle(pi.thread);return pi.pid;
}
public static int Foreground() {int pid;GetWindowThreadProcessId(GetForegroundWindow(),out pid);return pid;}
public static bool Running(){return WaitForSingleObject(handle,10)==258;}
public static int Finish(){int code;GetExitCodeProcess(handle,out code);CloseHandle(handle);CloseDesktop(desk);return code;}
}
