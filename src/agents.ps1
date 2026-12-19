# Prints the running programs as one JSON line every few seconds, and at once when it gets a line of input: [[pid, parent, name, command line, started], ...].
# Command lines are included only for programs that can be a command line agent ($Names).
# Exits when the parent (Electron) process is gone.
param([int]$ParentPid, [int]$EveryMs = 4000, [string]$Names = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$want = @{}
foreach ($n in $Names.Split(',')) { $want["$n.exe"] = $true }
$epoch = New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)
# Not [Console]::In: its async read blocks.
$in = New-Object IO.StreamReader ([Console]::OpenStandardInput())
$ask = $in.ReadLineAsync()
while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
  try {
    $rows = foreach ($p in Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,Name,CommandLine,CreationDate FROM Win32_Process') {
      $line = $null; $at = 0
      if ($want[$p.Name]) {
        $line = $p.CommandLine
        if ($p.CreationDate) { $at = [long]($p.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds }
      }
      , @([int]$p.ProcessId, [int]$p.ParentProcessId, $p.Name, $line, $at)
    }
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 3 @($rows)))
    [Console]::Out.Flush()
  } catch { }
  if ($ask.Wait($EveryMs)) {
    if ($null -eq $ask.Result) { break }
    $ask = $in.ReadLineAsync()
  }
}
