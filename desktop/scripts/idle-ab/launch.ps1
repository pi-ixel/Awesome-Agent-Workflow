param([ValidateSet("preflight","editor-on","editor-off","composer","reopen-on","reopen-off")] [string]$Mode,[string]$Workspace,[string]$Seed)
$ErrorActionPreference="Stop"
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true'){throw "Ephemeral GitHub VM required"}
if ($env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GITHUB_REF -cne 'refs/heads/codex/desktop-unused-ab-992' -or $env:CHECKS_ONLY -cne 'true' -or $env:AAW_IDLE_AB -cne 'true') {throw "diagnostic dispatch required"}
if ($Mode -notin "preflight","editor-off","editor-on" -or $Seed) { throw "fresh profile required" }
$env:AAW_IDLE_CHILD=if($Mode -eq "preflight"){'false'}else{'true'}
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
if($Mode -ne "preflight"){
  Copy-Item -Path "$env:RUNNER_TEMP/RuoYi-Vue/*" -Destination $fixture -Recurse -Force -ErrorAction Stop
  if (@(Get-ChildItem $fixture -Recurse -File -Filter *.java).Count -ne 266) {throw 'incomplete Java root'}
  $baselineHashes=Get-ChildItem $fixture -Recurse -File -Force|Get-FileHash -Algorithm SHA256
  $manifest=Get-Content "$env:RUNNER_TEMP/RuoYi-Vue.json" -Raw|ConvertFrom-Json -AsHashtable
  if ($manifest.Count -ne $baselineHashes.Count){throw "incomplete archive"}
  foreach ($entry in $baselineHashes) {
    $rel=[IO.Path]::GetRelativePath($fixture,$entry.Path).Replace('\','/')
    if ($manifest[$rel] -ne $entry.Hash){throw 'invalid content'}
  }
  "verified archive $($manifest.Count) files mode=$Mode"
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
# Optional, only after the final timed mark. Scope the CIM query to the last
# grandchild from this owner's snapshot and never request or log raw arguments.
function Get-GrandchildRole([int]$rootId, [string]$csv, [int]$members, [long]$stamp) {
  $report = 'role-probe unavailable'
  try {
    $nodes = @{}
    foreach ($row in Get-Content -LiteralPath $csv -Tail $members) {
      $part = $row.Split(',')
      if ($part.Length -ne 5 -or [long]$part[0] -ne $stamp) { return $report }
      $nodes[[int]$part[1]] = [pscustomobject]@{child=[int]$part[1]; parent=[int]$part[2]; born=[long]$part[3]}
    }
    if (!$nodes.ContainsKey($rootId)) { return $report }
    $last = $nodes.Values | Where-Object {
      $nodes.ContainsKey($_.parent) -and $nodes[$_.parent].parent -eq $rootId
    } | Sort-Object born -Descending | Select-Object -First 1
    if (!$last) { return $report }
    $report = "role-probe pid=$($last.child) kind=unknown"
    foreach ($kind in 'renderer','gpu-process','utility') {
      $filter = "ProcessId=$($last.child) AND ParentProcessId=$($last.parent) AND Name='msedgewebview2.exe' AND CommandLine LIKE '%--type=$kind %'"
      $found = Get-CimInstance -ClassName Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,CreationDate -OperationTimeoutSec 2 -ErrorAction Stop
      if ($found -and $found.ProcessId -eq $last.child -and $found.ParentProcessId -eq $last.parent -and [Math]::Abs($found.CreationDate.ToFileTimeUtc() - $last.born) -lt 10000) {
        return "role-probe pid=$($last.child) kind=$kind"
      }
    }
  } catch { return $report }
  return $report
}
$events=[Collections.Generic.List[object]]::new()
function Read-NumericEvents {
  foreach ($evt in @(Get-Event | Where-Object SourceIdentifier -in spawn,exittrace)) {
    $e=$evt.SourceEventArgs.NewEvent
    $events.Add([pscustomobject]@{kind=$evt.SourceIdentifier;id=$e.ProcessID;parent=$e.ParentProcessID;time=$e.TIME_CREATED})
    Remove-Event -EventIdentifier $evt.EventIdentifier
  }
}
try {
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier spawn
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStopTrace' -SourceIdentifier exittrace
  $owner=[I1Desktop]::Start($exe,$nonce,$dir,$log.SafeFileHandle.DangerousGetHandle())
  "private instance $nonce PID $owner"
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $next=0
  $lastSize=-1
  $limit=if($Mode -eq "preflight"){190000}else{2080000}
  $nextDrain=10000
  $known=@($owner)
  $seen=0
  $outside = 0
  $other = Join-Path $fixture 'Other.java'
  $baseline = "DISK public class Other {`n// middle`n}"
  $changed = $baseline + ' // external'
  while([I1Desktop]::Running()){
    while($listener.Pending()){ $listener.AcceptTcpClient().Dispose();$denied++ }
    if($known -contains [I1Desktop]::Foreground()){$focused=$true}
    if($clock.ElapsedMilliseconds -ge $next){
       $ms = $clock.ElapsedMilliseconds
       $sample = [TreeProbe]::Snapshot($owner,$ms,"$dir/process.csv")
       [IO.File]::AppendAllText("$dir/pws.csv",($sample+[Environment]::NewLine))
       $known = [TreeProbe]::Members()
       $size=[IO.FileInfo]::new("$dir/native.log").Length
       if ($Mode -ne 'preflight' -and $lastSize -ne $size) {
         $lastSize=$size
         $reader=[IO.StreamReader]::new([IO.File]::Open("$dir/native.log",[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite))
         try {
           $marks=@($reader.ReadToEnd().Split([char]10) | Where-Object {$_ -match 'I1 stage=measure '})
         } finally { $reader.Dispose() }
         while ($seen -lt $marks.Count) {
           $line=$marks[$seen]
           if ($line -match 'measure ([a-z-]+) (\d+)') {
             [IO.File]::AppendAllText("$dir/phases.csv",("$Mode,$ms,"+$Matches[1]+","+$Matches[2]+[Environment]::NewLine))
           }
           if ($line -match 'measure (matched-end|idle-end) ') {
             Get-GrandchildRole $owner "$dir/process.csv" ([int]$sample.Split(',')[1]) $ms
           }
           $seen++
         }
       }
       $next=$ms+46
    }
    if ($clock.ElapsedMilliseconds -ge $nextDrain) {
      Read-NumericEvents
      $nextDrain=$clock.ElapsedMilliseconds+10000
    }
    if($clock.ElapsedMilliseconds -gt $limit){throw "test watchdog delayed, keep isolated"}
  }
  $rc=[I1Desktop]::Finish()
  Start-Sleep -Milliseconds 1500
  $end = [TreeProbe]::Snapshot($owner,$clock.ElapsedMilliseconds,"$dir/after.csv")
  # Keep the 1.5 s exit snapshot above. CIM deliveries can lag process exit.
  $drain=[Diagnostics.Stopwatch]::StartNew()
  do {
    Read-NumericEvents
    $stopped=@($events | Where-Object kind -eq 'exittrace' | ForEach-Object { [int]$_.id })
    if(!@($known | Where-Object {$_ -notin $stopped}).Count) {break}
    Start-Sleep -Milliseconds 150
  }while($drain.ElapsedMilliseconds -lt 8000)
  "event drain_ms=$($drain.ElapsedMilliseconds)"
  Read-NumericEvents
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
Get-Content "$dir/native.log" -Tail 60
if($missing -ne 0 -or $rc -ne 0 -or $denied -ne 0 -or [int]$cols[1] -ne 0){throw "failed or leaked workbench"}
if ($Mode -ne "preflight") {
  $finalHashes=Get-ChildItem $fixture -Recurse -File -Force|Get-FileHash -Algorithm SHA256
  if (Compare-Object $baselineHashes $finalHashes -Property Path,Hash){throw 'project changed'}
}
