# Installs the newest Agent Monitor on Windows, for the current user:
#   irm https://xstanler.github.io/agent-monitor/install.ps1 | iex
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'   # the progress bar makes Windows PowerShell download very slowly
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $repo = 'https://github.com/xStanler/agent-monitor'
  # releases/latest leads to .../tag/v1.2.3. GitHub's API would do too, but shared networks run into its limit.
  try {
    $r = [Net.WebRequest]::Create("$repo/releases/latest"); $r.Method = 'HEAD'; $r.UserAgent = 'agent-monitor-install'
    $answer = $r.GetResponse(); $tag = $answer.ResponseUri.Segments[-1]; $answer.Close()
  } catch { Write-Host "GitHub could not be reached: $($_.Exception.Message)"; return }
  if ($tag -notmatch '^v\d') { Write-Host "No released version was found. See $repo/releases"; return }
  $name = "AgentMonitor-Setup-$($tag.Substring(1))-x64.exe"
  $dir = Join-Path ([IO.Path]::GetTempPath()) ('agent-monitor-' + [Guid]::NewGuid())
  New-Item -ItemType Directory $dir | Out-Null
  try {
    $exe = Join-Path $dir $name
    Write-Host "Downloading $name"
    Invoke-WebRequest "$repo/releases/download/$tag/$name" -OutFile $exe -UseBasicParsing
    Invoke-WebRequest "$repo/releases/download/$tag/SHA256SUMS.txt" -OutFile "$dir\sums.txt" -UseBasicParsing
    $line = Get-Content "$dir\sums.txt" | Where-Object { $_.EndsWith(" $name") -or $_.EndsWith("*$name") } | Select-Object -First 1
    if (-not $line -or $line.Split(' ')[0] -ne (Get-FileHash $exe -Algorithm SHA256).Hash) { Write-Host 'The download is damaged, so nothing was installed. Try again.'; return }
    Write-Host 'Installing'
    $p = Start-Process $exe -Wait -PassThru
    if ($p.ExitCode -eq 0) { Write-Host 'Agent Monitor is installed. Open it from the Start menu.' } else { Write-Host "The installer stopped with code $($p.ExitCode)." }
  } finally { Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue }
}
