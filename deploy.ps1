# Publishes Character Wheel to GitHub Pages.
# Usage: ./deploy.ps1 [-Repo character-wheel]
# Note: GitHub Pages on a free account needs a PUBLIC repo. Only the app code is public:
# your logged data lives in your browser and is never in the repo.
param([string]$Repo = "character-wheel")
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

gh auth status | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Run 'gh auth login' first." }
$owner = gh api user --jq .login

Write-Host "[1/4] Running tests..." -ForegroundColor Cyan
node --test test/
if ($LASTEXITCODE -ne 0) { throw "Tests failed, not deploying." }

Write-Host "[2/4] Preparing git..." -ForegroundColor Cyan
if (-not (Test-Path .git)) { git init -b main | Out-Null }
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -m "Deploy Character Wheel" | Out-Null }

Write-Host "[3/4] Creating/pushing github.com/$owner/$Repo ..." -ForegroundColor Cyan
gh repo view "$owner/$Repo" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  gh repo create $Repo --public --source . --remote origin --push --description "Life OS character sheet PWA"
} else {
  if (-not (git remote 2>$null | Select-String -Quiet "origin")) { git remote add origin "https://github.com/$owner/$Repo.git" }
  git push -u origin main
}

Write-Host "[4/4] Enabling GitHub Pages..." -ForegroundColor Cyan
gh api "repos/$owner/$Repo/pages" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  gh api -X POST "repos/$owner/$Repo/pages" -f "source[branch]=main" -f "source[path]=/" | Out-Null
}

$url = "https://$owner.github.io/$Repo/"
Write-Host "`nDone. Live in ~1-2 minutes at: $url" -ForegroundColor Green
Write-Host "Check build status: gh api repos/$owner/$Repo/pages/builds/latest --jq .status"
