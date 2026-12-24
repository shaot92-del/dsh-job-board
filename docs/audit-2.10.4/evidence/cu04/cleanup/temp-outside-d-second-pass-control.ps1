#requires -Version 7.0
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$script:EvidenceDir = '<PHASE_B_EVIDENCE>\cu04-remediation\cleanup'
$script:DTempRoot = [IO.Path]::GetFullPath('<TEST_TEMP_ROOT>').TrimEnd('\','/')
$localAppData = [Environment]::GetFolderPath('LocalApplicationData')
$script:UserTempRoot = [IO.Path]::GetFullPath((Join-Path $localAppData 'Temp')).TrimEnd('\','/')
$expectedUserTemp = '<USER_LOCAL_TEMP>'
$script:DirPrefix = 'dsh-cu-cdp-'
$script:Utf8NoBom = [System.Text.UTF8Encoding]::new($false)

# Closed allow-list for this second supplemental pass only. Deletion never enumerates-and-deletes by wildcard.
$script:TargetNames = @(
  'dsh-cu-cdp-4ZTKXy',
  'dsh-cu-cdp-bnXgB0',
  'dsh-cu-cdp-msadWT',
  'dsh-cu-cdp-phwHlZ',
  'dsh-cu-cdp-viRvDR',
  'dsh-cu-cdp-xYuOUz'
)

# All eleven evidence files present before this pass must remain byte-for-byte unchanged.
$script:PriorEvidenceHashes = [ordered]@{
  'before-snapshot.json' = 'b204e360d553bf1462f35e3738adf323150b2eac886e16d4999bdf4bedabf263'
  'after-snapshot.json' = 'd1523e3ee81d5291bdc552ae4c091fa69af9fb41ffa5455e147c8921e82a360a'
  'cleanup-log.txt' = '0d55433b81cbb9faf060bea4d46b01f1e165a10c3afbf8f9922037b754b99f56'
  'cleanup-log.json' = 'd58139e51f5aca71250f81b18007bdbb1a99449ceaf4118f9c091b67a705e5de'
  'cleanup-summary.json' = '75ef9bde4104a9bd9ad35ee09242b8c7416b8d19fb2c2e946ad69c631e148d8e'
  'cleanup-control.ps1' = '15e6b2e40629bce18e5a67e2ef64de69af182fa242358e890dfff8348ab584c9'
  'evidence-manifest.json' = '3e820c73f258b93040a2249b4b3ac5c8489c6e7ec7ed70c9dec112c5b6c18a42'
  'temp-outside-d-before.json' = 'c5a86fb27b165c17c89077706677b59ef1d3422d22f071b40278cf02fc1f3bed'
  'temp-outside-d-after.json' = 'a1fd52176dc2b6196d47dc012fc4580a412073469ad1619b87e7f6e23fd82001'
  'temp-outside-d-control.ps1' = 'b0cc2a6505d916127fa0003fafcbe4eb93df84975359c09bccc0c903c007cb9e'
  'temp-outside-d-evidence.json' = 'f65d78e9d1dd158ce9abe586b1ad8bb0399794b7cbdefab16d5d0ff1276a5a63'
}

$beforePath = Join-Path $script:EvidenceDir 'temp-outside-d-second-pass-before.json'
$afterPath = Join-Path $script:EvidenceDir 'temp-outside-d-second-pass-after.json'
$evidencePath = Join-Path $script:EvidenceDir 'temp-outside-d-second-pass-evidence.json'
$scriptPath = Join-Path $script:EvidenceDir 'temp-outside-d-second-pass-control.ps1'

function Get-NowPlus08 {
  return [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
}

function Write-JsonFile([string]$Path, $Object, [int]$Depth = 16) {
  $json = ($Object | ConvertTo-Json -Depth $Depth) + "`n"
  [IO.File]::WriteAllText($Path, $json, $script:Utf8NoBom)
}

$script:Events = [System.Collections.Generic.List[string]]::new()
function Add-Event([string]$Message) {
  $line = '[' + (Get-NowPlus08) + '] ' + ($Message -replace '[\r\n]+', ' | ')
  $script:Events.Add($line)
  Write-Output $line
}

function Get-FileRecord([string]$Path) {
  $fileInfo = Get-Item -LiteralPath $Path -ErrorAction Stop
  $hash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
  return [ordered]@{ name = $fileInfo.Name; path = [IO.Path]::GetFullPath($fileInfo.FullName); bytes = [long]$fileInfo.Length; sha256 = $hash }
}

function Get-PriorEvidenceState {
  $records = [System.Collections.Generic.List[object]]::new()
  $allMatch = $true
  foreach ($name in $script:PriorEvidenceHashes.Keys) {
    $path = Join-Path $script:EvidenceDir $name
    $record = Get-FileRecord $path
    $expected = [string]$script:PriorEvidenceHashes[$name]
    $matches = ($record.sha256 -eq $expected)
    if (-not $matches) { $allMatch = $false }
    $records.Add([ordered]@{
      name = $name
      path = $record.path
      bytes = $record.bytes
      sha256 = $record.sha256
      priorSealedSha256 = $expected
      matchesPriorSealedValue = $matches
    })
  }
  return [ordered]@{ priorFileCount = $records.Count; files = @($records); allMatchPriorSealedValues = $allMatch }
}

function Get-MatchingTempDirectories([string]$Root) {
  $items = @(Get-ChildItem -LiteralPath $Root -Force -Directory -ErrorAction Stop | Where-Object {
    $_.Name.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)
  } | Sort-Object Name)
  $records = [System.Collections.Generic.List[object]]::new()
  foreach ($item in $items) {
    $full = [IO.Path]::GetFullPath($item.FullName)
    $trimmed = $full.TrimEnd('\','/')
    $parent = [IO.Path]::GetDirectoryName($trimmed)
    $leaf = [IO.Path]::GetFileName($trimmed)
    if ($parent -ine $Root -or -not $leaf.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw "Directory guard rejected scan candidate: $full"
    }
    $isReparse = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
    $children = @()
    if (-not $isReparse) { $children = @(Get-ChildItem -LiteralPath $full -Force -ErrorAction Stop) }
    $markers = [ordered]@{
      hasDefaultDirectory = [bool]($children | Where-Object { $_.PSIsContainer -and $_.Name -ieq 'Default' })
      hasLocalStateFile = [bool]($children | Where-Object { -not $_.PSIsContainer -and $_.Name -ieq 'Local State' })
      hasDevToolsActivePortFile = [bool]($children | Where-Object { -not $_.PSIsContainer -and $_.Name -ieq 'DevToolsActivePort' })
    }
    $records.Add([ordered]@{
      basename = $leaf
      fullPath = $full
      parentStrictlyEqualsRoot = ($parent -ieq $Root)
      basenameHasPrefix = $true
      isReparsePoint = $isReparse
      explicitlyAuthorizedInThisSecondPass = ($leaf -cin $script:TargetNames)
      topLevelEntryCount = $children.Count
      profileMarkers = $markers
      edgeProfileLike = ($markers.hasDefaultDirectory -and $markers.hasLocalStateFile)
    })
  }
  return [ordered]@{
    root = $Root
    candidateCount = $records.Count
    basenames = @($records | ForEach-Object { $_.basename })
    directories = @($records)
  }
}

function Get-MsedgeObservation {
  $rows = @(Get-CimInstance Win32_Process -Property Name, ProcessId, CommandLine)
  $edgeRows = @($rows | Where-Object { $_.Name -ieq 'msedge.exe' })
  $referencingPrefix = @($edgeRows | Where-Object {
    $_.CommandLine -and ([string]$_.CommandLine).IndexOf('dsh-cu-cdp-', [StringComparison]::OrdinalIgnoreCase) -ge 0
  })
  return [ordered]@{
    totalMsedgeProcessCount = $edgeRows.Count
    msedgeProcessesReferencingDshCuCdpPrefixCount = $referencingPrefix.Count
  }
}

if ($script:UserTempRoot -ine $expectedUserTemp) { throw "Resolved user temp root guard failed: $($script:UserTempRoot)" }
if (-not [IO.Directory]::Exists($script:EvidenceDir)) { throw "Evidence directory missing: $($script:EvidenceDir)" }
foreach ($newPath in @($beforePath, $afterPath, $evidencePath)) {
  if (Test-Path -LiteralPath $newPath) { throw "Refusing to overwrite existing evidence: $newPath" }
}
foreach ($priorName in $script:PriorEvidenceHashes.Keys) {
  if (-not (Test-Path -LiteralPath (Join-Path $script:EvidenceDir $priorName) -PathType Leaf)) { throw "Prior evidence file missing: $priorName" }
}

$startedDateTime = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$startedAt = $startedDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
$runId = 'cu04-temp-second-pass-' + $startedDateTime.ToString('yyyyMMdd-HHmmss')
Add-Event "SECOND_PASS_START id=$runId closedAllowList=$($script:TargetNames -join ',') userTemp=$($script:UserTempRoot) dTemp=$($script:DTempRoot)"

$priorBefore = Get-PriorEvidenceState
Add-Event "PRIOR_EVIDENCE_BEFORE allMatchPriorSealedValues=$($priorBefore.allMatchPriorSealedValues) files=$($priorBefore.priorFileCount)"
if (-not $priorBefore.allMatchPriorSealedValues) { throw 'Prior evidence changed before second pass; refusing to proceed' }

$dTempBefore = Get-MatchingTempDirectories -Root $script:DTempRoot
$userTempBefore = Get-MatchingTempDirectories -Root $script:UserTempRoot
$procBefore = Get-MsedgeObservation
Add-Event "BEFORE dTempCount=$($dTempBefore.candidateCount) userTempCount=$($userTempBefore.candidateCount) totalMsedge=$($procBefore.totalMsedgeProcessCount) msedgeReferencingPrefix=$($procBefore.msedgeProcessesReferencingDshCuCdpPrefixCount)"
foreach ($candidate in $userTempBefore.directories) {
  Add-Event ("BEFORE_USER_TEMP_CANDIDATE basename={0} authorized={1} parentStrict={2} prefix={3} reparse={4} edgeProfileLike={5}" -f $candidate.basename, $candidate.explicitlyAuthorizedInThisSecondPass, $candidate.parentStrictlyEqualsRoot, $candidate.basenameHasPrefix, $candidate.isReparsePoint, $candidate.edgeProfileLike)
}

$guardProblems = [System.Collections.Generic.List[string]]::new()
foreach ($targetName in $script:TargetNames) {
  $expectedPath = [IO.Path]::GetFullPath((Join-Path $script:UserTempRoot $targetName)).TrimEnd('\','/')
  $matches = @($userTempBefore.directories | Where-Object { $_.basename -ceq $targetName })
  if ($matches.Count -ne 1) { $guardProblems.Add("$targetName : expected exactly one direct directory, found $($matches.Count)"); continue }
  $candidate = $matches[0]
  if ($candidate.fullPath.TrimEnd('\','/') -ine $expectedPath) { $guardProblems.Add("$targetName : full path mismatch") }
  if (-not $candidate.parentStrictlyEqualsRoot) { $guardProblems.Add("$targetName : strict parent check failed") }
  if (-not $candidate.basenameHasPrefix) { $guardProblems.Add("$targetName : basename prefix check failed") }
  if ($candidate.isReparsePoint) { $guardProblems.Add("$targetName : reparse point detected") }
  if (-not $candidate.edgeProfileLike) { $guardProblems.Add("$targetName : Edge profile markers missing") }
}
$extraUserTempCandidates = @($userTempBefore.basenames | Where-Object { $_ -notin $script:TargetNames })
if ($extraUserTempCandidates.Count -gt 0) { $guardProblems.Add("unexpected userTemp matching directories outside closed allow-list: $($extraUserTempCandidates -join ',')") }
if ($procBefore.msedgeProcessesReferencingDshCuCdpPrefixCount -ne 0) {
  $guardProblems.Add("msedge processes referencing dsh-cu-cdp- remain: $($procBefore.msedgeProcessesReferencingDshCuCdpPrefixCount)")
}
$mayProceed = ($guardProblems.Count -eq 0)
Add-Event "PREFLIGHT mayProceed=$mayProceed guardProblems=$($guardProblems.Count)"
if (-not $mayProceed) {
  foreach ($problem in $guardProblems) { Add-Event "PREFLIGHT_PROBLEM $problem" }
}

$beforeSnapshot = [ordered]@{
  schemaVersion = 1
  kind = 'supplemental-temp-outside-d-second-pass-before'
  runId = $runId
  capturedAt = Get-NowPlus08
  timezone = '+08:00'
  authorization = [ordered]@{
    closedAllowListBasenames = @($script:TargetNames)
    parentRootRequired = $script:UserTempRoot
    note = 'Explicit follow-up authorization covers these six remaining dsh-cu-cdp-* Edge test-profile directories directly under the user Temp root. Deletion loop is restricted to this closed list; no wildcard deletion.'
  }
  environment = [ordered]@{
    userTempRoot = $script:UserTempRoot
    userTempRootMatchesExpected = ($script:UserTempRoot -ieq $expectedUserTemp)
    dTempRoot = $script:DTempRoot
    tempEnv = $env:TEMP
    tmpEnv = $env:TMP
    pwshVersion = $PSVersionTable.PSVersion.ToString()
  }
  observations = [ordered]@{
    dTemp = $dTempBefore
    userTemp = $userTempBefore
    msedge = $procBefore
  }
  preflight = [ordered]@{
    mayProceed = $mayProceed
    guardProblems = @($guardProblems)
    extraUserTempCandidatesOutsideAllowList = @($extraUserTempCandidates)
    allSixTargetsValidated = $mayProceed
  }
  priorEvidence = $priorBefore
}
Write-JsonFile -Path $beforePath -Object $beforeSnapshot
Add-Event "BEFORE_SNAPSHOT_WRITTEN path=$beforePath"

$targetResults = [System.Collections.Generic.List[object]]::new()
if (-not $mayProceed) {
  Add-Event 'DELETION_NOT_ATTEMPTED preflight guard failed; no directories touched'
  foreach ($targetName in $script:TargetNames) {
    $targetResults.Add([ordered]@{
      basename = $targetName
      fullPath = [IO.Path]::GetFullPath((Join-Path $script:UserTempRoot $targetName))
      status = 'blockedByPreflight'
      attemptsUsed = 0
      deleted = $false
      alreadyAbsent = $false
      error = 'preflight guard failed'
    })
  }
} else {
  foreach ($targetName in $script:TargetNames) {
    $expectedFull = [IO.Path]::GetFullPath((Join-Path $script:UserTempRoot $targetName))
    $result = [ordered]@{
      basename = $targetName
      fullPath = $expectedFull
      status = 'notAttempted'
      attemptsUsed = 0
      deleted = $false
      alreadyAbsent = $false
      error = ''
    }
    $removed = $false
    $alreadyAbsent = $false
    $lastError = ''
    for ($attempt = 1; $attempt -le 3; $attempt++) {
      $result.attemptsUsed = $attempt
      $guardFull = [IO.Path]::GetFullPath($expectedFull)
      $guardTrim = $guardFull.TrimEnd('\','/')
      $guardParent = [IO.Path]::GetDirectoryName($guardTrim)
      $guardLeaf = [IO.Path]::GetFileName($guardTrim)
      if ($guardParent -ine $script:UserTempRoot -or $guardLeaf -cne $targetName -or -not $guardLeaf.StartsWith($script:DirPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        $lastError = 'directory guard failed immediately before deletion'
        break
      }
      if (-not [IO.Directory]::Exists($guardFull)) {
        if ($attempt -eq 1) { $alreadyAbsent = $true }
        $removed = $true
        break
      }
      try {
        $itemNow = Get-Item -LiteralPath $guardFull -Force -ErrorAction Stop
        if ([bool]($itemNow.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
          $lastError = 'reparse point detected at deletion time; skipped'
          break
        }
        $childNow = @(Get-ChildItem -LiteralPath $guardFull -Force -ErrorAction Stop)
        $hasDefault = [bool]($childNow | Where-Object { $_.PSIsContainer -and $_.Name -ieq 'Default' })
        $hasLocalState = [bool]($childNow | Where-Object { -not $_.PSIsContainer -and $_.Name -ieq 'Local State' })
        if (-not ($hasDefault -and $hasLocalState)) {
          $lastError = 'Edge profile markers missing at deletion time; skipped'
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
      $result.deleted = (-not $alreadyAbsent)
      $result.alreadyAbsent = $alreadyAbsent
      $result.status = $(if ($alreadyAbsent) { 'alreadyAbsent' } elseif ($attempt -eq 1) { 'deleted' } else { 'deletedAfterRetry' })
      $result.error = ''
    } else {
      $result.status = 'failed'
      $result.error = $lastError
    }
    $targetResults.Add($result)
    Add-Event ("DELETE_TARGET basename={0} status={1} attempts={2} alreadyAbsent={3} error={4}" -f $targetName, $result.status, $result.attemptsUsed, $result.alreadyAbsent, $result.error)
  }
}

$dTempAfter = Get-MatchingTempDirectories -Root $script:DTempRoot
$userTempAfter = Get-MatchingTempDirectories -Root $script:UserTempRoot
$procAfter = Get-MsedgeObservation
$priorAfter = Get-PriorEvidenceState

$authorizedDeletionFailureCount = @($targetResults | Where-Object { $_.status -notin @('deleted', 'deletedAfterRetry', 'alreadyAbsent') }).Count
$deletedCount = @($targetResults | Where-Object { $_.deleted }).Count
$alreadyAbsentCount = @($targetResults | Where-Object { $_.alreadyAbsent -or $_.status -eq 'alreadyAbsent' }).Count
$residualTargets = @($targetResults | Where-Object { $_.basename -cin $userTempAfter.basenames -or $_.basename -cin $dTempAfter.basenames })
$dSatisfied = ($dTempAfter.candidateCount -eq 0)
$userSatisfied = ($userTempAfter.candidateCount -eq 0)
$allExpectedZeroSatisfied = ($dSatisfied -and $userSatisfied)
$priorPreserved = ($priorBefore.allMatchPriorSealedValues -and $priorAfter.allMatchPriorSealedValues)
if ($authorizedDeletionFailureCount -eq 0 -and $allExpectedZeroSatisfied -and $priorPreserved) { $status = 'success' }
else { $status = 'blocked_or_failed' }

Add-Event "AFTER dTempCount=$($dTempAfter.candidateCount) userTempCount=$($userTempAfter.candidateCount) totalMsedge=$($procAfter.totalMsedgeProcessCount) msedgeReferencingPrefix=$($procAfter.msedgeProcessesReferencingDshCuCdpPrefixCount)"
Add-Event ("AFTER_D_TEMP_BASENAMES " + ($dTempAfter.basenames -join ','))
Add-Event ("AFTER_USER_TEMP_BASENAMES " + ($userTempAfter.basenames -join ','))
Add-Event "PRIOR_EVIDENCE_AFTER allMatchPriorSealedValues=$($priorAfter.allMatchPriorSealedValues) unchanged=$priorPreserved"
Add-Event ("SECOND_PASS_RESULT status={0} deleted={1}/{2} authorizedFailureCount={3} dTempResidual={4} userTempResidual={5} allExpectedZeroSatisfied={6} priorEvidenceUnchanged={7}" -f $status, $deletedCount, $script:TargetNames.Count, $authorizedDeletionFailureCount, $dTempAfter.candidateCount, $userTempAfter.candidateCount, $allExpectedZeroSatisfied, $priorPreserved)

$afterSnapshot = [ordered]@{
  schemaVersion = 1
  kind = 'supplemental-temp-outside-d-second-pass-after'
  runId = $runId
  capturedAt = Get-NowPlus08
  timezone = '+08:00'
  observations = [ordered]@{
    dTemp = $dTempAfter
    userTemp = $userTempAfter
    msedge = $procAfter
  }
  authorizedDeletionResults = @($targetResults)
  expectedZeroCheck = [ordered]@{
    dTempExpectedCount = 0
    dTempActualCount = $dTempAfter.candidateCount
    dTempSatisfied = $dSatisfied
    userTempExpectedCount = 0
    userTempActualCount = $userTempAfter.candidateCount
    userTempSatisfied = $userSatisfied
    allExpectedZeroSatisfied = $allExpectedZeroSatisfied
  }
  priorEvidence = $priorAfter
}
Write-JsonFile -Path $afterPath -Object $afterSnapshot

$newContentEntries = [System.Collections.Generic.List[object]]::new()
foreach ($newName in @('temp-outside-d-second-pass-before.json', 'temp-outside-d-second-pass-after.json', 'temp-outside-d-second-pass-control.ps1')) {
  $newContentEntries.Add((Get-FileRecord (Join-Path $script:EvidenceDir $newName)))
}
$finishedAt = Get-NowPlus08
$evidence = [ordered]@{
  schemaVersion = 1
  kind = 'supplemental-temp-outside-d-second-pass-evidence'
  runId = $runId
  startedAt = $startedAt
  finishedAt = $finishedAt
  timezone = '+08:00'
  status = $status
  scope = [ordered]@{
    authorizedClosedAllowListBasenames = @($script:TargetNames)
    authorizedTargetCount = $script:TargetNames.Count
    deletionRule = 'Delete only the six explicitly authorized direct child directories under userTemp; each revalidated immediately before deletion for strict parent, exact basename, non-reparse, Edge profile markers; no wildcard deletion; no other directory or process touched.'
    priorEvidenceFilesPreserved = $priorPreserved
  }
  authorizedDeletion = [ordered]@{
    targetCount = $script:TargetNames.Count
    deletedCount = $deletedCount
    alreadyAbsentCount = $alreadyAbsentCount
    failureCount = $authorizedDeletionFailureCount
    residualAuthorizedTargetCount = $residualTargets.Count
    targetResults = @($targetResults)
  }
  expectedZeroCheck = [ordered]@{
    dTempExpectedCount = 0
    dTempActualCount = $dTempAfter.candidateCount
    dTempSatisfied = $dSatisfied
    userTempExpectedCount = 0
    userTempActualCount = $userTempAfter.candidateCount
    userTempSatisfied = $userSatisfied
    allExpectedZeroSatisfied = $allExpectedZeroSatisfied
  }
  tempRoots = [ordered]@{
    dTemp = [ordered]@{
      root = $script:DTempRoot
      beforeCount = $dTempBefore.candidateCount
      beforeBasenames = @($dTempBefore.basenames)
      afterCount = $dTempAfter.candidateCount
      afterBasenames = @($dTempAfter.basenames)
    }
    userTemp = [ordered]@{
      root = $script:UserTempRoot
      beforeCount = $userTempBefore.candidateCount
      beforeBasenames = @($userTempBefore.basenames)
      authorizedTargetBasenamesBefore = @($userTempBefore.basenames | Where-Object { $_ -cin $script:TargetNames })
      deletedAuthorizedBasenames = @($targetResults | Where-Object { $_.deleted } | ForEach-Object { $_.basename })
      afterCount = $userTempAfter.candidateCount
      afterBasenames = @($userTempAfter.basenames)
    }
  }
  msedgeObservation = [ordered]@{ before = $procBefore; after = $procAfter }
  priorEvidence = [ordered]@{
    priorFileCount = $priorBefore.priorFileCount
    unchangedByThisSecondPass = $priorPreserved
    before = $priorBefore
    after = $priorAfter
  }
  newEvidenceContentFiles = @($newContentEntries)
  selfHashNote = 'This second-pass evidence file and the three content files listed in newEvidenceContentFiles are new. All eleven prior evidence files remain byte-for-byte unchanged. The evidence file excludes itself from the internal list; its digest and byte size are reported separately.'
  events = @($script:Events)
}
Write-JsonFile -Path $evidencePath -Object $evidence

$newRecords = [System.Collections.Generic.List[object]]::new()
foreach ($newName in @('temp-outside-d-second-pass-before.json', 'temp-outside-d-second-pass-after.json', 'temp-outside-d-second-pass-control.ps1', 'temp-outside-d-second-pass-evidence.json')) {
  $newRecords.Add((Get-FileRecord (Join-Path $script:EvidenceDir $newName)))
}
foreach ($record in $newRecords) {
  Write-Output ("NEW_EVIDENCE_FILE name={0} bytes={1} sha256={2} path={3}" -f $record.name, $record.bytes, $record.sha256, $record.path)
}
Write-Output ("SECOND_PASS_RESULT status={0} deleted={1}/{2} failureCount={3} dTempResidual={4} userTempResidual={5} allExpectedZeroSatisfied={6} priorEvidenceUnchanged={7}" -f $status, $deletedCount, $script:TargetNames.Count, $authorizedDeletionFailureCount, $dTempAfter.candidateCount, $userTempAfter.candidateCount, $allExpectedZeroSatisfied, $priorPreserved)
if ($status -ne 'success') { exit 2 }
exit 0
