param([ValidateSet('preflight','cold','warm','watch','front')] [string]$Mode,[string]$Workspace,[string]$Seed)
$ErrorActionPreference='Stop'
if($env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_REF -cne 'refs/heads/codex/isolated-cache-requery-3f707fe7' -or $env:CHECKS_ONLY -cne 'true'){throw "Ephemeral GitHub VM required"}
$root=(Resolve-Path -LiteralPath $Workspace).Path
if ($root -ne [IO.Path]::Combine($env:RUNNER_TEMP,'cache-workbench')) {throw 'unknown root'}

$exe=(Resolve-Path -LiteralPath "$root/desktop-i1.exe").Path
$nonce=[guid]::NewGuid().ToString('N')
$dir=Join-Path $root "run-$nonce"
[void](New-Item -ItemType Directory -Path $dir -ErrorAction Stop)
if($Mode -in 'cold','preflight') {
  if ($Seed) {throw 'fresh only'}
  $Seed=$nonce
} elseif ($Seed -cnotmatch '^[0-9a-f]{32}$' -or $Seed -eq $nonce) {throw 'unknown owner'}
$env:CACHE_APP_OWNER=$Seed
$homeRun=Join-Path $root "run-$Seed"
$fixture=Join-Path $homeRun 'fixture'
$profileFolder=Join-Path $homeRun 'webview'
$env:EDITOR_UI_ID=$nonce
$env:EDITOR_UI_MODE=$Mode
if ($nonce -eq $Seed) {
  [void](New-Item -ItemType Directory -Path $fixture -ErrorAction Stop)
} else {
  $receipt=Get-Content -Raw -LiteralPath "$homeRun/run.json" | ConvertFrom-Json
  if ($receipt.id -cne $Seed -or $receipt.mode -ne 'cold' -or $receipt.rc -ne 0 -or $receipt.sink -ne 0 -or [int]$receipt.after.Split(',')[1] -ne 0) {throw 'seed not closed'}
  if (!(Test-Path -LiteralPath $profileFolder -PathType Container)) {throw 'missing profile'}
}
# dirs::data_local_dir and Tauri consult Windows Known Folders, not merely LOCALAPPDATA.
# Only a dedicated random runner-owned profile may contain the test data.
$profileRoot=Join-Path $homeRun 'vm'
$privateLocal=Join-Path $profileRoot 'AppData\Local'
$privateRoaming=Join-Path $profileRoot 'AppData\Roaming'
if($Seed -eq $nonce) {
  foreach ($new in @($profileRoot,(Join-Path $profileRoot 'AppData'),$privateLocal,$privateRoaming)) {
    [void](New-Item -ItemType Directory -Path $new -ErrorAction Stop)
  }
}
foreach($path in @($homeRun,$profileRoot,(Join-Path $profileRoot 'AppData'),$privateLocal,$privateRoaming)) {
  $entry=Get-Item -LiteralPath $path -Force
  if (!$entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.FullName -ne $path) {throw 'unsafe known folder ancestry'}
}
$env:CACHE_VM_LOCAL=$privateLocal
$watchPhase=0
if($Mode -eq 'watch'){
  $probeFrom=Join-Path $dir 'AawIndexWatcherProbe.java'
  $probeTo=Join-Path $fixture 'AawIndexWatcherProbe.java'
  $markerText="public final class AawIndexWatcherProbe { public int getValue() { return 1; } }"
  $writer=[IO.File]::Open($probeFrom,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try {$bytes=[Text.Encoding]::ASCII.GetBytes($markerText); $writer.Write($bytes,0,$bytes.Length); $writer.Flush($true)} finally {$writer.Dispose()}
}
$choice='none'
$armed=$false
$answered=0
$python=(Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
& $python -I -B "$PSScriptRoot/receipt.py" before
if ($LASTEXITCODE) {throw 'source or scope verification failed'}
Add-Type -Path "$PSScriptRoot/I1V2.cs"
Add-Type -Path "$PSScriptRoot/TreeProbe.cs"
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$port=$listener.LocalEndpoint.Port
$env:EDITOR_UI_ID=$nonce
$env:EDITOR_UI_MODE=$Mode
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--host-resolver-rules="MAP * ~NOTFOUND" --disable-background-networking --disable-sync --no-first-run --disable-component-update --disable-quic --disable-domain-reliability --disable-features=OptimizationHints,MediaRouter,AutofillServerCommunication --disable-breakpad --proxy-server=http://127.0.0.1:'+$port

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --force-device-scale-factor=1'
$env:USERPROFILE=$env:HOME=$profileRoot
$env:LOCALAPPDATA=$privateLocal
$env:APPDATA=$privateRoaming
$env:WEBVIEW2_USER_DATA_FOLDER=$profileFolder
$env:HTTP_PROXY=$env:HTTPS_PROXY=$env:ALL_PROXY="http://127.0.0.1:$port"
$env:NO_PROXY=''
$env:RUST_BACKTRACE='0'
$env:TEMP=$env:TMP=$dir
# Rust checks both Windows Known Folders in this same child before it opens a window.
"Known folder structure validated below isolated run directory"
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
  while([I1Desktop]::Running()){
    if($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++;throw 'unexpected network attempt' }
    $answered += [CacheDialog]::Poll($owner,$dir,"AAW isolated cache $Seed",$choice,$armed)
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if((Get-Date) -ge $next){
       $ms = [long]((Get-Date)-$start).TotalMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       if ($Mode -ne 'preflight') {
         $reader=[IO.StreamReader]::new([IO.File]::Open("$dir/native.log",[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite))
         try {
           $logText=$reader.ReadToEnd()
           if ($Mode -eq "watch" -and $watchPhase -lt 2) {
             $total=267-$watchPhase
             if($logText.Contains("I1 stage=CACHE watcher request $total status=None")){
               if (!$logText.Contains("CACHE private root verified") -or !$logText.Contains("I1 stage=CACHE background partial") -or [IO.File]::ReadAllText("$privateLocal\com.aaw.i1.cache.$Seed\test-owner") -cne $Seed) { throw 'missing watcher ownership' }
               foreach($check in @($root,$dir,$homeRun,$fixture)) {
                 if(([IO.File]::GetAttributes($check) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'watcher target reparse'}
               }
               $src=$probeFrom
               $dst=$probeTo
               if ($watchPhase -eq 1) { $src=$probeTo; $dst=$probeFrom }
               if(([IO.File]::GetAttributes($src) -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or [IO.File]::ReadAllText($src) -cne $markerText){throw 'watcher source changed'}
               [IO.File]::Move($src,$dst)
               $watchPhase++
               Write-Host "CACHE real file transition $total"
             }
           }
           $armed=$logText.Contains("I1 stage=CACHE consent $choice status=None") -and $logText.Contains('CACHE private root verified')
           $marks=@($logText.Split([char]10) | Where-Object {$_ -match 'I1 stage=measure '})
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
  if($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++;throw 'network at exit' }
  $cols=$end.Split(',')
  "after 1500ms live="+$cols[1]
  @{runner=$env:RUNNER_ENVIRONMENT;mode=$Mode;answered=$answered;choice=$choice;seed=$Seed;pid=$owner;id=$nonce;after=$end;rc=$rc;sink=$denied;foreground=$focused;members=$known.Count}|ConvertTo-Json|Set-Content -LiteralPath "$dir/run.json"
  "code=$rc sink=$denied foreground=$focused members=$($known.Count) dialog=$choice answered=$answered ownerVerified=$([CacheDialog]::Seen())"
  if($focused){Write-Host "Foreground on dedicated GitHub-hosted VM"}
} catch {
  if ($owner -and [I1Desktop]::Running()) { [IO.File]::WriteAllText("$dir/STOP","stop") }
  throw
} finally {
  $listener.Stop()
  $log.Dispose()
  Get-Content "$dir/native.log" | Where-Object {$_ -match 'CACHE task started|CACHE epoch|CACHE observed|CACHE private|CACHE Windows|CACHE test|I1 stage=(CACHE|measure |FAIL|preflight|error |rejection |switch track|trusted click|shell |isolated paired|local-only)|panicked at|I1 deadline'}
}
if($Mode -eq "watch" -and $watchPhase -ne 2){throw "missing watch stages"}
if($missing -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0 -or $rc -ne 0){throw "failed or leaked workbench"}
if(![CacheDialog]::Seen() -or $answered -ne [int]($choice -ne 'none')){throw 'unverified owner/consent'}
& $python -I -B "$PSScriptRoot/receipt.py" after
if ($LASTEXITCODE) {throw 'source or ledger verification failed'}
[IO.File]::WriteAllText("$dir/contained","$nonce")
