param(
  [Parameter(Mandatory=$true)][string]$Version,
  [Parameter(Mandatory=$true)][string]$ListenAddress,
  [ValidateRange(1,65535)][int]$Port = 47779,
  [string]$DataRoot = (Join-Path $env:USERPROFILE '.mibo-host'),
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'EasyMint\MiBo'),
  [string]$TaskName = 'EasyMint-MiBo',
  [ValidateSet('cloud','lan','local')][string]$DeploymentMode,
  [switch]$BridgeExisting,
  [string]$ExpectedInstanceId,
  [string]$ExpectedWorkerVersion
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()

$bundleVersion = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'version') -Raw).Trim()
$runtimeId = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime-id') -Raw).Trim()
if ($bundleVersion -cne $Version -or $Version -notmatch '^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?$' -or
    !$runtimeId.StartsWith($Version + '-') -or $runtimeId.Substring($Version.Length + 1) -cnotmatch '^[0-9a-f]{12}$') {
  throw 'MiBo bundle version does not match the requested MiBo version.'
}

if ($ListenAddress -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -or
    -not (Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ListenAddress -ErrorAction SilentlyContinue)) {
  throw 'Select a private IPv4 address assigned to this Windows computer.'
}
# Windows PowerShell can return every node.exe on PATH. Use the same first
# application that invoking node.exe normally resolves to.
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $node --no-warnings -e "require('node:sqlite')"
if ($LASTEXITCODE -ne 0) { throw 'The Windows account needs Node.js with node:sqlite support.' }

$versions = Join-Path $InstallRoot 'versions'
$runtime = Join-Path $versions $runtimeId
$entry = Join-Path $runtime 'mibo-host.cjs'
$tls = Join-Path (Join-Path $DataRoot 'lan-tls') $ListenAddress
$cert = Join-Path $tls 'cert.pem'
$key = Join-Path $tls 'key.pem'
$url = 'https://{0}:{1}' -f $ListenAddress,$Port
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$user = $identity.Name

function Quote-Argument([string]$Value) {
  return "'" + $Value.Replace("'", "''") + "'"
}

function Get-LaunchArguments([string]$Mode, [string]$RuntimePath = $runtime, [string]$RuntimeVersion = $Version) {
  $launchArguments = @($node,(Join-Path $RuntimePath 'mibo-host.cjs'),'serve','--root',$DataRoot,
    '--resources',(Join-Path $RuntimePath 'resources'),'--version',$RuntimeVersion,
    '--host',$ListenAddress,'--port',[string]$Port,'--cert',$cert,'--key',$key)
  if ($Mode) { $launchArguments += @('--deployment-mode',$Mode) }
  $launch = '& ' + (($launchArguments | ForEach-Object { Quote-Argument $_ }) -join ' ')
  $launch += [Environment]::NewLine + 'exit $LASTEXITCODE'
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($launch))
  return '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' + $encoded
}

$powershell = Join-Path $PSHOME 'powershell.exe'
$taskPath = '\'
$existing = Get-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -ErrorAction SilentlyContinue
$arguments = Get-LaunchArguments $(if ($DeploymentMode) { $DeploymentMode.ToLowerInvariant() } else { '' })
# Omitting the mode never changes an existing task, including one from an older installer.
$accepted = @($arguments)
if (!$DeploymentMode -and $existing) {
  $accepted += @((Get-LaunchArguments 'lan'), (Get-LaunchArguments 'cloud'), (Get-LaunchArguments 'local'))
}
if ($BridgeExisting -and !$existing) { throw 'No existing Windows MiBo task to bridge. Use the original deployment account.' }
$previousAction = $null
if ($existing) {
  if ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ne $powershell) {
    throw 'The existing Windows task uses a custom launcher. Update it from the original deployment environment.'
  }
  $taskUser = $existing.Principal.UserId
  try {
    $taskSid = if ($taskUser -match '^S-1-') { $taskUser } else {
      [Security.Principal.NTAccount]::new($taskUser).Translate([Security.Principal.SecurityIdentifier]).Value
    }
  } catch { throw 'Cannot verify the existing task owner. Use the original Windows account.' }
  if ($taskSid -ne $identity.User.Value -or $existing.Principal.RunLevel -ne 'Limited' -or
      $existing.Principal.LogonType -ne 'Interactive' -or $existing.State -notin @('Ready','Running')) {
    throw 'The existing Windows task does not match the standard user-level deployment.'
  }
  $action = $existing.Actions[0]
  if ($action.WorkingDirectory -ne $runtime -or $action.Arguments -cnotin $accepted) {
    if (!$BridgeExisting) {
      throw 'An older or different MiBo task exists. A standard pre-update task must be bridged explicitly.'
    }
    $old = $action.WorkingDirectory
    if (!$old -or (Split-Path -Parent $old) -ne $versions -or !(Test-Path -LiteralPath $old -PathType Container) -or
        ((Get-Item -LiteralPath $old).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        !(Test-Path -LiteralPath (Join-Path $old 'mibo-host.cjs') -PathType Leaf)) {
      throw 'Cannot verify the original Windows MiBo runtime directory.'
    }
    $match = [regex]::Match((Split-Path -Leaf $old),'^(\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?)-[0-9a-f]{12}$')
    if (!$match.Success) { throw 'Cannot verify the original Windows MiBo runtime version.' }
    $oldVersion = $match.Groups[1].Value
    # Explicit launcher migration is required when the installed launcher
    # predates service recovery. Merely replacing its supervised worker is insufficient.
    $legacy = [version](($oldVersion -split '-')[0]) -lt [version]'0.2.2' -or
      $oldVersion -in @('1.9.0','1.9.1','1.10.0','1.10.1')
    $refresh = $ExpectedInstanceId -and $ExpectedWorkerVersion
    if ($refresh) {
      if ($ExpectedInstanceId -notmatch '^[0-9a-fA-F-]{36}$' -or $ExpectedWorkerVersion -notmatch '^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?$') {
        throw 'Invalid existing MiBo identity or version.'
      }
      $verify = 'const fs=require("node:fs"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");const [root,id,expected,version,base,old]=process.argv.slice(1);const db=new DatabaseSync(path.join(root,"mibo-links.sqlite"),{readOnly:true});if(db.prepare("SELECT id FROM instance").get()?.id!==id)process.exit(1);db.close();const semver=require(require.resolve("semver",{paths:[old]}));let state;try{state=JSON.parse(fs.readFileSync(path.join(root,".mibo-host-updates","state.json"),"utf8"))}catch(e){if(e.code!=="ENOENT")throw e;}if(state&&["preparing","restarting"].includes(state.phase))process.exit(1);const current=state?.active&&semver.gt(state.active.version,base)?state.active.version:base;if(current!==expected||semver.lt(version,current)||semver.lt(version,base))process.exit(1);'
      # Windows PowerShell 5.1's native argv marshalling strips embedded double
      # quotes from a raw -e program. Pass the program as UTF-8 base64 instead.
      $verifyEncoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($verify))
      function Confirm-ExistingLauncher {
        & $node --no-warnings -e 'eval(Buffer.from(process.argv.splice(1,1)[0],''base64'').toString(''utf8''))' $verifyEncoded $DataRoot $ExpectedInstanceId $ExpectedWorkerVersion $Version $oldVersion $old
        if ($LASTEXITCODE -ne 0) { throw 'Cannot confirm the existing MiBo instance and committed runtime, or an update is in progress.' }
      }
      Confirm-ExistingLauncher
    }
    if ((!$legacy -and !$refresh) -or [version](($Version -split '-')[0]) -lt [version]'0.2.2') {
      throw 'This task does not need the legacy bridge. Update via MiBo settings.'
    }
    $found = $false
    $modes = if ($DeploymentMode) { @($DeploymentMode.ToLowerInvariant()) } else { @('','lan','cloud','local') }
    foreach ($mode in $modes) {
      if ($action.Arguments -ceq (Get-LaunchArguments $mode $old $oldVersion)) {
        $arguments = Get-LaunchArguments $mode
        $found = $true
        break
      }
    }
    if (!$found) {
      throw 'The existing Windows task does not match the selected address, port, data root, or deployment mode. Do not replace its configuration.'
    }
    if (!(Test-Path -LiteralPath $cert -PathType Leaf) -or !(Test-Path -LiteralPath $key -PathType Leaf)) {
      throw 'The existing TLS certificate or key is unavailable. The bridge does not replace them.'
    }
    $previousAction = $action
  }
}

if (!(Test-Path -LiteralPath $runtime -PathType Container)) {
  & $node (Join-Path $PSScriptRoot 'install-runtime.cjs') --check
  if ($LASTEXITCODE -ne 0) { throw 'npm is missing or cannot start for this Windows SSH account.' }
  New-Item -ItemType Directory -Force -Path $versions | Out-Null
  $stage = Join-Path $InstallRoot ('.install-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $stage | Out-Null
  try {
    foreach ($name in @('package.json','package-lock.json','scripts','resources','mibo-host.cjs','install-runtime.cjs','version','runtime-id','runtime-components.json')) {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $stage -Recurse
    }
    & $node (Join-Path $stage 'install-runtime.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Installing the locked MiBo dependencies on this Windows account failed.' }
    Move-Item -LiteralPath $stage -Destination $runtime
  } finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse }
  }
}
& $node $entry check-runtime | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The selected MiBo runtime failed its offline tool check.' }

$hasCert = Test-Path -LiteralPath $cert -PathType Leaf
$hasKey = Test-Path -LiteralPath $key -PathType Leaf
if ($hasCert -ne $hasKey) { throw 'The existing MiBo TLS certificate or key is incomplete.' }
if (!$hasCert) {
  New-Item -ItemType Directory -Force -Path $tls | Out-Null
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'cert.pem') -Destination $cert
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'key.pem') -Destination $key
}

$registered = $false
$previouslyRunning = $existing -and $existing.State -eq 'Running'
$stopped = $false
$replaced = $false
# Stop-ScheduledTask may terminate PowerShell without terminating its Node
# listener. Identify the exact task runtime, instance root, port and owner first.
function Get-TaskLauncher([string]$RuntimePath) {
  $entryPattern = [regex]::Escape((Join-Path $RuntimePath 'mibo-host.cjs'))
  $rootPattern = [regex]::Escape($DataRoot)
  $portPattern = [regex]::Escape([string]$Port)
  $launchers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.ExecutablePath -eq $node -and
    $_.CommandLine -match ('(?:^|\s)"?{0}"?\s+"?serve"?(?:\s|$)' -f $entryPattern) -and
    $_.CommandLine -match ('(?:^|\s)"?--root"?\s+"?{0}"?(?:\s|$)' -f $rootPattern) -and
    $_.CommandLine -match ('(?:^|\s)"?--port"?\s+"?{0}"?(?:\s|$)' -f $portPattern)
  })
  if ($launchers.Count -gt 1) { throw 'Multiple possible MiBo launchers; cannot confirm the original process.' }
  if ($launchers.Count -eq 1) {
    $owner = Invoke-CimMethod -InputObject $launchers[0] -MethodName GetOwnerSid
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $identity.User.Value) {
      throw 'The existing launcher does not belong to the deployment account.'
    }
    return $launchers[0]
  }
}
function Stop-TaskLauncher([string]$RuntimePath) {
  $launcher = Get-TaskLauncher $RuntimePath
  Stop-ScheduledTask -TaskName $TaskName -TaskPath $taskPath
  if ($launcher) {
    $alive = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $launcher.ProcessId) -ErrorAction SilentlyContinue
    if ($alive -and $alive.CreationDate -eq $launcher.CreationDate -and $alive.CommandLine -ceq $launcher.CommandLine) {
      Stop-Process -Id $launcher.ProcessId -Force
    }
  }
}
function Wait-HostHealth([string]$HostEntry) {
  # The launcher can wait on a 30-second stale runtime lock, then the
  # worker has its own readiness window. A transient 503 is not a failure.
  $deadline = (Get-Date).AddSeconds(90)
  do {
    # PowerShell 5.1 promotes redirected native stderr to NativeCommandError
    # under Stop. A health probe is a native executable with an exit receipt.
    $preference = $ErrorActionPreference
    try {
      $ErrorActionPreference = 'Continue'
      & $node $HostEntry health --root $DataRoot --host $ListenAddress --port $Port --cert $cert 2>$null | Out-Null
      $exitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $preference }
    if ($exitCode -eq 0) { return $true }
    if ((Get-ScheduledTask -TaskName $TaskName -TaskPath $taskPath).State -eq 'Ready' -and
        !(Get-TaskLauncher (Split-Path -Parent $HostEntry))) { return $false }
    if ((Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  } while ((Get-Date) -lt $deadline)
  return $false
}
function Wait-TaskStopped {
  for ($i = 0; $i -lt 30; $i++) {
    $task = Get-ScheduledTask -TaskName $TaskName -TaskPath $taskPath
    if ($task.State -eq 'Ready' -and !(Get-NetTCPConnection -LocalAddress $ListenAddress -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}
try {
  if ($previousAction) {
    if ($refresh) { Confirm-ExistingLauncher }
    if ($previouslyRunning) {
      Stop-TaskLauncher $previousAction.WorkingDirectory
      $stopped = $true
      # An open socket from the old worker is not proof of the new worker's health.
      if (!(Wait-TaskStopped)) { throw 'The previous MiBo worker did not stop. The scheduled task was not changed.' }
    }
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $runtime
    Set-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -Action $action | Out-Null
    $replaced = $true
  } elseif (!$existing) {
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $runtime
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -Action $action -Principal $principal -Trigger $trigger -Settings $settings | Out-Null
    $registered = $true
  }
  if ($replaced -or !$previouslyRunning) { Start-ScheduledTask -TaskName $TaskName -TaskPath $taskPath }
  $env:EASYMINT_MIBO_HEALTH_URL = $url
  if (!(Wait-HostHealth $entry)) { throw 'The MiBo task did not become reachable. Check the Windows console login and listening port.' }
} catch {
  if ($registered) {
    Stop-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -Confirm:$false
  } elseif ($previousAction) {
    try {
      if ($replaced) {
        Stop-TaskLauncher $runtime
        Set-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -Action $previousAction | Out-Null
        if (!(Wait-TaskStopped)) { throw 'The new worker did not stop. The original task action is restored but its restart cannot be confirmed.' }
      }
      if ($stopped -and !$refresh) {
        if (!(Wait-TaskStopped)) { throw 'The original task has not fully stopped; do not start another copy.' }
        Start-ScheduledTask -TaskName $TaskName -TaskPath $taskPath
        if (!(Wait-HostHealth (Join-Path $previousAction.WorkingDirectory 'mibo-host.cjs'))) {
          throw 'The original task action is restored but its worker is not reachable.'
        }
      }
    } catch { throw ('Could not restore the previous Windows MiBo task. Use the original deployment environment. ' + $_.Exception.Message) }
  }
  throw
}
Write-Output ('MIBO_WINDOWS_READY=' + (@{
  url = $url
  certificate = [IO.File]::ReadAllText($cert)
} | ConvertTo-Json -Compress))
