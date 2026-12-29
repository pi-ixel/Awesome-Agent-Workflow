param([ValidateSet("preflight","editor-on","editor-off","composer","reopen-on","reopen-off")] [string]$Mode,[string]$Workspace,[string]$Seed)
$ErrorActionPreference="Stop"
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true'){throw "Ephemeral GitHub VM required"}
$root=(Resolve-Path $Workspace).Path
$exe=(Resolve-Path "$root/desktop-i1.exe").Path
$nonce=[guid]::NewGuid().ToString('N')
$dir=Join-Path $root "run-$nonce"
[void](New-Item -ItemType Directory -Path $dir -ErrorAction Stop)
$fixture=Join-Path $dir 'fixture'
[void](New-Item -ItemType Directory -Path $fixture -ErrorAction Stop)
$reopen=$Mode -like 'reopen-*'
$env:EDITOR_UI_SEED=$null
$profileFolder="$dir\webview"
if ($reopen) {
  if ($Seed -cnotmatch '^[0-9a-f]{32}$') {throw 'invalid profile owner'}
  $prior=Join-Path $root "run-$Seed"
  $receipt=Get-Content -Raw -LiteralPath "$prior/run.json" | ConvertFrom-Json
  if ($receipt.id -cne $Seed -or $receipt.mode -ne 'editor-off' -or $receipt.rc -ne 0 -or $receipt.sink -ne 0 -or [int]$receipt.after.Split(',')[1] -ne 0) {throw 'seed not closed'}
  $env:EDITOR_UI_SEED=$Seed
  $profileFolder="$prior\webview"
  if (!(Test-Path -LiteralPath $profileFolder -PathType Container)) { throw 'missing seed profile' }
}

$seedDir = if ($reopen) {$prior} else {$dir}
$utf8 = [Text.UTF8Encoding]::new($false,$true)
$alpha = "public class Twin {`r`n    String key = ""alpha"";`r`n}`r`n"
$bravo = $alpha.Replace('alpha','bravo')
$pathA=Join-Path $seedDir 'fixture/Twin.java'
$pathB=Join-Path $seedDir 'twin/Twin.java'
if (!$reopen) {
  [void](New-Item -ItemType Directory -Path (Join-Path $dir 'twin') -ErrorAction Stop)
  [IO.File]::WriteAllText($pathA,$alpha,$utf8)
  [IO.File]::WriteAllText($pathB,$bravo,$utf8)
}
function Assert-TwinBytes([string]$path,[string]$content) {
 if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($path),$utf8.GetBytes($content))) {throw "unexpected disk version $path"}
}
Assert-TwinBytes $pathA $alpha
Assert-TwinBytes $pathB $bravo
if($Mode -eq "editor-off" -and $env:TWIN -like 'search*'){
  Copy-Item -Path "$env:RUNNER_TEMP/pair/*" -Destination $fixture -Recurse -Force
  $script:locked=[IO.File]::Open((Join-Path $fixture 'locked.java'),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
}
Add-Type -Path "$PSScriptRoot/I1V2.cs"
Add-Type -Path "$PSScriptRoot/TreeProbe.cs"
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$port=$listener.LocalEndpoint.Port
$env:EDITOR_UI_ID=$nonce
$env:EDITOR_UI_MODE=$Mode
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--host-resolver-rules="MAP * ~NOTFOUND" --disable-background-networking --disable-sync --no-first-run --disable-component-update --disable-quic --disable-domain-reliability --disable-features=OptimizationHints,MediaRouter,AutofillServerCommunication --disable-breakpad --proxy-server=http://127.0.0.1:'+$port

if($Mode -eq 'editor-on'){$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --force-device-scale-factor=1.25'}else{$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --force-device-scale-factor=1'}
$env:USERPROFILE=$env:HOME=$env:LOCALAPPDATA=$env:APPDATA=$dir
$env:WEBVIEW2_USER_DATA_FOLDER=$profileFolder
$env:HTTP_PROXY=$env:HTTPS_PROXY=$env:ALL_PROXY="http://127.0.0.1:$port"
$env:NO_PROXY=''
$env:RUST_BACKTRACE='0'
$env:TEMP=$env:TMP=$dir
$log=[IO.FileStream]::new("$dir\native.log",[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Inheritable))
$denied=0
$focused=$false
try {
  $owner=[I1Desktop]::Start($exe,$nonce,$dir,$log.SafeFileHandle.DangerousGetHandle())
  "private instance $nonce PID $owner"
  $start=Get-Date
  $next=$start
  $known=@($owner)
  while([I1Desktop]::Running()){
    while($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++ }
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if((Get-Date) -ge $next){
       $ms = [long]((Get-Date)-$start).TotalMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       $next=$start.AddMilliseconds($ms+46)
    }
    if(((Get-Date)-$start).TotalSeconds -gt 420){throw "test watchdog delayed, keep isolated"}
  }
  $rc=[I1Desktop]::Finish()
  Start-Sleep -Milliseconds 1500
  $end = [TreeProbe]::Snapshot($owner,[long]((Get-Date)-$start).TotalMilliseconds,"$dir/after.csv")
  $cols=$end.Split(',')
  "after 1500ms live="+$cols[1]
  @{runner=$env:RUNNER_ENVIRONMENT;mode=$Mode;seed=$Seed;pid=$owner;id=$nonce;after=$end;rc=$rc;sink=$denied;foreground=$focused;members=$known.Count}|ConvertTo-Json|Set-Content -LiteralPath "$dir/run.json"
  "code=$rc sink=$denied foreground=$focused members=$($known.Count)"
  if($focused){Write-Host "Foreground on dedicated GitHub-hosted VM"}
} finally {$listener.Stop();$log.Dispose(); if($Mode -eq "editor-off"){$script:locked.Dispose()}}
Get-Content "$dir/native.log" -Tail 60

if($rc -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0){throw "failed or leaked workbench"}
if ($reopen) {
  $alpha="//alpha草稿🙂`r`n"+$alpha
  $bravo="//bravo草稿🙂`r`n"+$bravo
}
Assert-TwinBytes $pathA $alpha
Assert-TwinBytes $pathB $bravo
Write-Host "Exact disk bytes matched $Mode"
