# Types text into the console of a RUNNING Claude Code process, then presses Enter.
# Opens no window and changes no focus. Prints one JSON object: { ok, message }.
#
# stdin: one line, base64 of UTF-8 JSON { pid, sessionId, file, text, deadline }
#   file      the session file, <config dir>/sessions/<pid>.json
#   deadline  Unix time in ms after which typing must not start
$ErrorActionPreference = 'Stop'

# Opened before the console is swapped: this stream stays bound to node's pipe.
$stdout = [Console]::OpenStandardOutput()

function Write-Result([bool]$Ok, [string]$Message) {
  $bytes = [Text.Encoding]::UTF8.GetBytes((([ordered]@{ ok = $Ok; message = $Message }) | ConvertTo-Json -Compress) + "`n")
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

# Returns why the session can't take input now, or '' if it can.
function Get-Refusal($Request, [long]$ProcessStart) {
  $s = $null
  for ($i = 0; $i -lt 3 -and -not $s; $i++) {
    if (-not [IO.File]::Exists($Request.file)) { return 'This session has ended' }
    try {
      # Share everything, so that Claude Code can still replace the file while it is read.
      $fs = [IO.File]::Open($Request.file, 'Open', 'Read', 'ReadWrite, Delete')
      try { $s = (New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)).ReadToEnd() | ConvertFrom-Json }
      finally { $fs.Dispose() }
    } catch { $s = $null }
    if (-not $s) { Start-Sleep -Milliseconds 40 }
  }
  if (-not $s) { return 'Could not read the session file' }
  if ($s.pid -ne $Request.pid -or $s.sessionId -cne $Request.sessionId) { return 'This terminal now runs a different session' }

  # A reused pid belongs to a process that started at another time.
  $startMs = ($ProcessStart - 116444736000000000) / 10000
  $fits = if ($s.procStart) {
    [Math]::Abs([long]$s.procStart - $ProcessStart) -le 200000 -and (-not $s.startedAt -or $startMs -le [long]$s.startedAt + 2000)
  } else {
    $s.startedAt -and [Math]::Abs([long]$s.startedAt - $startMs) -le 60000
  }
  if (-not $fits) { return 'The process id now belongs to a different program' }

  if ($s.status -cne 'idle') {
    if ($s.status -ceq 'waiting') { return 'Claude is waiting on a prompt in its terminal; answer it there' }
    return "Claude is not ready for a reply (status: $(if ($s.status) { $s.status } else { 'unknown' }))"
  }
  return ''
}

$attached = $false
$proc = [IntPtr]::Zero
try {
  $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json

  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

public static class AgentDockInput {
  // INPUT_RECORD with a KEY_EVENT_RECORD inside
  [StructLayout(LayoutKind.Explicit, Size = 20)]
  struct KeyRecord {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(8)] public ushort RepeatCount;
    [FieldOffset(10)] public ushort VirtualKey;
    [FieldOffset(12)] public ushort ScanCode;
    [FieldOffset(14)] public ushort Char;
    [FieldOffset(16)] public uint ControlKeys;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetConsoleMode(IntPtr h, out uint mode);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool WriteConsoleInputW(IntPtr h, [In] KeyRecord[] records, uint count, out uint written);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetNumberOfConsoleInputEvents(IntPtr h, out uint count);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  static IntPtr input = new IntPtr(-1);

  // While this handle is open, Windows can't give the pid to another process.
  public static IntPtr Open(uint pid) { return OpenProcess(0x101000, false, pid); } // SYNCHRONIZE | QUERY_LIMITED_INFORMATION
  public static bool Alive(IntPtr h) { return WaitForSingleObject(h, 0) == 0x102; }
  public static long StartTime(IntPtr h) {
    long c, e, k, u;
    if (!GetProcessTimes(h, out c, out e, out k, out u)) throw new Win32Exception();
    return c;
  }
  public static void Close(IntPtr h) { CloseHandle(h); }

  // Returns 0, or the Windows error code.
  public static int Attach(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return Marshal.GetLastWin32Error();
    SetConsoleCtrlHandler(IntPtr.Zero, true); // a Ctrl+C in that terminal isn't meant for this process
    input = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    return input == new IntPtr(-1) ? Marshal.GetLastWin32Error() : 0;
  }
  public static void Detach() {
    if (input != new IntPtr(-1)) { CloseHandle(input); input = new IntPtr(-1); }
    FreeConsole();
  }
  // A full-screen interface reads single keys; a shell or a plain prompt reads whole lines.
  public static bool ReadsSingleKeys() {
    uint mode;
    if (!GetConsoleMode(input, out mode)) throw new Win32Exception();
    return (mode & 0x2) == 0; // ENABLE_LINE_INPUT
  }

  // Waits until the session has read everything typed so far.
  public static bool WaitUntilRead(int ms) {
    for (int left = ms; ; left -= 15) {
      uint n;
      if (!GetNumberOfConsoleInputEvents(input, out n)) throw new Win32Exception();
      if (n == 0) return true;
      if (left <= 0) return false;
      Thread.Sleep(15);
    }
  }

  static KeyRecord Key(ushort ch, ushort vk, ushort scan, bool down) {
    return new KeyRecord { EventType = 1, KeyDown = down ? 1 : 0, RepeatCount = 1, VirtualKey = vk, ScanCode = scan, Char = ch };
  }
  static void Write(KeyRecord[] records) {
    for (int at = 0; at < records.Length; ) {
      var rest = new KeyRecord[records.Length - at];
      Array.Copy(records, at, rest, 0, rest.Length);
      uint n;
      if (!WriteConsoleInputW(input, rest, (uint)rest.Length, out n) || n == 0) throw new Win32Exception();
      at += (int)n;
    }
  }
  public static void Type(string text) {
    var r = new KeyRecord[text.Length * 2];
    for (int i = 0; i < text.Length; i++) {
      r[2 * i] = Key(text[i], 0, 0, true);
      r[2 * i + 1] = Key(text[i], 0, 0, false);
    }
    Write(r);
  }
  public static void Enter() { Write(new[] { Key(13, 13, 28, true), Key(13, 13, 28, false) }); }
}
'@

  $proc = [AgentDockInput]::Open([uint32]$request.pid)
  if ($proc -eq [IntPtr]::Zero -or -not [AgentDockInput]::Alive($proc)) {
    Write-Result $false 'This session is no longer running'; exit 0
  }
  $start = [AgentDockInput]::StartTime($proc)
  $refusal = Get-Refusal $request $start
  if ($refusal) { Write-Result $false $refusal; exit 0 }

  $attached = $true
  $code = [AgentDockInput]::Attach([uint32]$request.pid)
  if ($code) {
    $why = switch ($code) {
      5 { 'its terminal runs as administrator' }
      6 { 'it has no terminal' }
      default { (New-Object ComponentModel.Win32Exception($code)).Message }
    }
    Write-Result $false "Could not reach this session's terminal: $why"; exit 0
  }
  if (-not [AgentDockInput]::ReadsSingleKeys()) {
    Write-Result $false 'Claude is not reading keys in this terminal right now'; exit 0
  }

  # Checked again right before typing: attaching took time.
  $refusal = Get-Refusal $request $start
  if (-not $refusal -and -not [AgentDockInput]::Alive($proc)) { $refusal = 'This session is no longer running' }
  if (-not $refusal -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -gt $request.deadline) {
    $refusal = 'Windows was too slow to respond; nothing was sent'
  }
  if ($refusal) { Write-Result $false $refusal; exit 0 }

  [AgentDockInput]::Type($request.text)
  # Enter comes on its own, after the text was read and a pause, so that it isn't taken as part of a paste.
  if (-not [AgentDockInput]::WaitUntilRead(1200)) {
    Write-Result $false 'Typed the reply but did not press Enter: the terminal is not responding'; exit 0
  }
  Start-Sleep -Milliseconds 250
  $refusal = Get-Refusal $request $start
  if ($refusal) {
    Write-Result $false "Typed the reply but did not press Enter: $refusal"; exit 0
  }
  [AgentDockInput]::Enter()
  Write-Result $true 'Sent'
} catch {
  Write-Result $false "Could not send: $($_.Exception.Message)"
} finally {
  if ($attached) { [AgentDockInput]::Detach() }
  if ($proc -ne [IntPtr]::Zero) { [AgentDockInput]::Close($proc) }
}
