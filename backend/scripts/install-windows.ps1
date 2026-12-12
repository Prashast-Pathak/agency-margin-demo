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
Write-Output "Install dependencies complete. Run backend\npm start as a Windows service wrapper, then open http://127.0.0.1:8787."
