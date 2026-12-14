# Publishes Character Wheel: pushes to GitHub, then deploys to Firebase Hosting (https://lifeforge.web.app).
# Usage: ./deploy.ps1 [-Repo character-wheel]
# Note: GitHub Pages on a free account needs a PUBLIC repo. Only the app code is public:
# your logged data lives in your browser and is never in the repo.
param([string]$Repo = "character-wheel")
# Windows PowerShell 5.1 turns native stderr into terminating errors under "Stop",
# so native commands are checked by exit code instead.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot

function Invoke-Native([scriptblock]$Cmd, [string]$What) {
  & $Cmd
  if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: $What (exit $LASTEXITCODE)" -ForegroundColor Red; exit 1 }
}
function Test-Native([scriptblock]$Cmd) {
  $null = & $Cmd 2>&1
  return ($LASTEXITCODE -eq 0)
}

if (-not (Test-Native { gh auth status })) { Write-Host "Run 'gh auth login' first." -ForegroundColor Red; exit 1 }
$owner = (gh api user --jq .login).Trim()

Write-Host "[1/4] Running tests..." -ForegroundColor Cyan
Invoke-Native { node --test test/ } "tests"

Write-Host "[2/4] Preparing git..." -ForegroundColor Cyan
if (-not (Test-Path .git)) { Invoke-Native { git init -b main } "git init" }
git add -A
if (-not (Test-Native { git diff --cached --quiet })) { Invoke-Native { git commit -m "Deploy Character Wheel" } "git commit" }

Write-Host "[3/4] Pushing to github.com/$owner/$Repo ..." -ForegroundColor Cyan
if (-not (Test-Native { gh repo view "$owner/$Repo" })) {
  if (Test-Native { git remote get-url origin }) { git remote remove origin }
  Invoke-Native { gh repo create $Repo --public --source . --remote origin --push --description "Life OS character sheet PWA" } "repo create"
} else {
  if (-not (Test-Native { git remote get-url origin })) { git remote add origin "https://github.com/$owner/$Repo.git" }
  Invoke-Native { git push -u origin main } "git push"
}

Write-Host "[4/4] Publishing to Firebase Hosting (lifeforge.web.app)..." -ForegroundColor Cyan
$env:npm_config_loglevel = "error"
Invoke-Native { npx.cmd --yes firebase-tools@13 deploy --only firestore:rules } "firestore rules deploy"
Invoke-Native { npx.cmd --yes firebase-tools@13 deploy --only hosting } "firebase hosting deploy"
Write-Host "`nDone. Live at: https://lifeforge.web.app" -ForegroundColor Green
Write-Host "(GitHub Pages also updates from the push and shows the 'we've moved' notice.)"
