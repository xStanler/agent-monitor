# Brings the EXISTING terminal that hosts a Claude Code process to the front.
# Never opens a new terminal, window or tab. Prints one JSON object.
#
#   -TargetPid  pid of claude.exe (from ~/.claude/sessions/<pid>.json)
#   -Name       session name (Claude Code puts it in the terminal/tab title)
#   -Cwd        session working directory (fallback for matching tab titles)
#   -DryRun     only resolve: report host, window and tab, change nothing
param(
  [Parameter(Mandatory)][int]$TargetPid,
  [string]$Name = '',
  [string]$Cwd = '',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class AgentDockFocus {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 {
    public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 pe);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 pe);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  public class Proc { public uint Pid; public uint Parent; public string Exe; }

  public static Dictionary<uint, Proc> Processes() {
    var map = new Dictionary<uint, Proc>();
    IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
    try {
      var pe = new PROCESSENTRY32(); pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32FirstW(snap, ref pe)) {
        do { map[pe.th32ProcessID] = new Proc { Pid = pe.th32ProcessID, Parent = pe.th32ParentProcessID, Exe = pe.szExeFile }; }
        while (Process32NextW(snap, ref pe));
      }
    } finally { CloseHandle(snap); }
    return map;
  }

  // Visible, unowned top-level windows with a title, belonging to pid.
  public static List<long> WindowsOf(uint pid) {
    var list = new List<long>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero && Title(h).Length > 0) list.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static string Title(long h) { return Title(new IntPtr(h)); }
  public static string ClassOf(long h) { var sb = new StringBuilder(256); GetClassName(new IntPtr(h), sb, 256); return sb.ToString(); }

  // Windows 11 only lets the foreground process change the foreground window, so try
  // progressively stronger ways. Restores only if minimized (never un-maximizes).
  public static string Focus(long handle) {
    IntPtr h = new IntPtr(handle);
    if (IsIconic(h)) ShowWindow(h, 9);
    if (SetForegroundWindow(h) && GetForegroundWindow() == h) return "SetForegroundWindow";

    uint dummy;
    uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out dummy);
    uint me = GetCurrentThreadId();
    if (fgThread != 0 && fgThread != me) {
      AttachThreadInput(me, fgThread, true);
      BringWindowToTop(h); SetForegroundWindow(h);
      AttachThreadInput(me, fgThread, false);
      if (GetForegroundWindow() == h) return "AttachThreadInput";
    }

    keybd_event(0x12, 0, 0, UIntPtr.Zero);       // Alt down unlocks SetForegroundWindow
    SetForegroundWindow(h);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);       // Alt up
    if (GetForegroundWindow() == h) return "AltKey";
    return "";
  }
}
'@

function ConvertTo-TitleKey([string]$s) {
  # Claude Code prefixes titles with a status glyph (spinner, ✳); compare the text only.
  ($s -replace '^[^\p{L}\p{N}]+', '').Trim().ToLowerInvariant()
}

$result = [ordered]@{ ok = $false; method = ''; message = ''; host = $null; chain = @(); window = $null; tab = $null; tabs = @() }

$procs = [AgentDockFocus]::Processes()
if (-not $procs.ContainsKey([uint32]$TargetPid)) {
  $result.message = "Process $TargetPid is not running"
  $result | ConvertTo-Json -Depth 5 -Compress; exit 0
}

# Walk up from claude.exe; the first ancestor that owns a visible top-level window is the host.
$hostProc = $null; $windows = @()
$id = [uint32]$TargetPid; $seen = @{}
while ($procs.ContainsKey($id) -and -not $seen.ContainsKey($id)) {
  $seen[$id] = $true
  $p = $procs[$id]
  $result.chain += "$($p.Exe)($($p.Pid))"
  if ($p.Exe -ne 'explorer.exe') {
    $w = [AgentDockFocus]::WindowsOf($p.Pid)
    if ($w.Count -gt 0) { $hostProc = $p; $windows = @($w); break }
    # classic console: the window belongs to a conhost child of this process
    foreach ($c in $procs.Values) {
      if ($c.Parent -eq $p.Pid -and ($c.Exe -eq 'conhost.exe' -or $c.Exe -eq 'OpenConsole.exe')) {
        $w = [AgentDockFocus]::WindowsOf($c.Pid)
        if ($w.Count -gt 0) { $hostProc = $p; $windows = @($w); break }
      }
    }
    if ($hostProc) { break }
  }
  $id = $p.Parent
}

if (-not $hostProc) {
  $result.message = 'No terminal window found for this agent (it may run headless or in a background job)'
  $result | ConvertTo-Json -Depth 5 -Compress; exit 0
}
$result.host = "$($hostProc.Exe)($($hostProc.Pid))"

$targetWindow = $windows[0]
$tabElement = $null

if ($hostProc.Exe -ieq 'WindowsTerminal.exe') {
  # Find the tab via UI Automation. Tab titles are the Claude Code session title.
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $AE = [Windows.Automation.AutomationElement]
  $tabCond = New-Object Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)
  $want = ConvertTo-TitleKey $Name
  $cwdKey = if ($Cwd) { (Split-Path $Cwd -Leaf).ToLowerInvariant() } else { '' }
  $candidates = @()
  foreach ($hwnd in $windows) {
    $win = $AE::FromHandle([IntPtr]$hwnd)
    foreach ($t in $win.FindAll([Windows.Automation.TreeScope]::Descendants, $tabCond)) {
      $title = $t.Current.Name
      $key = ConvertTo-TitleKey $title
      $result.tabs += $title
      $score = 0
      if ($want -and $key -eq $want) { $score = 3 }
      elseif ($want -and $want.Length -ge 6 -and ($key.StartsWith($want) -or $want.StartsWith($key)) -and $key.Length -ge 6) { $score = 2 }
      elseif ($cwdKey -and $key.Contains($cwdKey)) { $score = 1 }
      if ($score -gt 0) { $candidates += [pscustomobject]@{ score = $score; hwnd = $hwnd; el = $t; title = $title } }
    }
  }
  if ($candidates.Count) {
    $best = ($candidates | Measure-Object score -Maximum).Maximum
    $top = @($candidates | Where-Object score -eq $best)
    if ($top.Count -eq 1) {
      $tabElement = $top[0].el; $targetWindow = $top[0].hwnd; $result.tab = $top[0].title
    } else {
      $result.message = "$($top.Count) tabs match '$Name'; focused the window only"
    }
  } elseif (-not $result.message) {
    $result.message = "No tab titled '$Name'; focused the window only"
  }
}

$result.window = [ordered]@{ hwnd = $targetWindow; title = [AgentDockFocus]::Title([long]$targetWindow); class = [AgentDockFocus]::ClassOf([long]$targetWindow) }

if ($DryRun) {
  $result.ok = $true; $result.method = 'dry-run'
  $result | ConvertTo-Json -Depth 5 -Compress; exit 0
}

if ($tabElement) {
  try { $tabElement.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select() }
  catch { $result.message = "Could not select the tab: $($_.Exception.Message)" }
}
$how = [AgentDockFocus]::Focus([long]$targetWindow)
$result.ok = [bool]$how
$result.method = if ($how) { $how + $(if ($tabElement) { '+tab' } else { '' }) } else { 'failed' }
if (-not $how) { $result.message = 'Windows refused to bring the terminal to the front' }
$result | ConvertTo-Json -Depth 5 -Compress
