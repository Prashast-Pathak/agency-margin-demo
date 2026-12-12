param([string]$AppDir = (Resolve-Path "$PSScriptRoot\..").Path)
$envFile = Join-Path $AppDir ".env"
if (!(Test-Path $envFile)) {
  $api = [Convert]::ToHexString((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
  $enc = [Convert]::ToHexString((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
  "NODE_ENV=production`nPORT=8787`nBIND_HOST=127.0.0.1`nAPI_TOKEN=$api`nTOKEN_ENC_KEY=$enc" | Set-Content -Path $envFile -Encoding utf8
}
Push-Location $AppDir
npm install --omit=dev
Pop-Location
$node = (Get-Command node).Source
$nssm = Get-Command nssm -ErrorAction SilentlyContinue
if ($nssm) {
  & $nssm.Source install MarginBrief $node
  & $nssm.Source set MarginBrief AppDirectory $AppDir
  & $nssm.Source set MarginBrief AppParameters "--disable-warning=ExperimentalWarning `"$AppDir\src\server.ts`""
  & $nssm.Source set MarginBrief Start SERVICE_AUTO_START
  & $nssm.Source start MarginBrief
  Write-Output "MarginBrief Windows service installed through NSSM. Open http://127.0.0.1:8787."
} else {
  $action = New-ScheduledTaskAction -Execute "npm.cmd" -Argument "start" -WorkingDirectory $AppDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  Register-ScheduledTask -TaskName "MarginBrief" -Action $action -Trigger $trigger -Description "MarginBrief local agency intelligence" -Force | Out-Null
  Start-ScheduledTask -TaskName "MarginBrief"
  Write-Warning "NSSM was not found; installed a durable per-user startup task instead. Install NSSM and rerun this script if Windows Service Control Manager integration is required."
  Write-Output "MarginBrief started. Open http://127.0.0.1:8787."
}
