# -------------------------------------------------------------
# Builds the website, admin panel and API, and packages them as zip files
# ready to upload to InMotion cPanel (File Manager -> Upload -> Extract).
#
#   powershell -ExecutionPolicy Bypass -File scripts\package-inmotion.ps1
#   (or: npm run package:inmotion)
#
# Output (deploy-build\):
#   public_html.zip  -> extract into /home/<user>/public_html            (kayaldentalcare.com)
#   admin.zip        -> extract into the admin subdomain's document root (admin.kayaldentalcare.com)
#   kayal-api.zip    -> extract into /home/<user>/kayal-api               (Node.js app, URL /api)
# The API's .env is NOT included - upload server\.env.production separately and rename it to .env.
# -------------------------------------------------------------
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'deploy-build'

function Invoke-Step([string]$dir, [string]$cmd) {
  Write-Host "`n>> [$dir] $cmd" -ForegroundColor Cyan
  Push-Location (Join-Path $root $dir)
  try {
    cmd /c $cmd
    if ($LASTEXITCODE -ne 0) { throw "'$cmd' failed in $dir (exit $LASTEXITCODE)" }
  } finally { Pop-Location }
}

# Zip the CONTENTS of $srcDir (including dotfiles such as .htaccess) using Windows' bsdtar,
# which writes forward-slash paths that extract correctly on Linux.
function New-Zip([string]$srcDir, [string[]]$items, [string]$zipPath) {
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  if (-not $items) { $items = Get-ChildItem -LiteralPath $srcDir -Force | ForEach-Object { $_.Name } }
  # Never ship nested archives, env files or logs
  & tar.exe -a -c -f $zipPath --exclude '*.zip' --exclude '.env*' --exclude '*.log' -C $srcDir @items
  if ($LASTEXITCODE -ne 0) { throw "zip failed: $zipPath" }
  $mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
  Write-Host "  OK $(Split-Path -Leaf $zipPath) ($mb MB)" -ForegroundColor Green
}

New-Item -ItemType Directory -Force $out | Out-Null

# 1) Website
Invoke-Step 'client' 'npm install'
Invoke-Step 'client' 'npm run build'
# 2) Admin panel
Invoke-Step 'admin' 'npm install'
Invoke-Step 'admin' 'npm run build'
# 3) API (compiled to server\dist)
# --ignore-scripts avoids lifecycle scripts that can fail with EPERM while a dev server holds
# Prisma's engine file open. On the live server, "npx prisma generate" is run in ~/kayal-api.
# If you changed prisma\schema.prisma, stop the dev server and run "npx prisma generate" first.
Invoke-Step 'server' 'npm install --ignore-scripts'
Invoke-Step 'server' 'npx tsc'

Write-Host "`n>> Packaging" -ForegroundColor Cyan
New-Zip (Join-Path $root 'client\dist') $null (Join-Path $out 'public_html.zip')
New-Zip (Join-Path $root 'admin\dist') $null (Join-Path $out 'admin.zip')
New-Zip (Join-Path $root 'server') @('dist', 'prisma', 'data', 'package.json', 'package-lock.json') (Join-Path $out 'kayal-api.zip')

Write-Host "`nDone -> $out" -ForegroundColor Green
Write-Host 'Next: follow DEPLOY-INMOTION.md'
