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

if ($Mode -ne "preflight") {
  function Copy-VerifiedArchive([string]$project,[string]$destination) {
    $inputs=Join-Path $env:RUNNER_TEMP $project
    $manifest=Get-Content -LiteralPath "$inputs.json" -Raw | ConvertFrom-Json -AsHashtable
    Copy-Item -Path "$inputs/*" -Destination $destination -Recurse -Force -ErrorAction Stop
    $files=@(Get-ChildItem $destination -Recurse -File -Force|Get-FileHash -Algorithm SHA256)
    if ($manifest.Count -ne $files.Count) { throw 'incomplete fixture' }
    foreach($f in $files){
      $key=[IO.Path]::GetRelativePath($destination,$f.Path).Replace('\','/')
      if ($manifest[$key] -ne $f.Hash){ throw 'source hash mismatch' }
    }
    "verified archive $project files=$($files.Count) mode=$Mode"
  }
  if((Split-Path -Leaf $root) -match '^(java|xml)-(key|click)
    if ($Mode -ne "editor-off") {throw 'mall mode'}
    Copy-VerifiedArchive 'RuoYi-Vue' $fixture
    $baselineHashes=Get-ChildItem $fixture -Recurse -File -Force | Get-FileHash -Algorithm SHA256
  } else {
  Copy-VerifiedArchive 'RuoYi-Vue3' $fixture
  if ($Mode -eq 'editor-off') {
    $apiRoot=(New-Item -Type Directory -Path "$fixture/backend" -ErrorAction Stop).FullName
    Copy-VerifiedArchive 'RuoYi-Vue' $apiRoot
  }
  $baselineHashes=Get-ChildItem $fixture -Recurse -File -Force | Get-FileHash -Algorithm SHA256
  $target=[IO.Path]::GetFullPath((Join-Path $fixture 'src/views/system/user/index.vue'))
  $utf=[Text.UTF8Encoding]::new($false,$true)
  $initial=$utf.GetString([IO.File]::ReadAllBytes($target))
  $eol=if ($initial.Contains("`r`n")) {"`r`n"} else {"`n"}
  if (!$initial.Contains('listUser, resetUserPwd') -or !$initial.Contains('listUser(proxy.addDateRange(queryParams.value, dateRange.value))')) {throw "wrong Vue source"}
  $before=$initial.Replace('listUser, resetUserPwd','resetUserPwd')
  $expected=@()
  foreach($modulePath in @('@/api/system/user','../../../api/system/user')){
    $expected+=$before.Replace("import TreePanel from","import { listUser } from '$modulePath';"+$eol+"import TreePanel from")
  }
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

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --force-device-scale-factor=1'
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
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier spawn
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStopTrace' -SourceIdentifier exittrace
  $owner=[I1Desktop]::Start($exe,$nonce,$dir,$log.SafeFileHandle.DangerousGetHandle())
  "private instance $nonce PID $owner"
  $start=Get-Date
  $next=$start
  $known=@($owner)
  $seen=0
  $outside = 0
  $other = Join-Path $fixture 'Other.java'
  $baseline = "DISK public class Other {`n// middle`n}"
  $changed = $baseline + ' // external'
  while([I1Desktop]::Running()){
    while($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++ }
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if((Get-Date) -ge $next){
       $ms = [long]((Get-Date)-$start).TotalMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       if ($Mode -ne 'preflight') {
         $reader=[IO.StreamReader]::new([IO.File]::Open("$dir/native.log",[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite))
         try {
           $marks=@($reader.ReadToEnd().Split([char]10) | Where-Object {$_ -match 'I1 stage=measure '})
         } finally { $reader.Dispose() }
         while ($seen -lt $marks.Count) {
           $line=$marks[$seen]
           if ($line -match 'measure ([a-z-]+) (\d+)') {
             [IO.File]::AppendAllText("$dir/phases.csv",("$Mode,$ms,"+$Matches[1]+","+$Matches[2]+[Environment]::NewLine))
           }
           $seen++
         }
       }
       $next=$start.AddMilliseconds($ms+46)
    }
    if(((Get-Date)-$start).TotalSeconds -gt 190){throw "test watchdog delayed, keep isolated"}
  }
  $rc=[I1Desktop]::Finish()
  Start-Sleep -Milliseconds 1500
  $end = [TreeProbe]::Snapshot($owner,[long]((Get-Date)-$start).TotalMilliseconds,"$dir/after.csv")
  # Keep the 1.5 s exit snapshot above. CIM deliveries can lag process exit.
  $drain=[Diagnostics.Stopwatch]::StartNew()
  do {
    $stopped=@(Get-Event -SourceIdentifier exittrace -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.SourceEventArgs.NewEvent.ProcessID })
    if(!@($known | Where-Object {$_ -notin $stopped}).Count) {break}
    Start-Sleep -Milliseconds 150
  }while($drain.ElapsedMilliseconds -lt 8000)
  "event drain_ms=$($drain.ElapsedMilliseconds)"
  $events=Get-Event | Where-Object SourceIdentifier -in spawn,exittrace | ForEach-Object {
    $e=$_.SourceEventArgs.NewEvent
    [pscustomobject]@{kind=$_.SourceIdentifier;id=$e.ProcessID;parent=$e.ParentProcessID;time=$e.TIME_CREATED}
  }
  $family=[Collections.Generic.HashSet[int]]::new()
  [void]$family.Add($owner)
  do {
    $before=$family.Count
    foreach($e in $events){if ($e.kind -eq 'spawn' -and $family.Contains([int]$e.parent)) {[void]$family.Add([int]$e.id)}}
  }while($family.Count -gt $before)
  $owned=@($events|Where-Object {$family.Contains([int]$_.id)})
  $owned | Export-Csv "$dir/events.csv" -NoTypeInformation
  $missing=0
  foreach($member in $family){
    $trace=@($owned|Where-Object id -eq $member)
    if ($trace.Count -ne 2 -or $trace.kind -notcontains 'spawn' -or $trace.kind -notcontains 'exittrace' -or $known -notcontains $member){$missing++}
  }
  foreach($member in $known){if(!$family.Contains([int]$member)){$missing++}}
  "events=$($owned.Count) traced=$($family.Count) sampled=$($known.Count) unmatched=$missing"
  $cols=$end.Split(',')
  "after 1500ms live="+$cols[1]
  @{runner=$env:RUNNER_ENVIRONMENT;mode=$Mode;seed=$Seed;pid=$owner;id=$nonce;after=$end;rc=$rc;sink=$denied;foreground=$focused;members=$known.Count}|ConvertTo-Json|Set-Content -LiteralPath "$dir/run.json"
  "code=$rc sink=$denied foreground=$focused members=$($known.Count)"
  if($focused){Write-Host "Foreground on dedicated GitHub-hosted VM"}
} finally {$listener.Stop();$log.Dispose()}
Get-Content "$dir/native.log" -Tail 90

if($missing -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0){throw "failed or leaked workbench"}

if ($Mode -ne "preflight") {
  $finalHashes=Get-ChildItem $fixture -Recurse -File -Force|Get-FileHash -Algorithm SHA256
  if ($Mode -eq 'editor-on'){
    if (Compare-Object @($baselineHashes|Where-Object Path -ne $target) @($finalHashes|Where-Object Path -ne $target) -Property Path,Hash){throw "non-target file changed"}
    $actual=$utf.GetString([IO.File]::ReadAllBytes($target))
    $valid=($expected | Where-Object {[string]::Equals($_,$actual,[System.StringComparison]::Ordinal)})
    if (!$valid -and ($rc -eq 0 -or ![string]::Equals($initial,$actual,[System.StringComparison]::Ordinal))) {throw "saved Vue bytes differ from the two expected edits"}
    "Vue saved exact=$([bool]$valid) sha256=$((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash)"
  } elseif (Compare-Object $baselineHashes $finalHashes -Property Path,Hash){throw 'project changed'}
}
[IO.File]::WriteAllText("$dir/contained","$nonce")
if ($rc -ne 0) {throw "failed workbench rc=$rc"}
){
    if ($Mode -ne "editor-off") {throw 'mall mode'}
    Copy-VerifiedArchive 'mall' $fixture
    $baselineHashes=Get-ChildItem $fixture -Recurse -File -Force | Get-FileHash -Algorithm SHA256
  } else {
  Copy-VerifiedArchive 'RuoYi-Vue3' $fixture
  if ($Mode -eq 'editor-off') {
    $apiRoot=(New-Item -Type Directory -Path "$fixture/backend" -ErrorAction Stop).FullName
    Copy-VerifiedArchive 'RuoYi-Vue' $apiRoot
  }
  $baselineHashes=Get-ChildItem $fixture -Recurse -File -Force | Get-FileHash -Algorithm SHA256
  $target=[IO.Path]::GetFullPath((Join-Path $fixture 'src/views/system/user/index.vue'))
  $utf=[Text.UTF8Encoding]::new($false,$true)
  $initial=$utf.GetString([IO.File]::ReadAllBytes($target))
  $eol=if ($initial.Contains("`r`n")) {"`r`n"} else {"`n"}
  if (!$initial.Contains('listUser, resetUserPwd') -or !$initial.Contains('listUser(proxy.addDateRange(queryParams.value, dateRange.value))')) {throw "wrong Vue source"}
  $before=$initial.Replace('listUser, resetUserPwd','resetUserPwd')
  $expected=@()
  foreach($modulePath in @('@/api/system/user','../../../api/system/user')){
    $expected+=$before.Replace("import TreePanel from","import { listUser } from '$modulePath';"+$eol+"import TreePanel from")
  }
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

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --force-device-scale-factor=1'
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
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier spawn
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStopTrace' -SourceIdentifier exittrace
  $owner=[I1Desktop]::Start($exe,$nonce,$dir,$log.SafeFileHandle.DangerousGetHandle())
  "private instance $nonce PID $owner"
  $start=Get-Date
  $next=$start
  $known=@($owner)
  $seen=0
  $outside = 0
  $other = Join-Path $fixture 'Other.java'
  $baseline = "DISK public class Other {`n// middle`n}"
  $changed = $baseline + ' // external'
  while([I1Desktop]::Running()){
    while($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++ }
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if((Get-Date) -ge $next){
       $ms = [long]((Get-Date)-$start).TotalMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       if ($Mode -ne 'preflight') {
         $reader=[IO.StreamReader]::new([IO.File]::Open("$dir/native.log",[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite))
         try {
           $marks=@($reader.ReadToEnd().Split([char]10) | Where-Object {$_ -match 'I1 stage=measure '})
         } finally { $reader.Dispose() }
         while ($seen -lt $marks.Count) {
           $line=$marks[$seen]
           if ($line -match 'measure ([a-z-]+) (\d+)') {
             [IO.File]::AppendAllText("$dir/phases.csv",("$Mode,$ms,"+$Matches[1]+","+$Matches[2]+[Environment]::NewLine))
           }
           $seen++
         }
       }
       $next=$start.AddMilliseconds($ms+46)
    }
    if(((Get-Date)-$start).TotalSeconds -gt 190){throw "test watchdog delayed, keep isolated"}
  }
  $rc=[I1Desktop]::Finish()
  Start-Sleep -Milliseconds 1500
  $end = [TreeProbe]::Snapshot($owner,[long]((Get-Date)-$start).TotalMilliseconds,"$dir/after.csv")
  # Keep the 1.5 s exit snapshot above. CIM deliveries can lag process exit.
  $drain=[Diagnostics.Stopwatch]::StartNew()
  do {
    $stopped=@(Get-Event -SourceIdentifier exittrace -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.SourceEventArgs.NewEvent.ProcessID })
    if(!@($known | Where-Object {$_ -notin $stopped}).Count) {break}
    Start-Sleep -Milliseconds 150
  }while($drain.ElapsedMilliseconds -lt 8000)
  "event drain_ms=$($drain.ElapsedMilliseconds)"
  $events=Get-Event | Where-Object SourceIdentifier -in spawn,exittrace | ForEach-Object {
    $e=$_.SourceEventArgs.NewEvent
    [pscustomobject]@{kind=$_.SourceIdentifier;id=$e.ProcessID;parent=$e.ParentProcessID;time=$e.TIME_CREATED}
  }
  $family=[Collections.Generic.HashSet[int]]::new()
  [void]$family.Add($owner)
  do {
    $before=$family.Count
    foreach($e in $events){if ($e.kind -eq 'spawn' -and $family.Contains([int]$e.parent)) {[void]$family.Add([int]$e.id)}}
  }while($family.Count -gt $before)
  $owned=@($events|Where-Object {$family.Contains([int]$_.id)})
  $owned | Export-Csv "$dir/events.csv" -NoTypeInformation
  $missing=0
  foreach($member in $family){
    $trace=@($owned|Where-Object id -eq $member)
    if ($trace.Count -ne 2 -or $trace.kind -notcontains 'spawn' -or $trace.kind -notcontains 'exittrace' -or $known -notcontains $member){$missing++}
  }
  foreach($member in $known){if(!$family.Contains([int]$member)){$missing++}}
  "events=$($owned.Count) traced=$($family.Count) sampled=$($known.Count) unmatched=$missing"
  $cols=$end.Split(',')
  "after 1500ms live="+$cols[1]
  @{runner=$env:RUNNER_ENVIRONMENT;mode=$Mode;seed=$Seed;pid=$owner;id=$nonce;after=$end;rc=$rc;sink=$denied;foreground=$focused;members=$known.Count}|ConvertTo-Json|Set-Content -LiteralPath "$dir/run.json"
  "code=$rc sink=$denied foreground=$focused members=$($known.Count)"
  if($focused){Write-Host "Foreground on dedicated GitHub-hosted VM"}
} finally {$listener.Stop();$log.Dispose()}
Get-Content "$dir/native.log" -Tail 90

if($missing -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0){throw "failed or leaked workbench"}

if ($Mode -ne "preflight") {
  $finalHashes=Get-ChildItem $fixture -Recurse -File -Force|Get-FileHash -Algorithm SHA256
  if ($Mode -eq 'editor-on'){
    if (Compare-Object @($baselineHashes|Where-Object Path -ne $target) @($finalHashes|Where-Object Path -ne $target) -Property Path,Hash){throw "non-target file changed"}
    $actual=$utf.GetString([IO.File]::ReadAllBytes($target))
    $valid=($expected | Where-Object {[string]::Equals($_,$actual,[System.StringComparison]::Ordinal)})
    if (!$valid -and ($rc -eq 0 -or ![string]::Equals($initial,$actual,[System.StringComparison]::Ordinal))) {throw "saved Vue bytes differ from the two expected edits"}
    "Vue saved exact=$([bool]$valid) sha256=$((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash)"
  } elseif (Compare-Object $baselineHashes $finalHashes -Property Path,Hash){throw 'project changed'}
}
[IO.File]::WriteAllText("$dir/contained","$nonce")
if ($rc -ne 0) {throw "failed workbench rc=$rc"}
