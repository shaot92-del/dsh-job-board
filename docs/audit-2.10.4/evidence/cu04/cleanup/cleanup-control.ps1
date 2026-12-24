#requires -Version 7.0
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$script:EvidenceDir = '<PHASE_B_EVIDENCE>\cu04-remediation\cleanup'
$script:ExpectedTemp = [IO.Path]::GetFullPath('<TEST_TEMP_ROOT>').TrimEnd('\','/')
$script:DirPrefix = 'dsh-cu-cdp-'
$script:Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$script:TaskkillPath = 'C:\Windows\System32\taskkill.exe'
if (-not (Test-Path -LiteralPath $script:TaskkillPath -PathType Leaf)) {
  $script:TaskkillPath = (Get-Command taskkill.exe -ErrorAction Stop).Source
}

$beforeSnapshotPath = Join-Path $script:EvidenceDir 'before-snapshot.json'
$afterSnapshotPath = Join-Path $script:EvidenceDir 'after-snapshot.json'
$script:LogTextPath = Join-Path $script:EvidenceDir 'cleanup-log.txt'
$logJsonPath = Join-Path $script:EvidenceDir 'cleanup-log.json'
$summaryPath = Join-Path $script:EvidenceDir 'cleanup-summary.json'
$manifestPath = Join-Path $script:EvidenceDir 'evidence-manifest.json'
$scriptPath = Join-Path $script:EvidenceDir 'cleanup-control.ps1'

function Get-NowPlus08 {
  return [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
}

function Write-TextFile([string]$Path, [string]$Text) {
  [IO.File]::WriteAllText($Path, $Text, $script:Utf8NoBom)
}

function Write-JsonFile([string]$Path, $Object, [int]$Depth = 16) {
  $json = ($Object | ConvertTo-Json -Depth $Depth) + "`n"
  Write-TextFile -Path $Path -Text $json
}

$script:LogLines = [System.Collections.Generic.List[string]]::new()
function Add-Log([string]$Message) {
  $cleanMessage = $Message -replace '[\r\n]+', ' | '
  $line = '[' + (Get-NowPlus08) + '] ' + $cleanMessage
  [IO.File]::AppendAllText($script:LogTextPath, $line + "`n", $script:Utf8NoBom)
  $script:LogLines.Add($line)
  Write-Output $line
}

function Get-CreationTicks($Row) {
  if ($null -eq $Row -or $null -eq $Row.CreationDate) { return [long]0 }
  return ([DateTime]$Row.CreationDate).ToUniversalTime().Ticks
}

function Test-SameProcessRow($ExpectedRow, $ActualRow) {
  if ($null -eq $ExpectedRow -or $null -eq $ActualRow) { return $false }
  if ([string]$ExpectedRow.Name -ine [string]$ActualRow.Name) { return $false }
  if ([int]$ExpectedRow.ParentProcessId -ne [int]$ActualRow.ParentProcessId) { return $false }
  $expectedTicks = Get-CreationTicks $ExpectedRow
  if ($expectedTicks -eq 0) { return $false }
  return ($expectedTicks -eq (Get-CreationTicks $ActualRow))
}

function Get-ProcessInventory {
  return @(Get-CimInstance Win32_Process -Property Name, ProcessId, ParentProcessId, CommandLine, CreationDate)
}

function Get-UserDataDirValues([string]$CommandLine) {
  $values = [System.Collections.Generic.List[string]]::new()
  if ([string]::IsNullOrEmpty($CommandLine)) { return $values.ToArray() }
  $wholeQuoted = [regex]::Matches($CommandLine, '(?i)(?:^|\s)"--user-data-dir=(?<v>[^"]+)"(?=\s|$)')
  foreach ($match in $wholeQuoted) { $values.Add($match.Groups['v'].Value) }
  $normal = [regex]::Matches($CommandLine, '(?i)(?:^|\s)--user-data-dir=(?:"(?<q>[^"]+)"|(?<b>[^\s"]+))')
  foreach ($match in $normal) {
    if ($match.Groups['q'].Success) { $values.Add($match.Groups['q'].Value) }
    else { $values.Add($match.Groups['b'].Value) }
  }
  return @($values | Select-Object -Unique)
}

function Get-ProcessAnalysis($Rows) {
  $edgeRows = @($Rows | Where-Object { $_.Name -ieq 'msedge.exe' })
  $directMatches = [System.Collections.Generic.List[object]]::new()
  $ambiguousCount = 0

  foreach ($edgeRow in $edgeRows) {
    $dirValues = @(Get-UserDataDirValues ([string]$edgeRow.CommandLine))
    $classified = [System.Collections.Generic.List[object]]::new()
    foreach ($dirValue in $dirValues) {
      $isCandidate = $false
      $basename = ''
      $parent = ''
      $underDTemp = $false
      $cleaned = $dirValue.Trim().TrimEnd('\','/')
      if ($cleaned.Length -gt 0 -and [IO.Path]::IsPathFullyQualified($cleaned)) {
        try {
          $full = [IO.Path]::GetFullPath($cleaned).TrimEnd('\','/')
          $basename = [string][IO.Path]::GetFileName($full)
          $parent = [IO.Path]::GetDirectoryName($full)
          if ($null -eq $parent) { $parent = '' }
          $isCandidate = $basename.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)
          $underDTemp = ([string]$parent).Equals($script:ExpectedTemp, [StringComparison]::OrdinalIgnoreCase)
        } catch {
          $isCandidate = $false
        }
      }
      $classified.Add([pscustomobject]@{ IsCandidate = $isCandidate; Basename = [string]$basename; Parent = [string]$parent; UnderDTemp = $underDTemp })
    }
    $hits = @($classified | Where-Object { $_.IsCandidate })
    $misses = @($classified | Where-Object { -not $_.IsCandidate })
    if ($hits.Count -gt 0 -and $misses.Count -eq 0) {
      $cmd = [string]$edgeRow.CommandLine
      $flags = [ordered]@{
        headless = [bool]($cmd -match '(?i)(?:^|\s)"?--headless(?:=(?:new|old))?(?="?(?:\s|$))')
        headlessNew = [bool]($cmd -match '(?i)(?:^|\s)"?--headless=new(?="?(?:\s|$))')
        remoteDebuggingPortZero = [bool]($cmd -match '(?i)(?:^|\s)"?--remote-debugging-port=0(?="?(?:\s|$))')
      }
      $directMatches.Add([pscustomobject]@{
        Row = $edgeRow
        Pid = [int]$edgeRow.ProcessId
        ParentPid = [int]$edgeRow.ParentProcessId
        UserDataDirBasename = [string]$hits[0].Basename
        UserDataDirParent = [string]$hits[0].Parent
        UnderDTemp = [bool]$hits[0].UnderDTemp
        Flags = $flags
      })
    } elseif ($hits.Count -gt 0) {
      $ambiguousCount++
    }
  }

  $childrenByParent = @{}
  $pidByName = @{}
  $rowsByPid = @{}
  foreach ($row in $Rows) {
    $rowPid = [int]$row.ProcessId
    $ppid = [int]$row.ParentProcessId
    $rowsByPid[$rowPid] = $row
    $pidByName[$rowPid] = [string]$row.Name
    if (-not $childrenByParent.ContainsKey($ppid)) {
      $childrenByParent[$ppid] = [System.Collections.Generic.List[int]]::new()
    }
    $childrenByParent[$ppid].Add($rowPid)
  }

  $directPidSet = [System.Collections.Generic.HashSet[int]]::new()
  foreach ($directMatch in $directMatches) { [void]$directPidSet.Add($directMatch.Pid) }

  $roots = [System.Collections.Generic.List[object]]::new()
  foreach ($directMatch in $directMatches) {
    $hasMatchedAncestor = $false
    $visitedAncestors = [System.Collections.Generic.HashSet[int]]::new()
    [void]$visitedAncestors.Add($directMatch.Pid)
    $ancestorPid = [int]$directMatch.ParentPid
    while ($ancestorPid -gt 0 -and $visitedAncestors.Add($ancestorPid)) {
      if ($directPidSet.Contains($ancestorPid)) { $hasMatchedAncestor = $true; break }
      if (-not $rowsByPid.ContainsKey($ancestorPid)) { break }
      $ancestorPid = [int]$rowsByPid[$ancestorPid].ParentProcessId
    }
    if (-not $hasMatchedAncestor) { $roots.Add($directMatch) }
  }
  $rootsSorted = @($roots | Sort-Object -Property Pid)

  $linkedSet = [System.Collections.Generic.HashSet[int]]::new()
  $rootOfPid = @{}
  $rootDescriptors = [System.Collections.Generic.List[object]]::new()
  foreach ($root in $rootsSorted) {
    [void]$linkedSet.Add($root.Pid)
    $rootOfPid[$root.Pid] = $root.Pid
    $descendants = [System.Collections.Generic.List[int]]::new()
    $seen = [System.Collections.Generic.HashSet[int]]::new()
    [void]$seen.Add($root.Pid)
    $queue = [System.Collections.Generic.Queue[int]]::new()
    $queue.Enqueue($root.Pid)
    while ($queue.Count -gt 0) {
      $currentPid = $queue.Dequeue()
      if ($childrenByParent.ContainsKey($currentPid)) {
        foreach ($childPid in $childrenByParent[$currentPid]) {
          if ($seen.Add($childPid)) {
            $descendants.Add($childPid)
            $queue.Enqueue($childPid)
            if ($linkedSet.Add($childPid)) { $rootOfPid[$childPid] = $root.Pid }
          }
        }
      }
    }
    $descendantPids = @($descendants | Sort-Object)
    $rootDescriptors.Add([pscustomobject]@{
      pid = $root.Pid
      parentPid = $root.ParentPid
      parentPresentInSnapshot = [bool]$pidByName.ContainsKey($root.ParentPid)
      userDataDirBasename = $root.UserDataDirBasename
      userDataDirUnderDTemp = $root.UnderDTemp
      flags = $root.Flags
      descendantCount = $descendantPids.Count
      descendantPids = $descendantPids
      associatedPidCount = 1 + $descendantPids.Count
    })
  }

  $linkedPids = @($linkedSet | Sort-Object)
  $linkedRows = @($linkedPids | ForEach-Object { $rowsByPid[$_] })
  $linkedDescriptors = @($linkedPids | ForEach-Object {
    $procRow = $rowsByPid[$_]
    [pscustomobject]@{
      pid = [int]$_
      name = [string]$procRow.Name
      parentPid = [int]$procRow.ParentProcessId
      directCmdlineMarkerMatch = [bool]$directPidSet.Contains([int]$_)
      treeRootPid = [int]$rootOfPid[[int]$_]
    }
  })
  $normalEdgeRows = @($edgeRows | Where-Object { -not $linkedSet.Contains([int]$_.ProcessId) })

  return [pscustomobject]@{
    EdgeRows = $edgeRows
    TotalMsedgeCount = $edgeRows.Count
    DirectMatches = @($directMatches)
    DirectPidSet = $directPidSet
    AmbiguousCount = $ambiguousCount
    Roots = $rootsSorted
    RootDescriptors = @($rootDescriptors)
    LinkedSet = $linkedSet
    LinkedPids = $linkedPids
    LinkedRows = $linkedRows
    LinkedDescriptors = $linkedDescriptors
    NormalEdgeRows = $normalEdgeRows
    RowsByPid = $rowsByPid
  }
}

function Get-CandidateDirectories {
  $valid = [System.Collections.Generic.List[object]]::new()
  $skipped = [System.Collections.Generic.List[object]]::new()
  $items = @(Get-ChildItem -LiteralPath $script:ExpectedTemp -Force -Directory -ErrorAction Stop | Where-Object {
    $_.Name.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)
  })
  foreach ($item in $items) {
    $full = [IO.Path]::GetFullPath($item.FullName)
    $trimmed = $full.TrimEnd('\','/')
    $parent = [IO.Path]::GetDirectoryName($trimmed)
    $leaf = [IO.Path]::GetFileName($trimmed)
    if ($parent -ine $script:ExpectedTemp -or -not $leaf.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw "Directory guard rejected candidate: $full"
    }
    $isReparse = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
    $record = [pscustomobject]@{ basename = $leaf; fullPath = $full; isReparsePoint = $isReparse }
    if ($isReparse) { $skipped.Add($record) } else { $valid.Add($record) }
  }
  return [pscustomobject]@{ Valid = @($valid); SkippedReparse = @($skipped) }
}

function New-InventorySnapshot($Rows, [string]$CapturedAt) {
  $analysis = Get-ProcessAnalysis $Rows
  $dirs = Get-CandidateDirectories
  $snapshot = [ordered]@{
    schemaVersion = 1
    capturedAt = $CapturedAt
    timezone = '+08:00'
    processCriteria = 'Name == msedge.exe; a parsed --user-data-dir value (bare or quoted) has basename prefix dsh-cu-cdp- with no conflicting user-data-dir value; roots plus recursive Win32_Process ParentProcessId descendants'
    process = [ordered]@{
      totalMsedgeProcessCount = $analysis.TotalMsedgeCount
      matchedRootCount = $analysis.Roots.Count
      directlyMatchedCmdlineProcessCount = $analysis.DirectMatches.Count
      associatedProcessCount = $analysis.LinkedPids.Count
      associatedPids = @($analysis.LinkedPids)
      normalUnmatchedMsedgeCount = $analysis.NormalEdgeRows.Count
      ambiguousCandidateProcessCount = $analysis.AmbiguousCount
      userDataDirBasenames = @($analysis.Roots | ForEach-Object { $_.UserDataDirBasename } | Sort-Object -Unique)
      rootProcesses = @($analysis.RootDescriptors)
      associatedProcesses = @($analysis.LinkedDescriptors)
    }
    tempDirectories = [ordered]@{
      root = $script:ExpectedTemp
      directChildNamePrefix = $script:DirPrefix
      matchedDirectoryCount = $dirs.Valid.Count
      basenames = @($dirs.Valid | ForEach-Object { $_.basename })
      skippedReparsePointCount = $dirs.SkippedReparse.Count
      directories = @($dirs.Valid | ForEach-Object {
        [ordered]@{ basename = $_.basename; fullPath = $_.fullPath; isReparsePoint = $false }
      })
    }
  }
  return [pscustomobject]@{ Snapshot = $snapshot; Analysis = $analysis; Dirs = $dirs }
}

if ($env:TEMP -ine $script:ExpectedTemp -or $env:TMP -ine $script:ExpectedTemp) {
  throw "TEMP/TMP guard failed: TEMP=$env:TEMP TMP=$env:TMP"
}
if (-not [IO.Directory]::Exists($script:EvidenceDir)) { throw "Evidence directory missing: $($script:EvidenceDir)" }
foreach ($guardPath in @($beforeSnapshotPath, $afterSnapshotPath, $script:LogTextPath, $logJsonPath, $summaryPath, $manifestPath)) {
  if (Test-Path -LiteralPath $guardPath) { throw "Refusing to overwrite existing evidence: $guardPath" }
}

$runStartedDateTime = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$runStartedAt = $runStartedDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
$runId = 'cu04-cleanup-' + $runStartedDateTime.ToString('yyyyMMdd-HHmmss')
Write-TextFile -Path $script:LogTextPath -Text ''
Add-Log "RUN_START id=$runId script=cleanup-control.ps1 pwsh=$($PSVersionTable.PSVersion) temp=$env:TEMP tmp=$env:TMP taskkill=$($script:TaskkillPath)"

$cleanupFailures = [System.Collections.Generic.List[object]]::new()
$terminationActions = [System.Collections.Generic.List[object]]::new()
$roundRecords = [System.Collections.Generic.List[object]]::new()
$deletedDirRecords = [System.Collections.Generic.List[object]]::new()
$failedDirRecords = [System.Collections.Generic.List[object]]::new()
$actionRoundsUsed = 0
$maxActionRounds = 4
$maxScanRounds = 10
$cleanStreak = 0
$deletionAttempted = $false
$dirAlreadyAbsentCount = 0
$directoryDeletionCandidateCount = 0
$directorySkippedReparseAtDeletion = 0
$fatalErrorMessage = $null
$processCleanupComplete = $false
$terminatedRoots = @()
$terminatedLinked = @()

# ---------- BEFORE SNAPSHOT ----------
$beforePack = New-InventorySnapshot -Rows (Get-ProcessInventory) -CapturedAt (Get-NowPlus08)
Write-JsonFile -Path $beforeSnapshotPath -Object $beforePack.Snapshot
$beforeAnalysis = $beforePack.Analysis
$beforeNormalEdgeCount = $beforeAnalysis.NormalEdgeRows.Count
$beforeDirCount = $beforePack.Dirs.Valid.Count + $beforePack.Dirs.SkippedReparse.Count
Add-Log ("BEFORE snapshot=before-snapshot.json roots={0} directlyMarked={1} associated={2} normalMsedge={3} tempDirs={4} reparseSkipped={5} ambiguousEdge={6}" -f $beforeAnalysis.Roots.Count, $beforeAnalysis.DirectMatches.Count, $beforeAnalysis.LinkedPids.Count, $beforeNormalEdgeCount, $beforePack.Dirs.Valid.Count, $beforePack.Dirs.SkippedReparse.Count, $beforeAnalysis.AmbiguousCount)
foreach ($root in $beforeAnalysis.RootDescriptors) {
  Add-Log ("BEFORE_ROOT pid={0} ppid={1} parentPresent={2} userDataDir={3} underDTemp={4} headless={5} headlessNew={6} remoteDebuggingPortZero={7} descendants={8}" -f $root.pid, $root.parentPid, $root.parentPresentInSnapshot, $root.userDataDirBasename, $root.userDataDirUnderDTemp, $root.flags.headless, $root.flags.headlessNew, $root.flags.remoteDebuggingPortZero, $root.descendantCount)
}
Add-Log ("BEFORE_ASSOCIATED_PIDS " + (@($beforeAnalysis.LinkedPids | ForEach-Object { [string]$_ }) -join ','))
Add-Log ("BEFORE_DIR_BASENAMES " + (@($beforePack.Dirs.Valid | ForEach-Object { $_.basename }) -join ','))

$originalLinkedRows = @($beforeAnalysis.LinkedRows)
$finalRows = $null
$finalAnalysis = $null

try {
  # ---------- PROCESS CLEANUP ROUNDS ----------
  $roundNumber = 0
  while ($roundNumber -lt $maxScanRounds) {
    $roundNumber++
    $rowsRound = @(Get-ProcessInventory)
    $observedAt = Get-NowPlus08
    $analysisRound = Get-ProcessAnalysis $rowsRound
    $finalRows = $rowsRound
    $finalAnalysis = $analysisRound

    $residualOriginal = [System.Collections.Generic.List[object]]::new()
    foreach ($origRow in $originalLinkedRows) {
      $origPid = [int]$origRow.ProcessId
      if ($analysisRound.RowsByPid.ContainsKey($origPid)) {
        $nowRow = $analysisRound.RowsByPid[$origPid]
        if (Test-SameProcessRow -ExpectedRow $origRow -ActualRow $nowRow) { $residualOriginal.Add($origRow) }
      }
    }

    $roundRecord = [ordered]@{
      round = $roundNumber
      observedAt = $observedAt
      matchedRootCount = $analysisRound.Roots.Count
      directlyMatchedCmdlineCount = $analysisRound.DirectMatches.Count
      associatedProcessCount = $analysisRound.LinkedPids.Count
      residualFromInitialTreeCount = $residualOriginal.Count
      actions = [System.Collections.Generic.List[object]]::new()
    }

    if ($analysisRound.LinkedPids.Count -eq 0 -and $residualOriginal.Count -eq 0) {
      $cleanStreak++
      $roundRecords.Add($roundRecord)
      Add-Log ("ROUND {0} OBSERVE roots=0 associated=0 residualOriginal=0 cleanStreak={1}" -f $roundNumber, $cleanStreak)
      if ($cleanStreak -ge 2) { break }
      Start-Sleep -Milliseconds 250
      continue
    }

    $cleanStreak = 0
    $roundRecords.Add($roundRecord)
    Add-Log ("ROUND {0} OBSERVE roots={1} directlyMarked={2} associated={3} residualOriginal={4}" -f $roundNumber, $analysisRound.Roots.Count, $analysisRound.DirectMatches.Count, $analysisRound.LinkedPids.Count, $residualOriginal.Count)
    if ($actionRoundsUsed -ge $maxActionRounds) {
      Add-Log ("BOUNDED_RETRY_LIMIT actionRoundsUsed={0} residualAssociated={1} residualOriginal={2}" -f $actionRoundsUsed, $analysisRound.LinkedPids.Count, $residualOriginal.Count)
      break
    }
    $actionRoundsUsed++

    foreach ($root in $analysisRound.Roots) {
      $cmdArgs = @('/PID', [string]$root.Pid, '/T', '/F')
      $nativeLines = @(& $script:TaskkillPath @cmdArgs 2>&1 | ForEach-Object { [string]$_ })
      $nativeExit = [int]$LASTEXITCODE
      $nativeOut = (($nativeLines -join ' | ') -replace '[\x00-\x1F]+', ' ')
      $nativeOut = ($nativeOut -replace '\s+', ' ').Trim()
      $actionRecord = [ordered]@{
        round = $roundNumber
        action = 'taskkill.exe'
        pid = [int]$root.Pid
        args = "/PID $($root.Pid) /T /F"
        exitCode = $nativeExit
        output = $nativeOut
        userDataDirBasename = [string]$root.UserDataDirBasename
      }
      $roundRecord.actions.Add($actionRecord)
      $terminationActions.Add($actionRecord)
      Add-Log ("ROUND {0} ACTION taskkill pid={1} args=/PID {1} /T /F exitCode={2}" -f $roundNumber, $root.Pid, $nativeExit)
    }

    if ($analysisRound.Roots.Count -gt 0) { Start-Sleep -Milliseconds 350 }
    $rowsPostKill = @(Get-ProcessInventory)
    $postKillByPid = @{}
    foreach ($row in $rowsPostKill) { $postKillByPid[[int]$row.ProcessId] = $row }

    foreach ($origRow in $originalLinkedRows) {
      $origPid = [int]$origRow.ProcessId
      if (-not $postKillByPid.ContainsKey($origPid)) { continue }
      $nowRow = $postKillByPid[$origPid]
      if (-not (Test-SameProcessRow -ExpectedRow $origRow -ActualRow $nowRow)) { continue }
      $stopSucceeded = $false
      $stopError = ''
      try {
        Stop-Process -Id $origPid -Force -ErrorAction Stop
        $stopSucceeded = $true
      } catch {
        $stopError = ($_.Exception.GetType().Name + ': ' + $_.Exception.Message)
      }
      $stopRecord = [ordered]@{
        round = $roundNumber
        action = 'Stop-Process'
        pid = $origPid
        verifiedOriginalIdentity = $true
        originalName = [string]$origRow.Name
        succeeded = $stopSucceeded
        error = $stopError
      }
      $roundRecord.actions.Add($stopRecord)
      $terminationActions.Add($stopRecord)
      Add-Log ("ROUND {0} ACTION Stop-Process pid={1} force=true verifiedOriginalIdentity=true succeeded={2}" -f $roundNumber, $origPid, $stopSucceeded)
    }
    Start-Sleep -Milliseconds 300
  }

  $rowsFinal = @(Get-ProcessInventory)
  $analysisFinal = Get-ProcessAnalysis $rowsFinal
  $finalRows = $rowsFinal
  $finalAnalysis = $analysisFinal
  $residualFinal = [System.Collections.Generic.List[object]]::new()
  foreach ($origRow in $originalLinkedRows) {
    $origPid = [int]$origRow.ProcessId
    if ($analysisFinal.RowsByPid.ContainsKey($origPid)) {
      $nowRow = $analysisFinal.RowsByPid[$origPid]
      if (Test-SameProcessRow -ExpectedRow $origRow -ActualRow $nowRow) { $residualFinal.Add($origRow) }
    }
  }
  $residualSet = [System.Collections.Generic.HashSet[int]]::new()
  foreach ($linkedPid in $analysisFinal.LinkedPids) { [void]$residualSet.Add([int]$linkedPid) }
  foreach ($residualRow in $residualFinal) { [void]$residualSet.Add([int]$residualRow.ProcessId) }
  $processResidualPids = @($residualSet | Sort-Object)
  $processCleanupComplete = ($processResidualPids.Count -eq 0)

  foreach ($root in $beforeAnalysis.Roots) {
    $stillAlive = $false
    if ($analysisFinal.RowsByPid.ContainsKey($root.Pid)) {
      $stillAlive = Test-SameProcessRow -ExpectedRow $root.Row -ActualRow $analysisFinal.RowsByPid[$root.Pid]
    }
    if (-not $stillAlive) { $terminatedRoots += [int]$root.Pid }
  }
  foreach ($origRow in $originalLinkedRows) {
    $stillAlive = $false
    $origPid = [int]$origRow.ProcessId
    if ($analysisFinal.RowsByPid.ContainsKey($origPid)) {
      $stillAlive = Test-SameProcessRow -ExpectedRow $origRow -ActualRow $analysisFinal.RowsByPid[$origPid]
    }
    if (-not $stillAlive) { $terminatedLinked += [int]$origPid }
  }

  Add-Log ("PROCESS_CLEANUP rootsTerminated={0}/{1} associatedTerminated={2}/{3} residualProcesses={4} actionRoundsUsed={5}" -f $terminatedRoots.Count, $beforeAnalysis.Roots.Count, $terminatedLinked.Count, $originalLinkedRows.Count, $processResidualPids.Count, $actionRoundsUsed)
  if (-not $processCleanupComplete) {
    Add-Log ("PROCESS_CLEANUP_BLOCKER residualPids=" + (@($processResidualPids | ForEach-Object { [string]$_ }) -join ','))
    foreach ($residualPid in $processResidualPids) {
      $cleanupFailures.Add([ordered]@{ type = 'process-residual'; pid = [int]$residualPid; reason = 'still alive after bounded verified cleanup rounds' })
    }
  }

  # ---------- DIRECTORY CLEANUP (only after all matched process trees are gone) ----------
  if ($processCleanupComplete) {
    $deletionAttempted = $true
    $dirScanNow = Get-CandidateDirectories
    $directoryDeletionCandidateCount = $dirScanNow.Valid.Count
    $directorySkippedReparseAtDeletion = $dirScanNow.SkippedReparse.Count
    Add-Log ("DIRECTORY_PHASE start root={0} candidates={1} skippedReparse={2}" -f $script:ExpectedTemp, $dirScanNow.Valid.Count, $dirScanNow.SkippedReparse.Count)
    foreach ($skipDir in $dirScanNow.SkippedReparse) {
      $failureRecord = [ordered]@{ type = 'directory'; target = [string]$skipDir.fullPath; basename = [string]$skipDir.basename; attempts = 0; reason = 'reparse point skipped; not traversed' }
      $failedDirRecords.Add($failureRecord)
      $cleanupFailures.Add($failureRecord)
      Add-Log ("DELETE_SKIP_REPARSE basename={0} target={1}" -f $skipDir.basename, $skipDir.fullPath)
    }

    foreach ($dir in $dirScanNow.Valid) {
      $full = [string]$dir.fullPath
      $leaf = [string]$dir.basename
      $removed = $false
      $alreadyAbsent = $false
      $attemptsUsed = 0
      $lastError = ''
      for ($attempt = 1; $attempt -le 3; $attempt++) {
        $attemptsUsed = $attempt
        $guardFull = [IO.Path]::GetFullPath($full)
        $guardTrim = $guardFull.TrimEnd('\','/')
        $guardParent = [IO.Path]::GetDirectoryName($guardTrim)
        $guardLeaf = [IO.Path]::GetFileName($guardTrim)
        if ($guardParent -ine $script:ExpectedTemp -or $guardLeaf -ine $leaf -or -not $guardLeaf.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)) {
          $lastError = 'directory guard failed'
          break
        }
        if (-not [IO.Directory]::Exists($guardFull)) {
          $alreadyAbsent = $true
          $removed = $true
          break
        }
        try {
          $itemNow = Get-Item -LiteralPath $guardFull -Force -ErrorAction Stop
          if ([bool]($itemNow.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            $lastError = 'reparse point at deletion time; skipped'
            break
          }
          Remove-Item -LiteralPath $guardFull -Recurse -Force -ErrorAction Stop
          if (-not [IO.Directory]::Exists($guardFull) -and -not [IO.File]::Exists($guardFull)) {
            $removed = $true
            break
          }
          $lastError = 'path still exists after Remove-Item'
        } catch {
          $lastError = ($_.Exception.GetType().Name + ': ' + $_.Exception.Message)
        }
        if ($attempt -lt 3) { Start-Sleep -Milliseconds (250 * $attempt) }
      }

      if ($removed) {
        if ($alreadyAbsent) { $dirAlreadyAbsentCount++ }
        $record = [ordered]@{
          basename = $leaf
          fullPath = $full
          attemptsUsed = $attemptsUsed
          status = $(if ($alreadyAbsent) { 'alreadyAbsent' } else { 'deleted' })
        }
        $deletedDirRecords.Add($record)
        Add-Log ("DELETE_OK basename={0} attempts={1} alreadyAbsent={2}" -f $leaf, $attemptsUsed, $alreadyAbsent)
      } else {
        $failureRecord = [ordered]@{ type = 'directory'; target = $full; basename = $leaf; attempts = $attemptsUsed; reason = $lastError }
        $failedDirRecords.Add($failureRecord)
        $cleanupFailures.Add($failureRecord)
        Add-Log ("DELETE_FAIL basename={0} attempts={1} reason={2}" -f $leaf, $attemptsUsed, $lastError)
      }
    }
    Add-Log ("DIRECTORY_PHASE_DONE attempted={0} deleted={1} alreadyAbsent={2} failed={3}" -f $directoryDeletionCandidateCount, @($deletedDirRecords | Where-Object { $_.status -eq 'deleted' }).Count, $dirAlreadyAbsentCount, $failedDirRecords.Count)
  } else {
    Add-Log 'DIRECTORY_PHASE_SKIPPED process residual non-zero; no directory deletion attempted'
  }
} catch {
  $fatalErrorMessage = ($_.Exception.GetType().Name + ': ' + $_.Exception.Message)
  Add-Log ("FATAL_UNEXPECTED " + $fatalErrorMessage)
}

# ---------- AFTER SNAPSHOT ----------
$afterPack = New-InventorySnapshot -Rows (Get-ProcessInventory) -CapturedAt (Get-NowPlus08)
Write-JsonFile -Path $afterSnapshotPath -Object $afterPack.Snapshot
$afterAnalysis = $afterPack.Analysis
$afterNormalEdgeCount = $afterAnalysis.NormalEdgeRows.Count
$afterResidualOriginal = [System.Collections.Generic.List[object]]::new()
foreach ($origRow in $originalLinkedRows) {
  $origPid = [int]$origRow.ProcessId
  if ($afterAnalysis.RowsByPid.ContainsKey($origPid)) {
    $nowRow = $afterAnalysis.RowsByPid[$origPid]
    if (Test-SameProcessRow -ExpectedRow $origRow -ActualRow $nowRow) { $afterResidualOriginal.Add($origRow) }
  }
}
$afterResidualPidSet = [System.Collections.Generic.HashSet[int]]::new()
foreach ($linkedPid in $afterAnalysis.LinkedPids) { [void]$afterResidualPidSet.Add([int]$linkedPid) }
foreach ($origRow in $afterResidualOriginal) { [void]$afterResidualPidSet.Add([int]$origRow.ProcessId) }
$afterResidualProcessCount = $afterResidualPidSet.Count
$afterResidualDirCount = $afterPack.Dirs.Valid.Count + $afterPack.Dirs.SkippedReparse.Count
Add-Log ("AFTER snapshot=after-snapshot.json roots={0} directlyMarked={1} associated={2} residualFromInitialTree={3} residualProcessUnion={4} normalMsedge={5} tempDirs={6} reparseSkipped={7}" -f $afterAnalysis.Roots.Count, $afterAnalysis.DirectMatches.Count, $afterAnalysis.LinkedPids.Count, $afterResidualOriginal.Count, $afterResidualProcessCount, $afterNormalEdgeCount, $afterPack.Dirs.Valid.Count, $afterPack.Dirs.SkippedReparse.Count)

$afterEdgePidSet = [System.Collections.Generic.HashSet[int]]::new()
foreach ($edgeRow in $afterAnalysis.EdgeRows) { [void]$afterEdgePidSet.Add([int]$edgeRow.ProcessId) }
$normalOriginalPidIntersectionCount = 0
foreach ($normalBeforeRow in $beforeAnalysis.NormalEdgeRows) {
  if ($afterEdgePidSet.Contains([int]$normalBeforeRow.ProcessId)) { $normalOriginalPidIntersectionCount++ }
}

# Ensure any residual left by an unexpected error is represented in the failure ledger.
$knownFailureKeys = [System.Collections.Generic.HashSet[string]]::new()
foreach ($failure in $cleanupFailures) {
  if ($failure.Contains('pid')) { [void]$knownFailureKeys.Add('process:' + [string]$failure.pid) }
  elseif ($failure.Contains('target')) { [void]$knownFailureKeys.Add('directory:' + ([string]$failure.target).ToLowerInvariant()) }
}
foreach ($residualPid in $afterResidualPidSet) {
  $key = 'process:' + [string]$residualPid
  if ($knownFailureKeys.Add($key)) {
    $cleanupFailures.Add([ordered]@{ type = 'process-residual'; pid = [int]$residualPid; reason = 'present in final after-snapshot after bounded cleanup rounds' })
  }
}
foreach ($residualDir in @(@($afterPack.Dirs.Valid) + @($afterPack.Dirs.SkippedReparse))) {
  $key = 'directory:' + ([string]$residualDir.fullPath).ToLowerInvariant()
  if ($knownFailureKeys.Add($key)) {
    $cleanupFailures.Add([ordered]@{ type = 'directory-residual'; target = [string]$residualDir.fullPath; basename = [string]$residualDir.basename; reason = 'present in final after-snapshot' })
  }
}

$terminationActionFailureCount = @($terminationActions | Where-Object {
  ($_.action -eq 'taskkill.exe' -and [int]$_.exitCode -ne 0) -or ($_.action -eq 'Stop-Process' -and -not [bool]$_.succeeded)
}).Count
$deletedCount = @($deletedDirRecords | Where-Object { $_.status -eq 'deleted' }).Count
$failureCount = $cleanupFailures.Count
if ($null -ne $fatalErrorMessage) { $status = 'error' }
elseif ($failureCount -eq 0 -and $afterResidualProcessCount -eq 0 -and $afterResidualDirCount -eq 0 -and $processCleanupComplete) { $status = 'success' }
else { $status = 'blocked' }
$runFinishedAt = Get-NowPlus08
Add-Log ("RESULT status={0} failureCount={1} beforeRoots={2} afterRoots={3} beforeAssociated={4} afterAssociated={5} rootsTerminated={6} associatedTerminated={7} deletedDirs={8} failedDirs={9} residualProcesses={10} residualDirs={11} normalEdgeBefore={12} normalEdgeAfter={13} normalOriginalPidIntersection={14}" -f $status, $failureCount, $beforeAnalysis.Roots.Count, $afterAnalysis.Roots.Count, $beforeAnalysis.LinkedPids.Count, $afterAnalysis.LinkedPids.Count, $terminatedRoots.Count, $terminatedLinked.Count, $deletedCount, $failedDirRecords.Count, $afterResidualProcessCount, $afterResidualDirCount, $beforeNormalEdgeCount, $afterNormalEdgeCount, $normalOriginalPidIntersectionCount)

$summary = [ordered]@{
  schemaVersion = 1
  runId = $runId
  startedAt = $runStartedAt
  finishedAt = $runFinishedAt
  timezone = '+08:00'
  status = $status
  failureCount = $failureCount
  fatalError = $fatalErrorMessage
  environment = [ordered]@{
    pwshVersion = $PSVersionTable.PSVersion.ToString()
    pwshEdition = $PSVersionTable.PSEdition
    temp = $env:TEMP
    tmp = $env:TMP
    taskkillPath = $script:TaskkillPath
  }
  scope = [ordered]@{
    process = 'msedge.exe with parsed --user-data-dir basename prefix dsh-cu-cdp-, plus recursive descendants; roots terminated with taskkill.exe /PID <rootPid> /T /F, verified residual descendants only with Stop-Process -Force'
    directories = 'Only direct child directories of <TEST_TEMP_ROOT> whose basename starts with dsh-cu-cdp-; reparse points skipped'
    nonTargets = 'No other msedge.exe processes or processes outside matched trees targeted; no directories outside <TEST_TEMP_ROOT> targeted; no files outside evidence directory written'
  }
  before = [ordered]@{
    snapshot = 'before-snapshot.json'
    capturedAt = $beforePack.Snapshot.capturedAt
    matchedRootCount = $beforeAnalysis.Roots.Count
    associatedProcessCount = $beforeAnalysis.LinkedPids.Count
    normalUnmatchedMsedgeCount = $beforeNormalEdgeCount
    tempDirectoryCount = $beforeDirCount
  }
  after = [ordered]@{
    snapshot = 'after-snapshot.json'
    capturedAt = $afterPack.Snapshot.capturedAt
    matchedRootCount = $afterAnalysis.Roots.Count
    associatedProcessCount = $afterAnalysis.LinkedPids.Count
    residualFromInitialTreeCount = $afterResidualOriginal.Count
    residualProcessUnionCount = $afterResidualProcessCount
    normalUnmatchedMsedgeCount = $afterNormalEdgeCount
    tempDirectoryCount = $afterResidualDirCount
  }
  process = [ordered]@{
    rootPidsBefore = @($beforeAnalysis.Roots | ForEach-Object { [int]$_.Pid })
    associatedPidsBefore = @($beforeAnalysis.LinkedPids)
    userDataDirBasenamesBefore = @($beforePack.Snapshot.process.userDataDirBasenames)
    matchedRootCountBefore = $beforeAnalysis.Roots.Count
    associatedProcessCountBefore = $beforeAnalysis.LinkedPids.Count
    directCmdlineMatchesBefore = $beforeAnalysis.DirectMatches.Count
    terminatedRootPids = @($terminatedRoots)
    terminatedRootCount = $terminatedRoots.Count
    terminatedAssociatedProcessCount = $terminatedLinked.Count
    terminatedAssociatedPids = @($terminatedLinked)
    residualProcessCountAfter = $afterResidualProcessCount
    residualProcessPidsAfter = @($afterResidualPidSet | Sort-Object)
    taskkillActionCount = @($terminationActions | Where-Object { $_.action -eq 'taskkill.exe' }).Count
    stopProcessActionCount = @($terminationActions | Where-Object { $_.action -eq 'Stop-Process' }).Count
    actionFailureCount = $terminationActionFailureCount
    actionRoundsUsed = $actionRoundsUsed
    terminationActions = @($terminationActions)
    rounds = @($roundRecords)
  }
  directories = [ordered]@{
    root = $script:ExpectedTemp
    candidatesBefore = $beforeDirCount
    basenamesBefore = @($beforePack.Snapshot.tempDirectories.basenames)
    deletionAttempted = $deletionAttempted
    deletionCandidateCount = $directoryDeletionCandidateCount
    skippedReparseAtDeletionCount = $directorySkippedReparseAtDeletion
    deletedCount = $deletedCount
    alreadyAbsentCount = $dirAlreadyAbsentCount
    failedCount = $failedDirRecords.Count
    deletedDirectories = @($deletedDirRecords)
    failedDirectories = @($failedDirRecords)
    residualDirectoryCountAfter = $afterResidualDirCount
    residualDirectoriesAfter = @(@($afterPack.Dirs.Valid) + @($afterPack.Dirs.SkippedReparse) | ForEach-Object { [ordered]@{ basename = $_.basename; fullPath = $_.fullPath; isReparsePoint = [bool]$_.isReparsePoint } })
  }
  normalMsedge = [ordered]@{
    beforeCount = $beforeNormalEdgeCount
    afterCount = $afterNormalEdgeCount
    pidIntersectionCount = $normalOriginalPidIntersectionCount
    originalNormalEdgeStillPresentByPidCount = $normalOriginalPidIntersectionCount
    afterTotalMsedgeCount = $afterAnalysis.TotalMsedgeCount
    afterMatchedTargetCount = $afterAnalysis.LinkedPids.Count
  }
  cleanupFailures = @($cleanupFailures)
}

if ($status -eq 'success') {
  Write-Output 'SUMMARY_ALL_EXPECTED_COUNTS_ZERO'
}

Write-JsonFile -Path $summaryPath -Object $summary
$logRecord = [ordered]@{
  schemaVersion = 1
  runId = $runId
  startedAt = $runStartedAt
  finishedAt = $runFinishedAt
  status = $status
  events = @($script:LogLines)
  summary = $summary
}
Write-JsonFile -Path $logJsonPath -Object $logRecord

# ---------- SEAL EVIDENCE ----------
$contentNames = @('before-snapshot.json', 'after-snapshot.json', 'cleanup-log.txt', 'cleanup-log.json', 'cleanup-summary.json', 'cleanup-control.ps1')
$fileEntries = [System.Collections.Generic.List[object]]::new()
foreach ($name in $contentNames) {
  $path = Join-Path $script:EvidenceDir $name
  $fileInfo = Get-Item -LiteralPath $path -ErrorAction Stop
  $hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
  $fileEntries.Add([ordered]@{ name = $name; path = $path; bytes = [long]$fileInfo.Length; sha256 = $hash })
}
$sealedAt = Get-NowPlus08
$manifest = [ordered]@{
  schemaVersion = 1
  runId = $runId
  sealedAt = $sealedAt
  timezone = '+08:00'
  algorithm = 'SHA-256'
  note = 'This manifest excludes itself to avoid a self-referential digest; the manifest digest and byte size are reported separately.'
  files = @($fileEntries)
}
Write-JsonFile -Path $manifestPath -Object $manifest
$manifestInfo = Get-Item -LiteralPath $manifestPath -ErrorAction Stop
$manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()

foreach ($fileEntry in $fileEntries) {
  Write-Output ("EVIDENCE_FILE name={0} bytes={1} sha256={2} path={3}" -f $fileEntry.name, $fileEntry.bytes, $fileEntry.sha256, $fileEntry.path)
}
$manifestBytes = [long]$manifestInfo.Length
Write-Output ("EVIDENCE_FILE name=evidence-manifest.json bytes={0} sha256={1} path={2}" -f $manifestBytes, $manifestHash, $manifestPath)
Write-Output ("RUN_STATUS={0} failureCount={1} residualProcesses={2} residualDirectories={3}" -f $status, $failureCount, $afterResidualProcessCount, $afterResidualDirCount)
if ($status -ne 'success') { exit 2 }
exit 0
