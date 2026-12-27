# Run from a complete checkout on a Windows CI runner. No user database or project input.
# -StageOnly verifies all snapshots without starting Cargo. No user DB is used.
[CmdletBinding()]
param([switch]$StageOnly)
$ErrorActionPreference = 'Stop'
$repoDesktop = Join-Path (git -C $PSScriptRoot rev-parse --show-toplevel) "desktop"
$versions = [ordered]@{
    '1e5ac1f8b3a36b167ede1b56b20ed54c3a5bb1c5' = '7-10-9'
    'c8331eafd054a0fff565670def526a88e27811c6' = '9-15-11'
    'f4fde1edea78bf6dcfc4110a56f1f3f26bfdd290' = '9-20-13'
    '492bc7628998db6fd0c03687c94a137d49043cf0' = '9-24-16'
    '451c38db13551c76404757512968ffcc3713ab79' = '11-33-23'
}
if ($env:OS -ne 'Windows_NT') { throw 'Windows SQLite replay only' }
$base = Join-Path ([IO.Path]::GetTempPath()) ("aaw-cache-replay-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $base | Out-Null
Write-Output "Isolated evidence directory: $base"
$project = (New-Item -ItemType Directory -Path (Join-Path $base 'project')).FullName
$cache = (New-Item -ItemType Directory -Path (Join-Path $base 'private')).FullName
$target = Join-Path $base 'target'
foreach ($rev in $versions.Keys) {
    $zip = Join-Path $base "$rev.zip"
    $dest = Join-Path $base $rev
    git -C "$repoDesktop" archive --format=zip --output=$zip $rev -- java-navigation-g1 src-tauri/src/language_services
    if ($LASTEXITCODE) { throw "Missing snapshot $rev" }
    Expand-Archive -LiteralPath $zip -DestinationPath $dest
    $crate = Join-Path $dest 'java-navigation-g1'
    $examples = New-Item -ItemType Directory -Path (Join-Path $crate 'examples')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'cache-upgrade.rs') -Destination (Join-Path $examples.FullName 'upgrade.rs')
    $manifest = Join-Path $crate 'Cargo.toml'
    foreach ($file in @($manifest, (Join-Path $crate 'Cargo.lock'), (Join-Path $dest 'src-tauri/src/language_services/domain.rs'))) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Incomplete snapshot $rev" }
    }
    Write-Output "Snapshot $rev"
    if (!$StageOnly) {
        if ($env:GITHUB_ACTIONS -ne "true") { throw "Execution requires the isolated CI runner" }
        cargo run --manifest-path $manifest --target-dir $target --example upgrade --locked -j1 -- $project $cache $versions[$rev]
        if ($LASTEXITCODE) { throw "Replay failed for $rev" }
    }
}
