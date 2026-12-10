param(
  [Parameter(Mandatory=$true)][string]$Version,
  [Parameter(Mandatory=$true)][string]$ListenAddress,
  [ValidateRange(1,65535)][int]$Port = 47779,
  [string]$DataRoot = (Join-Path $env:USERPROFILE '.mibo-host'),
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'EasyMint\MiBo'),
  [string]$TaskName = 'EasyMint-MiBo',
  [ValidateSet('cloud','lan','local')][string]$DeploymentMode
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()

$bundleVersion = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'version') -Raw).Trim()
$runtimeId = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime-id') -Raw).Trim()
if ($bundleVersion -ne $Version -or $runtimeId -notmatch '^[0-9A-Za-z][0-9A-Za-z.-]{0,100}$' -or -not $runtimeId.StartsWith($Version + '-')) {
  throw 'MiBo bundle version does not match the installing EasyMint version.'
}

if ($ListenAddress -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -or
    -not (Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ListenAddress -ErrorAction SilentlyContinue)) {
  throw 'Select a private IPv4 address assigned to this Windows computer.'
}
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
& $node --no-warnings -e "require('node:sqlite')"
if ($LASTEXITCODE -ne 0) { throw 'The Windows account needs Node.js with node:sqlite support.' }

$versions = Join-Path $InstallRoot 'versions'
$runtime = Join-Path $versions $runtimeId
$entry = Join-Path $runtime 'mibo-host.cjs'
$resources = Join-Path $runtime 'resources'
$tls = Join-Path (Join-Path $DataRoot 'lan-tls') $ListenAddress
$cert = Join-Path $tls 'cert.pem'
$key = Join-Path $tls 'key.pem'
$url = 'https://{0}:{1}' -f $ListenAddress,$Port
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name

function Quote-Argument([string]$Value) {
  return "'" + $Value.Replace("'", "''") + "'"
}

function Get-LaunchArguments([string]$Mode) {
  $launchArguments = @($node,$entry,'serve','--root',$DataRoot,'--resources',$resources,'--version',$Version,
    '--host',$ListenAddress,'--port',[string]$Port,'--cert',$cert,'--key',$key)
  if ($Mode) { $launchArguments += @('--deployment-mode',$Mode) }
  $launch = '& ' + (($launchArguments | ForEach-Object { Quote-Argument $_ }) -join ' ')
  $launch += [Environment]::NewLine + 'exit $LASTEXITCODE'
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($launch))
  return '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' + $encoded
}

$powershell = Join-Path $PSHOME 'powershell.exe'
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$arguments = Get-LaunchArguments $(if ($DeploymentMode) { $DeploymentMode.ToLowerInvariant() } else { '' })
# Omitting the mode never changes an existing task, including one from an older installer.
$accepted = @($arguments)
if (!$DeploymentMode -and $existing) {
  $accepted += @((Get-LaunchArguments 'lan'), (Get-LaunchArguments 'cloud'), (Get-LaunchArguments 'local'))
}
if ($existing -and ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ne $powershell -or
    $existing.Actions[0].WorkingDirectory -ne $runtime -or $existing.Actions[0].Arguments -cnotin $accepted)) {
  throw 'A Windows MiBo task is already configured for a different runtime or address. Connect to that host or stop its existing deployment before replacing it.'
}

if (!(Test-Path -LiteralPath $runtime -PathType Container)) {
  & $node (Join-Path $PSScriptRoot 'install-runtime.cjs') --check
  if ($LASTEXITCODE -ne 0) { throw 'npm is missing or cannot start for this Windows SSH account.' }
  New-Item -ItemType Directory -Force -Path $versions | Out-Null
  $stage = Join-Path $InstallRoot ('.install-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $stage | Out-Null
  try {
    foreach ($name in @('package.json','package-lock.json','scripts','resources','mibo-host.cjs','install-runtime.cjs')) {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $stage -Recurse
    }
    & $node (Join-Path $stage 'install-runtime.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Installing the locked MiBo dependencies on this Windows account failed.' }
    Move-Item -LiteralPath $stage -Destination $runtime
  } finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse }
  }
}

$hasCert = Test-Path -LiteralPath $cert -PathType Leaf
$hasKey = Test-Path -LiteralPath $key -PathType Leaf
if ($hasCert -ne $hasKey) { throw 'The existing MiBo TLS certificate or key is incomplete.' }
if (!$hasCert) {
  New-Item -ItemType Directory -Force -Path $tls | Out-Null
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'cert.pem') -Destination $cert
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'key.pem') -Destination $key
}

$registered = $false
try {
  if (!$existing) {
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $runtime
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Trigger $trigger -Settings $settings | Out-Null
    $registered = $true
  }
  if (!$existing -or $existing.State -ne 'Running') { Start-ScheduledTask -TaskName $TaskName }
  $env:EASYMINT_MIBO_HEALTH_URL = $url
  & $node $entry health --root $DataRoot --host $ListenAddress --port $Port --cert $cert | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'The MiBo task did not become reachable. Check the Windows console login and listening port.' }
} catch {
  if ($registered) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  throw
}
Write-Output ('MIBO_WINDOWS_READY=' + (@{
  url = $url
  certificate = [IO.File]::ReadAllText($cert)
} | ConvertTo-Json -Compress))
