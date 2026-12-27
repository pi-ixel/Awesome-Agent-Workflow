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
[DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr p,IntPtr t,bool inherit,int flags, IntPtr env,string cwd,ref Startup si,out Info info);
[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr p);
[DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr p,uint ms);
[DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr p,out int code);
[DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
static IntPtr handle;
public static int Start(string exe,string nonce,string cwd,IntPtr log) {
 if(Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT")!="github-hosted" || Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true") throw new InvalidOperationException("Dedicated GitHub VM required");
 var si=new Startup{desktop=null,cb=Marshal.SizeOf(typeof(Startup)),flags=0x101,show=0,stdout=log,stderr=log};
 var cmd=new StringBuilder("\""+exe+"\" --exact storage_location::isolated_ui::cache_webview --ignored --nocapture --test-threads=1");
 Info pi;
 if(!CreateProcessW(exe,cmd,IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,cwd,ref si,out pi))
  throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
 handle=pi.process;CloseHandle(pi.thread);return pi.pid;
}
public static int Foreground() {int pid;GetWindowThreadProcessId(GetForegroundWindow(),out pid);return pid;}
public static bool Running(){return WaitForSingleObject(handle,10)==258;}
public static int Finish(){int code;GetExitCodeProcess(handle,out code);CloseHandle(handle);return code;}
}

// No input is sent to the foreground window. Accept only the two named
// controls on the expected native consent dialog belonging to this child.
public static class CacheDialog {
    delegate bool Visit(IntPtr h,IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb,IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h,Visit cb,IntPtr arg);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent,IntPtr h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h,StringBuilder b,int n);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h,StringBuilder b,int n);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h,uint msg,IntPtr w,StringBuilder text,uint flags,uint ms,out IntPtr result);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessageW(IntPtr h,uint msg,IntPtr w,IntPtr l);
    static bool Owned(IntPtr h,int pid){int n;return GetWindowThreadProcessId(h,out n)!=0&&n==pid;}
    static string Name(IntPtr h){var b=new StringBuilder(512); GetWindowTextW(h,b,b.Capacity);return b.ToString();}
    static string Class(IntPtr h){var b=new StringBuilder(128);GetClassNameW(h,b,b.Capacity);return b.ToString();}
    static string Label(IntPtr h) {
        var b=new StringBuilder(1024);
        IntPtr count;
        if(SendMessageTimeoutW(h,13,(IntPtr)b.Capacity,b,2,150,out count)==IntPtr.Zero) return "";
        return b.ToString().Replace("&","");
    }
    static IntPtr answered=IntPtr.Zero;
    static bool seen;
    public static bool Seen(){return seen&&target!=IntPtr.Zero&&target!=registered;}
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds {public int left,top,right,bottom;}
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Bounds r);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtrW(IntPtr h,int index);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    static IntPtr target=IntPtr.Zero;
    static uint authorizedTid;
    static uint OwnerThread(int pid,string run) {
        if(authorizedTid==0){
            string path=System.IO.Path.Combine(run,"event-thread");
            if (!System.IO.File.Exists(path)||(System.IO.File.GetAttributes(path)&System.IO.FileAttributes.ReparsePoint)!=0) return 0;
            var entry=System.IO.File.ReadAllText(path,Encoding.ASCII).Split('|');
            uint tid;
            if(entry.Length!=4||entry[0]!=pid.ToString()||!uint.TryParse(entry[1],out tid)||tid==0||
               entry[2]!=Environment.GetEnvironmentVariable("EDITOR_UI_ID")||
               entry[3]!=Environment.GetEnvironmentVariable("CACHE_APP_OWNER"))return 0;
            authorizedTid=tid;
        }
        return authorizedTid;
    }
    static bool SameEventThread(IntPtr h,int pid,string run) {
        int actual;
        uint thread=GetWindowThreadProcessId(h,out actual);
        return actual==pid && thread!=0 && thread==OwnerThread(pid,run);
    }
    // tao-v0.38.0/src/platform_impl/windows/event_loop.rs:626..686.
    // Event sink only. It must never receive input, own a dialog or count as the main.
    static bool IsTaoEventSink(IntPtr h,int pid,string run,out string issue) {
        Bounds r;
        issue="";
        if(h==IntPtr.Zero || h==registered || !SameEventThread(h,pid,run)) {issue="wrong event owner";return false;}
        if(target!=IntPtr.Zero && target!=h){issue="second event target";return false;}
        uint style=unchecked((uint)GetWindowLongPtrW(h,-16).ToInt64());
        uint ex=unchecked((uint)GetWindowLongPtrW(h,-20).ToInt64());
        bool zero=GetWindowRect(h,out r)&&r.right==r.left&&r.top==r.bottom;
        bool empty=Name(h).Length==0;
        bool active=GetForegroundWindow()==h;
        if(Class(h)!="Tao Thread Event Target"||!empty||!zero||active||style!=0x90000000u||ex!=0x080800a0u) {
            issue="style="+style.ToString("x8")+" extended="+ex.ToString("x8")+" zero="+zero+" empty="+empty+" foreground="+active;
            return false;
        }
        if(target==IntPtr.Zero) Console.WriteLine("CACHE unique zero-sized Tao event sink verified: PID/TID/nonce/empty/0x90000000/0x080800a0, never a click target");
        target=h;return true;
    }
    static IntPtr registered=IntPtr.Zero;
    static string safeClass(IntPtr h) {
        string c=Class(h);
        return System.Text.RegularExpressions.Regex.IsMatch(c,"^[A-Za-z0-9_# .-]{1,64}$")?c:"other";
    }
    static IntPtr RegisteredMain(int pid,string run) {
        if(registered!=IntPtr.Zero)return registered;
        string path=System.IO.Path.Combine(run,"owned-window");
        if (!System.IO.File.Exists(path))return IntPtr.Zero;
        if((System.IO.File.GetAttributes(path)&System.IO.FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException("unsafe owner registration");
        var entry=System.IO.File.ReadAllText(path,Encoding.ASCII).Split('|');
        long handle;
        if(entry.Length!=4||entry[0]!=pid.ToString()||!long.TryParse(entry[1],out handle)||handle<=0||
            entry[2]!=Environment.GetEnvironmentVariable("EDITOR_UI_ID")||
            entry[3]!=Environment.GetEnvironmentVariable("CACHE_APP_OWNER"))
            throw new InvalidOperationException("unknown PID or phase in hidden main registration");
        var window=new IntPtr(handle);
        if(!Owned(window,pid))throw new InvalidOperationException("main HWND registration not owned by child");
        registered=window;
        return registered;
    }
    public static int Poll(int pid,string run,string title,string choice,bool ready) {
        if (pid<=0 || Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT")!="github-hosted" ||
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true" ||
            (choice!="allow"&&choice!="memory"&&choice!="none")) throw new InvalidOperationException("unsafe consent scope");
        int mains=0,sinks=0;
        bool unknown=false; string why="";
        IntPtr modal=IntPtr.Zero;
        if(!EnumWindows((h,p)=>{
            if(!IsWindowVisible(h)||!Owned(h,pid)) return true;
            if(Class(h)=="Tao Thread Event Target"){
                string issue="";
                if(++sinks>1 || !IsTaoEventSink(h,pid,run,out issue)){
                    if(IsWindowVisible(h)&&Owned(h,pid)){
                        unknown=true;
                        why=sinks>1?" duplicate event sinks":" Tao rejected: "+issue;
                    }
                }
                return true;
            }
            if(h==RegisteredMain(pid,run) && SameEventThread(h,pid,run) && h!=target){
                if(!seen)Console.WriteLine("CACHE registered main verified by process, nonce and handle, class="+safeClass(h)+" titleMatch="+(Name(h)==title));
                mains++;return true;
            }
            if(Class(h)=="#32770"&&Name(h)=="允许保存本地代码索引？"&&modal==IntPtr.Zero){modal=h;return true;}
            if(IsWindowVisible(h)&&Owned(h,pid)){
                unknown=true;
                why=" class="+safeClass(h)+" registered="+(registered!=IntPtr.Zero)+" titleMatch="+(Name(h)==title);
            }
            return true;
        },IntPtr.Zero)||unknown||mains>1)throw new InvalidOperationException("unknown visible window for the isolated owner"+why+" mains="+mains);
        if(mains==1)seen=true;
        if(modal==IntPtr.Zero)return 0;
        if(mains!=1||sinks!=1||target==IntPtr.Zero||modal==target||choice=="none"||!Owned(registered,pid)||!IsWindowVisible(registered))throw new InvalidOperationException("unexpected modal");
        if(answered!=IntPtr.Zero){
            if(modal!=answered)throw new InvalidOperationException("repeated consent");
            return 0;
        }
        if(!ready) return 0;
        int yes=0,no=0,extra=0;
        IntPtr button=IntPtr.Zero;
        EnumChildWindows(modal,(h,p)=>{
            if(!Owned(h,pid)||!IsWindowVisible(h)||Class(h)!="Button")return true;
            var label=Label(h);
            if(label=="允许保存")yes++;
            else if(label=="仅用内存")no++;
            else extra++;
            if(label==(choice=="allow"?"允许保存":"仅用内存"))button=h;
            return true;
        },IntPtr.Zero);
        if(yes==0||no==0)return 0;
        if(yes!=1||no!=1||extra!=0||button==target||!IsChild(modal,button)||
            !Owned(registered,pid)||!IsWindowVisible(registered)||!Owned(button,pid)||!Owned(modal,pid)||!IsWindowVisible(button)||!IsWindowEnabled(button)||
            Name(modal)!="允许保存本地代码索引？"||Label(button)!=(choice=="allow"?"允许保存":"仅用内存"))
            throw new InvalidOperationException("unexpected consent controls");
        answered=modal;
        if(!PostMessageW(button,0x00F5,IntPtr.Zero,IntPtr.Zero))throw new InvalidOperationException("BM_CLICK");
        return 1;
    }
}
