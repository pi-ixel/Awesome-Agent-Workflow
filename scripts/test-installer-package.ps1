param(
  [Parameter(Mandatory=$true)][string]$RenderedNsi,
  [string]$PresentationFixture
)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $RenderedNsi).Path
$text = Get-Content -LiteralPath $source -Raw
foreach ($expected in @('!define PRODUCTNAME "AAW Desktop"', '!define BUNDLEID "com.aaw.desktop"', '!define OUTFILE "nsis-output.exe"')) {
  if ($text.Split($expected, [StringSplitOptions]::None).Length -ne 2) {
    throw "需要 Tauri 已渲染的安装脚本，缺少唯一标记 $expected"
  }
}
$id = [Guid]::NewGuid().ToString('N').Substring(0,12)
$target = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP "aaw-package-smoke-$id")).FullName
$product = "AAW Package Smoke $id"
$text = $text.Replace('!define PRODUCTNAME "AAW Desktop"', ('!define PRODUCTNAME "' + $product + '"'))
$text = $text.Replace('com.aaw.desktop', "com.aaw.package-smoke.$id")
$output = Join-Path $target 'installer-package-smoke.exe'
$destination = Join-Path $target 'installer-package-smoke-app'
$fixture = Join-Path $target 'installer-package-smoke.nsi'
$restartMarker = Join-Path $target 'installer-package-smoke-restart.txt'
. (Join-Path $PSScriptRoot 'find-makensis.ps1')
$makensis = Get-AawMakeNsis
$text = [regex]::Replace($text, '(?m)^!define OUTFILE .*$', ('!define OUTFILE "' + $output + '"'))
# Exercise legacy /R without launching the user's real Desktop services.
$restartFunction = 'Function RunMainBinary' + "`n" + '  FileOpen $0 "' + $restartMarker + '" w' + "`n" + '  FileWrite $0 "restarted"' + "`n" + '  FileClose $0' + "`n" + 'FunctionEnd'
$text = [regex]::Replace($text, '(?s)Function RunMainBinary\r?\n.*?FunctionEnd', [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $restartFunction })
[IO.File]::WriteAllText($fixture, $text, [Text.UTF8Encoding]::new($true))
Push-Location (Split-Path $source -Parent)
try {
  & $makensis /NOCD /V2 /INPUTCHARSET UTF8 $fixture
  if ($LASTEXITCODE -ne 0) { throw 'Smoke installer compilation failed' }
} finally { Pop-Location }
function Test-InstalledPresentation([string]$FixturePath) {
  $resource = [regex]::Match($text, '(?im)^[ \t]*File(?: /a)? "/oname=presentation[/\\]+aaw-slides\.exe" "([^"\r\n]+)"')
  if (!$resource.Success) { throw '安装脚本没有 PPTX 编辑器资源' }
  $editor = Join-Path $destination 'presentation/aaw-slides.exe'
  $editorHash = (Get-FileHash -LiteralPath $editor).Hash
  if ($editorHash -ne (Get-FileHash -LiteralPath $resource.Groups[1].Value).Hash) {
    throw '安装后的 PPTX 编辑器与 Release 构建不一致'
  }
  $sample = Join-Path $target '供验收的项目复盘.pptx'
  $originalHash = (Get-FileHash -LiteralPath $FixturePath).Hash
  Copy-Item -LiteralPath $FixturePath -Destination $sample
  $descriptor = Join-Path $target 'presentation-session.json'
  $profile = Join-Path $target 'local-profile'
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $editor
  $start.Arguments = 'serve "' + $sample + '" --session "' + $descriptor + '"'
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.EnvironmentVariables['LOCALAPPDATA'] = $profile
  $service = [Diagnostics.Process]::Start($start)
  try {
    $line = $service.StandardOutput.ReadLineAsync()
    if (!$line.Wait(10000) -or !$line.Result) { throw '安装后的 PPTX 编辑器未就绪' }
    $uri = [Uri]$line.Result
    if ($uri.Scheme -ne 'http' -or $uri.Host -ne '127.0.0.1') { throw '编辑器未监听本地回环地址' }
    $headers = @{ Authorization = 'Bearer ' + $uri.Fragment.TrimStart('#') }
    $cmd = [Uri]::new($uri, '/cmd')
    function Send-EditorCommand([hashtable]$Body) {
      $bodyBytes = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 8 -Compress))
      Invoke-RestMethod -Uri $cmd -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bodyBytes -TimeoutSec 10
    }
    $initial = Send-EditorCommand @{op='get'}
    $original = @($initial.deck.slides[1].shapes | Where-Object text -eq '本周交付')
    if ($initial.deck.slides.Count -ne 3 -or $original.Count -ne 1) { throw '需要三页《项目复盘》PPTX 验收样本' }
    $original = $original[0]
    $replacement = '本周交付已在安装版验证'
    $edit = Send-EditorCommand @{op='set'; changes=@(@{object=$original.id;property='text';version=$original.version;text=$replacement})}
    $undo = Send-EditorCommand @{op='undo';id=$edit.rev}
    if ($undo.deck.slides[1].shapes.Where({ $_.id -eq $original.id })[0].text -ne $original.text) { throw '撤销未恢复原文' }
    $redo = Send-EditorCommand @{op='redo';id=$edit.rev}
    if ($redo.deck.slides[1].shapes.Where({ $_.id -eq $original.id })[0].text -ne $replacement) { throw '重做未恢复修改' }
    if ((Get-FileHash -LiteralPath $sample).Hash -ne $originalHash) { throw '显式保存前文稿发生变化' }
    $null = Send-EditorCommand @{op='save';version=$redo.rev}
    $reopened = & $editor inspect $sample | ConvertFrom-Json
    if ($LASTEXITCODE -or $reopened.deck.slides[1].shapes.Where({ $_.id -eq $original.id })[0].text -ne $replacement) {
      throw 'PPTX 保存后无法独立重开'
    }
    if ((Get-FileHash -LiteralPath $FixturePath).Hash -ne $originalHash) { throw '验收源文件发生变化' }
    [pscustomobject]@{
      InstalledEditorSHA256=$editorHash
      SourceSHA256=$originalHash
      SavedSHA256=(Get-FileHash -LiteralPath $sample).Hash
      Pages=$reopened.deck.slides.Count
    } | ConvertTo-Json | Tee-Object -FilePath (Join-Path $target 'presentation-verification.json')
  } finally {
    if (!$service.HasExited) { $service.Kill(); $service.WaitForExit() }
    $service.Dispose()
    foreach ($path in @($descriptor,$sample)) {
      if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
    $resolvedProfile = Get-Item -LiteralPath $profile -ErrorAction SilentlyContinue
    if ($resolvedProfile -and $resolvedProfile.FullName -eq $profile -and !$resolvedProfile.LinkType) {
      Remove-Item -LiteralPath $resolvedProfile.FullName -Recurse
    }
  }
}

New-Item -ItemType Directory -Force -Path $destination | Out-Null
Set-Content -LiteralPath (Join-Path $destination 'keep-data.txt') -Value 'preserve-me'
try {
  foreach ($restart in @('', '/R')) {
    $process = Start-Process -FilePath $output -ArgumentList "/P /UPDATE /NS $restart /D=$destination" -WindowStyle Hidden -PassThru
    if (!$process.WaitForExit(60000)) {
      $process.Kill()
      $process.WaitForExit()
      throw 'Installer did not finish in 60 seconds'
    }
    if ($process.ExitCode -ne 0) { throw "Installer failed: $($process.ExitCode)" }
    if (!(Test-Path -LiteralPath (Join-Path $destination 'desktop.exe'))) { throw 'Missing installed executable' }
    if ((Get-Content -LiteralPath (Join-Path $destination 'keep-data.txt') -Raw).Trim() -ne 'preserve-me') { throw 'User data changed' }
    if ($restart -eq '' -and (Test-Path -LiteralPath $restartMarker)) { throw 'Unexpected setup-owned restart' }
  }
  if ((Get-Content -LiteralPath $restartMarker -Raw) -ne 'restarted') { throw 'Legacy /R did not restart' }
  Write-Output 'PASS: real shared UI, silent backend, repeated overwrite, preserved data, legacy /R and helper-owned restart'
  if ($PresentationFixture) {
    Test-InstalledPresentation (Resolve-Path -LiteralPath $PresentationFixture).Path
  }
} finally {
  $uninstaller = Join-Path $destination 'uninstall.exe'
  if (Test-Path -LiteralPath $uninstaller) {
    $uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/S /UPDATE' -WindowStyle Hidden -PassThru -Wait
    if ($uninstall.ExitCode -ne 0) { throw 'Smoke uninstall failed' }
  }
  $installationKey = Get-Item -LiteralPath "HKCU:\Software\aaw\$product" -ErrorAction SilentlyContinue
  if ($installationKey -and $installationKey.GetValue('') -eq $destination) {
    Remove-Item -LiteralPath $installationKey.PSPath
  }
}
Write-Output "Evidence: $target"
