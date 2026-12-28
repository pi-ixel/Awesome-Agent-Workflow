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
    public static bool Seen(){return seen&&verifiedTarget&&target!=IntPtr.Zero&&target!=registered;}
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
    [DllImport("user32.dll")] static extern UIntPtr GetClassLongPtrW(IntPtr h,int index);
    static string pending;
    static bool verifiedTarget;
    static long module;
    static string State(IntPtr h,int pid,string run,out string issue) {
        issue="";
        if(h==IntPtr.Zero || h==registered || !SameEventThread(h,pid,run)) {issue="wrong event identity";return null;}
        if(target!=IntPtr.Zero && target!=h){issue="different event target";return null;}
        if(module==0) {
            using(var p=System.Diagnostics.Process.GetProcessById(pid)){
                var image=p.MainModule;
                if(image==null||!string.Equals(System.IO.Path.GetFullPath(image.FileName),System.IO.Path.GetFullPath(System.IO.Path.Combine(run,"..","desktop-i1.exe")),StringComparison.OrdinalIgnoreCase)) {
                    issue="unknown module identity";return null;
                }
                module=image.BaseAddress.ToInt64();
            }
        }
        bool sameModule=module>0&&GetClassLongPtrW(h,-16).ToUInt64()==(ulong)module&&GetWindowLongPtrW(h,-6).ToInt64()==module;
        uint style=unchecked((uint)GetWindowLongPtrW(h,-16).ToInt64());
        uint ex=unchecked((uint)GetWindowLongPtrW(h,-20).ToInt64());
        Bounds r;
        bool rect=GetWindowRect(h,out r)&&r.left<=r.right&&r.top<=r.bottom;
        bool empty=Name(h).Length==0;
        bool active=GetForegroundWindow()==h;
        if(Class(h)!="Tao Thread Event Target"||!sameModule||!empty||!rect||active||style!=0x94000000u||ex!=0x080800a0u) {
            issue="style="+style.ToString("x8")+" extended="+ex.ToString("x8")+" rectangle="+rect+" module="+sameModule+" empty="+empty+" foreground="+active;
            return null;
        }
        return string.Join("|",new string[]{pid.ToString(),authorizedTid.ToString(),h.ToInt64().ToString(),module.ToString(),
            style.ToString("x8"),ex.ToString("x8"),r.left.ToString(),r.top.ToString(),r.right.ToString(),r.bottom.ToString(),
            Environment.GetEnvironmentVariable("EDITOR_UI_ID"),Environment.GetEnvironmentVariable("CACHE_APP_OWNER")});
    }
    static bool IsTaoEventSink(IntPtr h,int pid,string run,out string issue) {
        string observed=State(h,pid,run,out issue);
        if(observed==null)return false;
        if(pending!=null && pending!=observed){issue="event state changed";return false;}
        // Never interact before the native and independent readings coincide.
        pending=observed;
        target=h;
        return true;
    }
    static void VerifyEvent(int pid,string run) {
        if(verifiedTarget)return;
        string ready=System.IO.Path.Combine(run,"tao-ready");
        if(!System.IO.File.Exists(ready))return;
        string file=System.IO.Path.Combine(run,"owned-tao");
        foreach(string name in new string[]{ready,file}){
            if((System.IO.File.GetAttributes(name)&System.IO.FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException("redirected event registration");
        }
        string native=System.IO.File.ReadAllText(file,Encoding.ASCII);
        string issue;
        if(native!=pending || !IsWindowVisible(target) || native!=State(target,pid,run,out issue))throw new InvalidOperationException("independent event verification failed");
        string ack=System.IO.Path.Combine(run,"tao-verified");
        byte[] bytes=Encoding.ASCII.GetBytes(native);
        using(var f=new System.IO.FileStream(ack+".writing",System.IO.FileMode.CreateNew,System.IO.FileAccess.Write)) {f.Write(bytes,0,bytes.Length);f.Flush(true);}
        System.IO.File.Move(ack+".writing",ack);
        verifiedTarget=true;
        Console.WriteLine("CACHE unique event HWND, module, thread, process, empty title, rectangle and styles agree with native registration before main");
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
            if(verifiedTarget&&h==RegisteredMain(pid,run) && SameEventThread(h,pid,run) && h!=target){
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
        if(sinks==1)VerifyEvent(pid,run);
        if(mains==1){
            if(!verifiedTarget)throw new InvalidOperationException("unregistered event target");
            seen=true;
        }
        if(modal==IntPtr.Zero)return 0;
        if(!verifiedTarget||mains!=1||sinks!=1||target==IntPtr.Zero||modal==target||choice=="none"||!Owned(registered,pid)||!IsWindowVisible(registered))throw new InvalidOperationException("unexpected modal");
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
        string reason;
        if(!verifiedTarget||!IsWindowVisible(target)||pending!=State(target,pid,run,out reason)||
            button==target||modal==target||button==registered||!Owned(modal,pid)||!Owned(button,pid))
             throw new InvalidOperationException("different input target or event sink");
        if(!PostMessageW(button,0x00F5,IntPtr.Zero,IntPtr.Zero))throw new InvalidOperationException("BM_CLICK");
        return 1;
    }
}
