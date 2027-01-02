# Create a disposable A+B pair for the 1.2616.01 workspaces switch test.
# No Desktop or CodeAgent settings, sessions, or credentials are read or modified.
$ErrorActionPreference = 'Stop'
$parent = Join-Path ([System.IO.Path]::GetTempPath()) ("AAW-748-" + [Guid]::NewGuid().ToString("N"))
$base = New-Item -ItemType Directory -Path $parent
$primary = New-Item -ItemType Directory -Path (Join-Path $base.FullName 'A')
$other = New-Item -ItemType Directory -Path (Join-Path $base.FullName 'B')
$name = 'probe-' + [Guid]::NewGuid().ToString('N').Substring(0, 8) + '.txt'
$marker = [Guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText((Join-Path $other.FullName $name), $marker)
Write-Output "Primary        $($primary.FullName)"
Write-Output "Additional     $($other.FullName)"
Write-Output "Ask for file   $name"
Write-Output "Expected only  $marker"
