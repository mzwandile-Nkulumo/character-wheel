# One-time setup: switches on Groups and Accounts by connecting the app to a free Firebase project.
# Usage: ./setup-firebase.ps1 [-ProjectId character-wheel-xxxx] [-Location africa-south1]
# Afterwards run ./deploy.ps1 to publish.
param(
  [string]$ProjectId = "",
  [string]$Location = "africa-south1"   # Firestore region (Johannesburg). e.g. eur3, nam5, europe-west1
)
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot

function Invoke-Native([scriptblock]$Cmd, [string]$What) {
  & $Cmd
  if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: $What (exit $LASTEXITCODE)" -ForegroundColor Red; exit 1 }
}
function fb { npx --yes firebase-tools@13 @args }

Write-Host "[1/6] Firebase login (a browser window opens)..." -ForegroundColor Cyan
Invoke-Native { fb login } "firebase login"

if (-not $ProjectId) {
  $suffix = -join ((97..122) + (48..57) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
  $ProjectId = "character-wheel-$suffix"
}

Write-Host "[2/6] Project $ProjectId..." -ForegroundColor Cyan
$projects = (fb projects:list --json | Out-String) | ConvertFrom-Json
if ($projects.result | Where-Object { $_.projectId -eq $ProjectId }) {
  Write-Host "  exists, reusing it"
} else {
  Invoke-Native { fb projects:create $ProjectId --display-name "Character Wheel" } "create project (if this fails, create it at https://console.firebase.google.com and rerun with -ProjectId <id>)"
}
"{`"projects`":{`"default`":`"$ProjectId`"}}" | Out-File -Encoding ascii .firebaserc

Write-Host "[3/6] Web app + config..." -ForegroundColor Cyan
$apps = (fb apps:list WEB --project $ProjectId --json | Out-String) | ConvertFrom-Json
$app = $apps.result | Select-Object -First 1
if (-not $app) {
  Invoke-Native { fb apps:create WEB "Character Wheel" --project $ProjectId } "create web app"
  $apps = (fb apps:list WEB --project $ProjectId --json | Out-String) | ConvertFrom-Json
  $app = $apps.result | Select-Object -First 1
}
$cfg = ((fb apps:sdkconfig WEB $app.appId --project $ProjectId --json | Out-String) | ConvertFrom-Json).result.sdkConfig
if (-not $cfg.apiKey) { Write-Host "FAILED: could not read the web app config" -ForegroundColor Red; exit 1 }
$js = @"
// Firebase web config. These values are public by design (they identify the project, they are
// not secrets). Access is enforced by firestore.rules. Written by setup-firebase.ps1.
export const firebaseConfig = {
  apiKey: '$($cfg.apiKey)',
  authDomain: '$($cfg.authDomain)',
  projectId: '$($cfg.projectId)',
  storageBucket: '$($cfg.storageBucket)',
  messagingSenderId: '$($cfg.messagingSenderId)',
  appId: '$($cfg.appId)',
};
"@
[IO.File]::WriteAllText("$PSScriptRoot\js\firebase-config.js", $js)
Write-Host "  wrote js/firebase-config.js"

Write-Host "[4/6] Firestore database ($Location)..." -ForegroundColor Cyan
$null = fb firestore:databases:get "(default)" --project $ProjectId 2>&1
if ($LASTEXITCODE -ne 0) {
  Invoke-Native { fb firestore:databases:create "(default)" --location $Location --project $ProjectId } "create Firestore database"
} else { Write-Host "  exists" }

Write-Host "[5/6] Security rules..." -ForegroundColor Cyan
Invoke-Native { fb deploy --only firestore:rules --project $ProjectId } "deploy rules"

Write-Host "[6/6] Sign-in providers (manual, 1 minute)" -ForegroundColor Cyan
$url = "https://console.firebase.google.com/project/$ProjectId/authentication/providers"
Write-Host "  In the page that opens: Get started -> enable 'Anonymous' -> enable 'Email/Password'."
Start-Process $url
Write-Host ""
Write-Host "Done. Now run ./deploy.ps1 to publish the connected app." -ForegroundColor Green
