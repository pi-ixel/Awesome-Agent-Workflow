using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class TreeProbe {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
 struct Proc {
  public uint size,usage;public int pid;public UIntPtr heap;public uint module,threads;public int parent,priority;public uint flags;
  [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string exe;
 }
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags,int pid);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot,ref Proc data);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot,ref Proc data);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(int access,bool inherit,int pid);
 [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process,out long birth,out long exit,out long kernel,out long user);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")] static extern bool K32GetProcessMemoryInfo(IntPtr h,[In,Out] ulong[] data,int size);
 static Dictionary<int,long> known=new Dictionary<int,long>();
 public static int[] Members(){var a=new int[known.Count];known.Keys.CopyTo(a,0);return a;}
 public static string Snapshot(int root,long elapsed,string log){
  var nodes=new Dictionary<int,int>();
  IntPtr handle=CreateToolhelp32Snapshot(2,0);
  if(handle==new IntPtr(-1)) throw new InvalidOperationException("process snapshot failed");
  try{
   var data=new Proc{size=(uint)Marshal.SizeOf<Proc>()};
   if(!Process32FirstW(handle,ref data)) throw new InvalidOperationException("empty snapshot");
   do {nodes[data.pid]=data.parent;}while(Process32NextW(handle,ref data));
  }finally{CloseHandle(handle);}
  var rows=new StringBuilder();
  var processed=new HashSet<int>();
  long sum=0;int count=0;bool changed=true;
  while(changed){
   changed=false;
   foreach(var kv in nodes){
    int id=kv.Key;
    if(id!=root&&!known.ContainsKey(kv.Value)&&!known.ContainsKey(id))continue;
    if(!processed.Add(id))continue;
    IntPtr proc=OpenProcess(0x1000,false,id);
    if(proc==IntPtr.Zero){count++;rows.AppendLine(elapsed+","+id+","+kv.Value+",0,-1");continue;}
    try{
     if(!GetProcessTimes(proc,out var born,out _,out _,out _)){count++;continue;}
     if(known.TryGetValue(id,out var existing)&&existing!=born)continue;
     if(id!=root&&(!known.TryGetValue(kv.Value,out var pborn)||pborn>born))continue;
     if(!known.ContainsKey(id)){known.Add(id,born);changed=true;}
     ulong[] mem=new ulong[12];mem[0]=96;
     long bytes=K32GetProcessMemoryInfo(proc,mem,96)?(long)mem[10]:-1;
     rows.AppendLine(elapsed+","+id+","+kv.Value+","+born+","+bytes);
     count++;
     if(bytes>=0)sum+=bytes;
    }finally{CloseHandle(proc);}
   }
  }
  if(rows.Length>0)System.IO.File.AppendAllText(log,rows.ToString());
  return elapsed+","+count+","+sum;
 }
}
