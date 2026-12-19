# Prints one JSON line every ~100 ms describing the foreground window, its monitor,
# and a few key/button states. Exits when the parent (Electron) process is gone.
param([int]$ParentPid = 0)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AgentDockWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cb; public RECT M; public RECT W; public int F; }

  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // per-monitor v2: physical pixels
  }

  static string B(bool v) { return v ? "true" : "false"; }

  public static string Snap() {
    IntPtr h = GetForegroundWindow();
    RECT r; GetWindowRect(h, out r);
    uint pid; GetWindowThreadProcessId(h, out pid);
    var sb = new StringBuilder(256); GetClassName(h, sb, 256);
    var mi = new MONITORINFO(); mi.cb = Marshal.SizeOf(typeof(MONITORINFO));
    GetMonitorInfo(MonitorFromWindow(h, 2), ref mi);
    bool lbtn = (GetAsyncKeyState(0x01) & 0x8000) != 0;
    bool tab = (GetAsyncKeyState(0x09) & 0x8001) != 0;
    bool esc = (GetAsyncKeyState(0x1B) & 0x8001) != 0;
    string cls = sb.ToString().Replace("\\", "\\\\").Replace("\"", "\\\"");
    return "{\"hwnd\":" + h.ToInt64() + ",\"pid\":" + pid + ",\"cls\":\"" + cls + "\",\"zoomed\":" + B(IsZoomed(h)) +
      ",\"r\":[" + r.L + "," + r.T + "," + r.R + "," + r.B + "]" +
      ",\"mon\":[" + mi.M.L + "," + mi.M.T + "," + mi.M.R + "," + mi.M.B + "]" +
      ",\"lbtn\":" + B(lbtn) + ",\"tab\":" + B(tab) + ",\"esc\":" + B(esc) + "}";
  }
}
'@

[AgentDockWin]::Init()
$i = 0
while ($true) {
  [Console]::Out.WriteLine([AgentDockWin]::Snap())
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 100
  $i++
  if ($ParentPid -gt 0 -and ($i % 20) -eq 0) {
    if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit 0 }
  }
}
