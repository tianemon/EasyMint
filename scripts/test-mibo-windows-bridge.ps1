# Fixture-only: use the real installer and Node commands, never Task Scheduler or networking.
param([string]$Installer = (Join-Path $PSScriptRoot '../resources/mibo/install-windows.ps1'))
$ErrorActionPreference = 'Stop'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('em-mibo-task-fixtures-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null

function Get-ScheduledTask {
  param($TaskName,$TaskPath)
  if ($TaskName -ne 'Fixture-MiBo' -or $TaskPath -ne '\') { throw 'unexpected task selection' }
  $fixture.Task
}
function Get-NetIPAddress { param($AddressFamily,$IPAddress) $true }
function Get-NetTCPConnection {
  param($LocalAddress,$LocalPort,$State)
  if ($fixture.Releasing) { $fixture.Releasing = $false; return $true }
}
function Get-CimInstance { param($ClassName,$Filter) }
function Stop-ScheduledTask {
  param($TaskName,$TaskPath)
  $fixture.Releasing = ($scenario -eq 'health-fails' -and $fixture.Task.Actions[0].WorkingDirectory -eq $next)
  $fixture.Calls.Add('stop'); $fixture.Task.State = 'Ready'
}
function Start-ScheduledTask {
  param($TaskName,$TaskPath)
  if ($fixture.Releasing) { throw 'Cannot restart the original worker while the new one is releasing the port.' }
  $fixture.Calls.Add('start')
  # When the new fixture worker fails, its task has already exited. The
  # original worker can still be started and checked during recovery.
  $fixture.Task.State = if ($scenario -eq 'health-fails' -and $fixture.Task.Actions[0].WorkingDirectory -eq $next) { 'Ready' } else { 'Running' }
}
function Set-ScheduledTask {
  param($TaskName,$TaskPath,$Action)
  $fixture.Calls.Add('set')
  $fixture.Task.Actions = @($Action)
}
function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory)
  [pscustomobject]@{Execute=$Execute; Arguments=$Argument; WorkingDirectory=$WorkingDirectory}
}
function Register-ScheduledTask { throw 'bridge must not register another task' }
function Unregister-ScheduledTask { throw 'bridge must not remove the original task' }

try {
  foreach ($scenario in @('success','install-new','legacy-1.9.0','unsupported-1.8.0','health-fails','bad-runtime','custom-task','no-opt-in')) {
    $folder = Join-Path $scratch $scenario
    $bundle = Join-Path $folder 'bundle'
    $install = Join-Path $folder 'install'
    $data = Join-Path $folder 'data'
    $oldVersion = if ($scenario -eq 'legacy-1.9.0') {'1.9.0'} elseif ($scenario -eq 'unsupported-1.8.0') {'1.8.0'} else {'0.2.1'}
    $nextVersion = '0.2.2'
    $old = Join-Path $install "versions/$oldVersion-0123456789ab"
    $next = Join-Path $install "versions/$nextVersion-0123456789ab"
    $address = '192.168.99.100'
    $port = 47991
    $tls = Join-Path $data "lan-tls/$address"
    $cert = Join-Path $tls 'cert.pem'
    $key = Join-Path $tls 'key.pem'
    $staged = $scenario -eq 'install-new'
    foreach ($dir in @($bundle,$old,$tls)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    if (!$staged) { New-Item -ItemType Directory -Path $next -Force | Out-Null }
    $run = Join-Path $bundle 'install-windows.ps1'
    Copy-Item -LiteralPath $Installer -Destination $run
    Set-Content -LiteralPath (Join-Path $bundle 'version') -Value $nextVersion
    Set-Content -LiteralPath (Join-Path $bundle 'runtime-id') -Value "$nextVersion-0123456789ab"
    Set-Content -LiteralPath (Join-Path $old 'mibo-host.cjs') -Value 'if(process.argv[2]==="health")require("node:fs").writeFileSync(require("node:path").join(__dirname,"health-checked"),"ok")'
    $status = if ($scenario -eq 'health-fails') { 'health' } else { if ($scenario -eq 'bad-runtime') { 'check-runtime' } else { '' } }
    $candidate = if ($staged) {$bundle} else {$next}
    Set-Content -LiteralPath (Join-Path $candidate 'mibo-host.cjs') -Value ('process.exit(process.argv[2] === "' + $status + '" ? 19 : 0)')
    if ($staged) {
      foreach ($dir in @('scripts','resources')) { New-Item -ItemType Directory -Path (Join-Path $bundle $dir) | Out-Null }
      foreach ($file in @('package.json','package-lock.json')) { Set-Content -LiteralPath (Join-Path $bundle $file) -Value '{}' }
      Set-Content -LiteralPath (Join-Path $bundle 'install-runtime.cjs') -Value 'require(require("node:path").join(__dirname,"runtime-components.json"));'
      Set-Content -LiteralPath (Join-Path $bundle 'runtime-components.json') -Value '{"workerVersion":"0.2.2","guardVersion":"1.0.0"}'
    }
    Set-Content -LiteralPath $cert -Value 'fixture TLS certificate'
    Set-Content -LiteralPath $key -Value 'fixture TLS key'
    $stateFile = Join-Path $data 'instance.json'
    Set-Content -LiteralPath $stateFile -Value 'fixture instance and prior pairings'

    $oldArgs = @((Get-Command node.exe -CommandType Application | Select-Object -First 1).Source,(Join-Path $old 'mibo-host.cjs'),
      'serve','--root',$data,'--resources',(Join-Path $old 'resources'),'--version',$oldVersion,
      '--host',$address,'--port',[string]$port,'--cert',$cert,'--key',$key,'--deployment-mode','cloud')
    if ($scenario -eq 'custom-task') { $oldArgs += @('--extra','value') }
    $body = '& ' + (($oldArgs | ForEach-Object { "'" + $_.Replace("'","''") + "'" }) -join ' ')
    $body += [Environment]::NewLine + 'exit $LASTEXITCODE'
    $oldAction = [pscustomobject]@{
      Execute = Join-Path $PSHOME 'powershell.exe'
      Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($body))
      WorkingDirectory = $old
    }
    $fixture = @{
      Calls = [Collections.Generic.List[string]]::new(); Task = [pscustomobject]@{
        State = 'Running'
        Principal = [pscustomobject]@{ UserId=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; RunLevel='Limited'; LogonType='Interactive' }
        Triggers = 'fixture original triggers'; Actions = @($oldAction)
      }
    }
    $arguments = @{ Version=$nextVersion; ListenAddress=$address; Port=$port; DataRoot=$data; InstallRoot=$install;
      TaskName='Fixture-MiBo'; BridgeExisting=$scenario -ne 'no-opt-in' }
    $failure = $null
    try { $receipt = & $run @arguments } catch { $failure = $_ }

    if ($scenario -in @('success','install-new','legacy-1.9.0')) {
      if ($failure) { throw $failure }
      if (!$receipt.StartsWith('MIBO_WINDOWS_READY=') -or ($fixture.Calls -join ',') -ne 'stop,set,start' -or
          $fixture.Task.Actions[0].WorkingDirectory -ne $next) { throw 'bridge did not initially anchor the new supervisor' }
      $encoded = ($fixture.Task.Actions[0].Arguments -split ' ')[-1]
      $launch = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded))
      if (!$launch.Contains("'serve' '--root' '$data'") -or !$launch.Contains("'--deployment-mode' 'cloud'")) {
        throw 'bridge lost the original instance or deployment mode'
      }
      if ($staged -and !(Test-Path -LiteralPath (Join-Path $next 'runtime-components.json') -PathType Leaf)) {
        throw 'bridge omitted the installed component metadata'
      }
    } else {
      if (!$failure) { throw "expected failure in $scenario" }
      $calls = if ($scenario -eq 'health-fails') { 'stop,set,start,stop,set,start' } else { '' }
      if (($fixture.Calls -join ',') -ne $calls -or $fixture.Task.Actions[0].Arguments -ne $oldAction.Arguments) {
        throw "$scenario did not preserve the original task"
      }
      if ($scenario -eq 'health-fails' -and !(Test-Path -LiteralPath (Join-Path $old 'health-checked'))) {
        throw 'The failed bridge did not verify recovery with the original worker.'
      }
    }
    if ((Get-Content -LiteralPath $stateFile -Raw).Trim() -ne 'fixture instance and prior pairings' -or
        (Get-Content -LiteralPath $cert -Raw).Trim() -ne 'fixture TLS certificate' -or
        (Get-Content -LiteralPath $key -Raw).Trim() -ne 'fixture TLS key' -or
        $fixture.Task.Triggers -ne 'fixture original triggers') { throw "$scenario changed the original data or task settings" }
    Write-Output "Windows MiBo supervisor bridge fixture passed: $scenario"
  }
} finally {
  Remove-Item -LiteralPath $scratch -Recurse -Force
}
