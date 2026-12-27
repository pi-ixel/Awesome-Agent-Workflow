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
  if ($Seed -cnotmatch '^[0-9a-f]{32}
  $java=@("package example;","public interface SysUserMapper {","    void findFirst();","    void findNext();","    // comment", "    int COUNT = 0;","    void lineSeven();","    // 八","    // 九","    // 十","    // 十一","    void lineTwelve();","}") -join [char]10
  [IO.File]::WriteAllText("$fixture/SysUserMapper.java",$java)
  [IO.File]::WriteAllText("$fixture/Other.java","public class Other {}")
}
if ($Mode -like 'editor-*') {
  $centerSources = & "$PSScriptRoot/center-fixture.ps1" -SameFile:($Mode -eq "editor-off")
  foreach ($file in $centerSources.Keys) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName((Join-Path $fixture $file)))
    [IO.File]::WriteAllText((Join-Path $fixture $file), $centerSources[$file])
  }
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
  $outside = 0
  $other = Join-Path $fixture 'Other.java'
  $baseline = "DISK public class Other {`n// middle`n}"
  $changed = $baseline + ' // external'
  while([I1Desktop]::Running()){
    # Synchronize only on the two captured edits in this fresh, isolated run.
    if ($Mode -eq 'editor-off') {
      if ($outside -eq 0 -and (Test-Path -LiteralPath "$dir/frame-25.png")) {
        if ([IO.File]::ReadAllText($other) -cne 'public class Other {}') { throw 'premature save' }
        [IO.File]::WriteAllText($other, $baseline)
        $outside = 1
      } elseif ($outside -eq 1 -and (Test-Path -LiteralPath "$dir/frame-29.png")) {
        if ([IO.File]::ReadAllText($other) -cne $baseline) { throw 'conflict was overwritten' }
        [IO.File]::WriteAllText($other, $changed)
        $outside = 2
      }
    }
    while($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++ }
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if((Get-Date) -ge $next){
       $ms = [long]((Get-Date)-$start).TotalMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       $next=$start.AddMilliseconds($ms+46)
    }
    if(((Get-Date)-$start).TotalSeconds -gt 190){throw "test watchdog delayed, keep isolated"}
  }
  $rc=[I1Desktop]::Finish()
  Start-Sleep -Milliseconds 1500
  $end = [TreeProbe]::Snapshot($owner,[long]((Get-Date)-$start).TotalMilliseconds,"$dir/after.csv")
  $cols=$end.Split(',')
  "after 1500ms live="+$cols[1]
  @{runner=$env:RUNNER_ENVIRONMENT;mode=$Mode;seed=$Seed;pid=$owner;id=$nonce;after=$end;rc=$rc;sink=$denied;foreground=$focused;members=$known.Count}|ConvertTo-Json|Set-Content -LiteralPath "$dir/run.json"
  "code=$rc sink=$denied foreground=$focused members=$($known.Count)"
  if($focused){Write-Host "Foreground on dedicated GitHub-hosted VM"}
} finally {$listener.Stop();$log.Dispose()}
Get-Content "$dir/native.log" -Tail 60
if ($Mode -eq 'editor-off') {
  Write-Host "outside stage=$outside merged file=$([IO.File]::ReadAllText($other) -ceq ('LOCAL ' + $changed))"
}

if($rc -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0){throw "failed or leaked workbench"}
if($Mode -like "editor-*"){
  $saved=[IO.File]::ReadAllText("$fixture/SysUserMapper.java")
  if($saved -cne $java.Replace("    void lineSeven();","M    void lineSeven();")){throw "unexpected file after undo and save"}
}

if ($Mode -like 'editor-*') {
  foreach ($file in $centerSources.Keys) {
    if ([IO.File]::ReadAllText((Join-Path $fixture $file)) -cne $centerSources[$file]) {
      throw 'Arrow navigation modified a fixture'
    }
  }
}

if ($Mode -eq 'editor-off' -and ($outside -ne 2 -or [IO.File]::ReadAllText($other) -cne ('LOCAL ' + $changed))) {
  throw 'expected both disjoint edits after explicit save'
}
) {throw 'invalid profile owner'}
  $prior=Join-Path $root "run-$Seed"
  $receipt=Get-Content -Raw -LiteralPath "$prior/run.json" | ConvertFrom-Json
  if ($receipt.id -cne $Seed -or $receipt.mode -ne 'editor-off' -or $receipt.rc -ne 0 -or $receipt.sink -ne 0 -or [int]$receipt.after.Split(',')[1] -ne 0) {throw 'seed not closed'}
  $env:EDITOR_UI_SEED=$Seed
  $profileFolder="$prior\webview"
  if (!(Test-Path -LiteralPath $profileFolder -PathType Container)) { throw 'missing seed profile' }
}
if(!$reopen -and $Mode -ne "preflight"){
  $java=@("package example;","public interface SysUserMapper {","    void findFirst();","    void findNext();","    // comment", "    int COUNT = 0;","    void lineSeven();","    // 八","    // 九","    // 十","    // 十一","    void lineTwelve();","}") -join [char]10
  [IO.File]::WriteAllText("$fixture/SysUserMapper.java",$java)
  [IO.File]::WriteAllText("$fixture/Other.java","public class Other {}")
}
if ($Mode -like 'editor-*') {
  $centerSources = & "$PSScriptRoot/center-fixture.ps1" -SameFile:($Mode -eq "editor-off")
  foreach ($file in $centerSources.Keys) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName((Join-Path $fixture $file)))
    [IO.File]::WriteAllText((Join-Path $fixture $file), $centerSources[$file])
  }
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
$env:WEBVIEW2_USER_DATA_FOLDER="$dir\webview"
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
  $outside = 0
  $other = Join-Path $fixture 'Other.java'
  $baseline = "DISK public class Other {`n// middle`n}"
  $changed = $baseline + ' // external'
  while([I1Desktop]::Running()){
    # Synchronize only on the two captured edits in this fresh, isolated run.
    if ($Mode -eq 'editor-off') {
      if ($outside -eq 0 -and (Test-Path -LiteralPath "$dir/frame-25.png")) {
        if ([IO.File]::ReadAllText($other) -cne 'public class Other {}') { throw 'premature save' }
        [IO.File]::WriteAllText($other, $baseline)
        $outside = 1
      } elseif ($outside -eq 1 -and (Test-Path -LiteralPath "$dir/frame-29.png")) {
        if ([IO.File]::ReadAllText($other) -cne $baseline) { throw 'conflict was overwritten' }
        [IO.File]::WriteAllText($other, $changed)
        $outside = 2
      }
    }
    while($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++ }
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if((Get-Date) -ge $next){
       $ms = [long]((Get-Date)-$start).TotalMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       $next=$start.AddMilliseconds($ms+46)
    }
    if(((Get-Date)-$start).TotalSeconds -gt 190){throw "test watchdog delayed, keep isolated"}
  }
  $rc=[I1Desktop]::Finish()
  Start-Sleep -Milliseconds 1500
  $end = [TreeProbe]::Snapshot($owner,[long]((Get-Date)-$start).TotalMilliseconds,"$dir/after.csv")
  $cols=$end.Split(',')
  "after 1500ms live="+$cols[1]
  @{runner=$env:RUNNER_ENVIRONMENT;mode=$Mode;pid=$owner;id=$nonce;after=$end;rc=$rc;sink=$denied;foreground=$focused;members=$known.Count}|ConvertTo-Json|Set-Content -LiteralPath "$dir/run.json"
  "code=$rc sink=$denied foreground=$focused members=$($known.Count)"
  if($focused){Write-Host "Foreground on dedicated GitHub-hosted VM"}
} finally {$listener.Stop();$log.Dispose()}
Get-Content "$dir/native.log" -Tail 60
if ($Mode -eq 'editor-off') {
  Write-Host "outside stage=$outside merged file=$([IO.File]::ReadAllText($other) -ceq ('LOCAL ' + $changed))"
}

if($rc -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0){throw "failed or leaked workbench"}
if($Mode -like "editor-*"){
  $saved=[IO.File]::ReadAllText("$fixture/SysUserMapper.java")
  if($saved -cne $java.Replace("    void lineSeven();","M    void lineSeven();")){throw "unexpected file after undo and save"}
}

if ($Mode -like 'editor-*') {
  foreach ($file in $centerSources.Keys) {
    if ([IO.File]::ReadAllText((Join-Path $fixture $file)) -cne $centerSources[$file]) {
      throw 'Arrow navigation modified a fixture'
    }
  }
}

if ($Mode -eq 'editor-off' -and ($outside -ne 2 -or [IO.File]::ReadAllText($other) -cne ('LOCAL ' + $changed))) {
  throw 'expected both disjoint edits after explicit save'
}
