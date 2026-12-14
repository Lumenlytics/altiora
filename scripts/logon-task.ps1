# Registers (or removes) the Windows task that starts the Altiora app at logon,
# so the clock (PR watcher, job limit, wake queue) is always on.
#
#   powershell -ExecutionPolicy Bypass -File scripts\logon-task.ps1            register and start it now
#   powershell -ExecutionPolicy Bypass -File scripts\logon-task.ps1 -Remove    take it away
#
# Task Scheduler's defaults would stop it after 3 days, skip it on battery and
# show a console window. All three are set here.

param([switch]$Remove)

$name = 'Altiora app'
if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Removed the '$name' task."
  return
}

$repo = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $PSScriptRoot 'start-hidden.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`"" -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -MultipleInstances IgnoreNew -Hidden
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Output "Registered '$name': starts the app hidden at every logon, no time limit, runs on battery. Started it now."
Write-Output "Check it: open http://localhost:4417, or run: node `"$repo\bin\altiora.js`" doctor"
