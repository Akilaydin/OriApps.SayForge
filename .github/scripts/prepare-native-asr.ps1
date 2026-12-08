# Fetch only the pinned upstream binary; models are never bundled.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$version = '0.6.0'
$asset = "transcribe-native-$version-windows-x86_64-cpu-vulkan.tar.gz"
$sha = 'd30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f'
$work = Join-Path $root 'target/transcribe-native'
$archive = Join-Path $work $asset
$destination = Join-Path $root 'client/src-tauri/transcribe-libs'
New-Item -ItemType Directory -Force $work | Out-Null
if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) {
    Invoke-WebRequest -Uri "https://github.com/handy-computer/transcribe.cpp/releases/download/v$version/$asset" -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) { throw 'Native ASR archive SHA-256 mismatch.' }
$stage = Join-Path $work ([guid]::NewGuid().ToString())
New-Item -ItemType Directory $stage | Out-Null
try {
    tar -xzf $archive -C $stage
    if ($LASTEXITCODE -ne 0) { throw 'Native ASR extraction failed.' }
    $source = Join-Path $stage 'transcribe-native-windows-x86_64-cpu-vulkan'
    $contract = Get-Content (Join-Path $source 'contract.json') -Raw | ConvertFrom-Json
    if ($contract.version -ne $version -or $contract.header_hash -ne 'bbf5386cbd965136') { throw 'Unexpected native ASR ABI.' }
    if (!(Test-Path (Join-Path $source 'transcribe.dll'))) { throw 'Native ASR DLL is missing.' }
    if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
    Move-Item -LiteralPath $source -Destination $destination
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
Write-Output "Prepared transcribe.cpp $version (CPU/Vulkan) with verified SHA-256."
