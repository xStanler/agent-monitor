# Installs the newest Agent Monitor on Windows, for the current user:
#   irm https://xstanler.github.io/agent-monitor/install.ps1 | iex
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'   # the progress bar makes Windows PowerShell download very slowly
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $repo = 'https://api.github.com/repos/xStanler/agent-monitor/releases/latest'
  try { $release = Invoke-RestMethod $repo -UseBasicParsing } catch { Write-Host 'No released version was found. See https://github.com/xStanler/agent-monitor/releases'; return }
  $file = $release.assets | Where-Object { $_.name -match 'Setup.*\.exe$' } | Select-Object -First 1
  $sums = $release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1
  if (-not $file -or -not $sums) { Write-Host 'The newest version has no Windows installer.'; return }
  $dir = Join-Path ([IO.Path]::GetTempPath()) ('agent-monitor-' + [Guid]::NewGuid())
  New-Item -ItemType Directory $dir | Out-Null
  try {
    $exe = Join-Path $dir $file.name
    Write-Host "Downloading $($file.name)"
    Invoke-WebRequest $file.browser_download_url -OutFile $exe -UseBasicParsing
    Invoke-WebRequest $sums.browser_download_url -OutFile "$dir\sums.txt" -UseBasicParsing
    $line = Get-Content "$dir\sums.txt" | Where-Object { $_.EndsWith(" $($file.name)") -or $_.EndsWith("*$($file.name)") } | Select-Object -First 1
    if (-not $line -or $line.Split(' ')[0] -ne (Get-FileHash $exe -Algorithm SHA256).Hash) { Write-Host 'The download is damaged, so nothing was installed. Try again.'; return }
    Write-Host 'Installing'
    $p = Start-Process $exe -Wait -PassThru
    if ($p.ExitCode -eq 0) { Write-Host 'Agent Monitor is installed. Open it from the Start menu.' } else { Write-Host "The installer stopped with code $($p.ExitCode)." }
  } finally { Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue }
}
