using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class TreeProbe {
    [DllImport("ntdll.dll")]
    static extern int NtQuerySystemInformation(int info, IntPtr buffer, int size, out int used);
    static readonly Dictionary<int,long> known = new Dictionary<int,long>();
    public static HashSet<int> Web = new HashSet<int>();
    public static HashSet<int> Anchors = new HashSet<int>();
    public static int[] Members() {
        var ids = new int[known.Count];
        known.Keys.CopyTo(ids, 0);
        return ids;
    }
    // Same x64 SYSTEM_PROCESS_INFORMATION layout as live_navigation/memory.rs.
    public static string Snapshot(int root, long elapsed, string log) {
        if (RuntimeInformation.ProcessArchitecture != Architecture.X64) throw new PlatformNotSupportedException();
        int length;
        NtQuerySystemInformation(5, IntPtr.Zero, 0, out length);
        if (length <= 0 || length > 16*1024*1024) throw new InvalidDataException("invalid process list size");
        int size = checked(length + 65536);
        var buffer = Marshal.AllocHGlobal(size);
        var nodes = new Dictionary<int,(int parent,long born,long bytes)>();
        try {
            if (NtQuerySystemInformation(5, buffer, size, out length) != 0 || length > size) throw new InvalidDataException("process snapshot failed");
            for (int offset = 0; ; ) {
                if (offset > length-104 || (offset & 7) != 0) throw new InvalidDataException("bad process record");
                IntPtr row = IntPtr.Add(buffer, offset);
                int next = Marshal.ReadInt32(row);
                if (Marshal.ReadInt16(row,56) == 2*"msedgewebview2.exe".Length &&
                    String.Equals(Marshal.PtrToStringUni(Marshal.ReadIntPtr(row,64),Marshal.ReadInt16(row,56)/2),"msedgewebview2.exe",StringComparison.OrdinalIgnoreCase))
                    Web.Add(checked((int)Marshal.ReadInt64(row,80)));
                nodes.Add(checked((int)Marshal.ReadInt64(row,80)), (checked((int)Marshal.ReadInt64(row,88)), Marshal.ReadInt64(row,32), Marshal.ReadInt64(row,8)));
                if (next == 0) break;
                if (next < 104) throw new InvalidDataException("short process record");
                offset = checked(offset + next);
            }
        } finally { Marshal.FreeHGlobal(buffer); }
        var webRows = new StringBuilder();
        foreach (int pid in Web) if (nodes.TryGetValue(pid, out var stats))
            webRows.AppendLine(elapsed+","+pid+","+stats.parent+","+stats.born+","+stats.bytes);
        if(webRows.Length > 0) File.AppendAllText(Path.Combine(Path.GetDirectoryName(log),"web.csv"),webRows.ToString());
        var rows = new StringBuilder();
        var processed = new HashSet<int>();
        long sum = 0;
        bool changed = true;
        while (changed) {
            changed = false;
            foreach (var kv in nodes) {
                int id = kv.Key;
                var data = kv.Value;
                if (processed.Contains(id)) continue;
                if (known.TryGetValue(id, out long first)) {
                    if (first != data.born) throw new InvalidDataException("PID reuse");
                } else {
                    if (id != root && !Anchors.Contains(id) && (!known.TryGetValue(data.parent, out long parentBorn) || parentBorn > data.born)) continue;
                    known.Add(id, data.born);
                    changed = true;
                }
                if (data.born <= 0 || data.bytes < 0) throw new InvalidDataException("invalid process counters");
                processed.Add(id);
                rows.AppendLine(elapsed+","+id+","+data.parent+","+data.born+","+data.bytes);
                sum = checked(sum + data.bytes);
            }
        }
        if (rows.Length > 0) File.AppendAllText(log, rows.ToString());
        return elapsed+","+processed.Count+","+sum;
    }
}
