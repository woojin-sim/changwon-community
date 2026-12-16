#requires -Version 5.1
# Writes the dedicated MIDHIGH test accounts A/B to the Git-ignored .env.test.local.
# Run it yourself in a local terminal; values are read as secure input and never echoed.
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root '.env.test.local'

Push-Location $root
try {
  git check-ignore -q -- '.env.test.local'
  if ($LASTEXITCODE -ne 0) { throw '.env.test.local is not ignored by Git. Aborting.' }
} finally { Pop-Location }

if ((Test-Path -LiteralPath $target) -and -not $Force) {
  throw '.env.test.local already exists. Re-run with -Force to replace it.'
}

function Read-Plain([string]$label, [bool]$secret) {
  if ($secret) {
    $secure = Read-Host $label -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  } else {
    $value = Read-Host $label
  }
  $value = $value.Trim()
  if (-not $value) { throw "$label is required." }
  if ($value -match '[\r\n]') { throw "$label must be a single line." }
  return $value
}

$lines = @(
  "MIDHIGH_TEST_USER_A_EMAIL=$(Read-Plain 'Test account A email' $false)",
  "MIDHIGH_TEST_USER_A_PASSWORD=$(Read-Plain 'Test account A password' $true)",
  "MIDHIGH_TEST_USER_B_EMAIL=$(Read-Plain 'Test account B email' $false)",
  "MIDHIGH_TEST_USER_B_PASSWORD=$(Read-Plain 'Test account B password' $true)"
)
[IO.File]::WriteAllText($target, ($lines -join "`n") + "`n", (New-Object Text.UTF8Encoding($false)))
Write-Output 'Saved .env.test.local (Git-ignored). Values were not printed.'
