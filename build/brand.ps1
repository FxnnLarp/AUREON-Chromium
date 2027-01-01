param([Parameter(Mandatory=$true)][string]$Source)
$ErrorActionPreference = 'Stop'
$file = Join-Path $Source 'chrome/app/theme/chromium/BRANDING'
$content = Get-Content -LiteralPath $file -Raw
$names = @{
  PRODUCT_FULLNAME = 'AUREON'
  PRODUCT_SHORTNAME = 'AUREON'
  PRODUCT_INSTALLER_FULLNAME = 'AUREON Installer'
  PRODUCT_INSTALLER_SHORTNAME = 'AUREON Installer'
}
foreach ($key in $names.Keys) {
  $pattern = "(?m)^$key=.*$"
  if ([regex]::Matches($content, $pattern).Count -ne 1) { throw "Missing or ambiguous branding field: $key" }
  $content = [regex]::Replace($content, $pattern, "$key=$($names[$key])")
}
[IO.File]::WriteAllText($file, $content, [Text.UTF8Encoding]::new($false))

& python3 (Join-Path $PSScriptRoot 'aureon/apply_ui.py') $Source
if ($LASTEXITCODE -ne 0) { throw 'AUREON native UI integration failed.' }
