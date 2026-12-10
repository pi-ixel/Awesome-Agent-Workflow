function Get-AawMakeNsis {
  if ($env:NSIS_PATH) {
    $custom = Join-Path $env:NSIS_PATH 'makensis.exe'
    if (Test-Path -LiteralPath $custom -PathType Leaf) { return $custom }
  } else {
    $command = Get-Command 'makensis.exe' -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
  }

  $cache = Join-Path $env:LOCALAPPDATA 'tauri'
  # Tauri 2.13 stores its bundled compiler in a versioned cache directory.
  foreach ($directory in @('NSIS-3.13', 'NSIS')) {
    $compiler = Join-Path (Join-Path $cache $directory) 'makensis.exe'
    if (Test-Path -LiteralPath $compiler -PathType Leaf) { return $compiler }
  }
  throw "找不到 NSIS 编译器。请先用 Tauri 构建安装包，或设置 NSIS_PATH。"
}
