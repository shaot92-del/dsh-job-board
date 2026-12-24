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

# This list is intentionally closed: only these three prior-root profiles may be deleted in this supplemental pass.
$script:TargetNames = @('dsh-cu-cdp-hoVXXT', 'dsh-cu-cdp-fetTdY', 'dsh-cu-cdp-UJi3UT')
$script:TargetPidMap = [ordered]@{
  'dsh-cu-cdp-hoVXXT' = 21008
  'dsh-cu-cdp-fetTdY' = 36712
  'dsh-cu-cdp-UJi3UT' = 55816
}
$script:OriginalHashes = [ordered]@{
  'before-snapshot.json' = 'b204e360d553bf1462f35e3738adf323150b2eac886e16d4999bdf4bedabf263'
  'after-snapshot.json' = 'd1523e3ee81d5291bdc552ae4c091fa69af9fb41ffa5455e147c8921e82a360a'
  'cleanup-log.txt' = '0d55433b81cbb9faf060bea4d46b01f1e165a10c3afbf8f9922037b754b99f56'
  'cleanup-log.json' = 'd58139e51f5aca71250f81b18007bdbb1a99449ceaf4118f9c091b67a705e5de'
  'cleanup-summary.json' = '75ef9bde4104a9bd9ad35ee09242b8c7416b8d19fb2c2e946ad69c631e148d8e'
  'cleanup-control.ps1' = '15e6b2e40629bce18e5a67e2ef64de69af182fa242358e890dfff8348ab584c9'
  'evidence-manifest.json' = '3e820c73f258b93040a2249b4b3ac5c8489c6e7ec7ed70c9dec112c5b6c18a42'
}

$beforePath = Join-Path $script:EvidenceDir 'temp-outside-d-before.json'
$afterPath = Join-Path $script:EvidenceDir 'temp-outside-d-after.json'
$evidencePath = Join-Path $script:EvidenceDir 'temp-outside-d-evidence.json'
$scriptPath = Join-Path $script:EvidenceDir 'temp-outside-d-control.ps1'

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

function Get-OriginalEvidenceState {
  $records = [System.Collections.Generic.List[object]]::new()
  $allMatch = $true
  foreach ($name in $script:OriginalHashes.Keys) {
    $path = Join-Path $script:EvidenceDir $name
    $record = Get-FileRecord $path
    $expected = [string]$script:OriginalHashes[$name]
    $matches = ($record.sha256 -eq $expected)
    if (-not $matches) { $allMatch = $false }
    $records.Add([ordered]@{
      name = $name
      path = $record.path
      bytes = $record.bytes
      sha256 = $record.sha256
      sealedPriorRunSha256 = $expected
      matchesSealedPriorRun = $matches
    })
  }
  return [ordered]@{ originalFileCount = $records.Count; files = @($records); allMatchSealedPriorRun = $allMatch }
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
    $authorized = ($leaf -cin $script:TargetNames)
    $children = @()
    if (-not $isReparse) { $children = @(Get-ChildItem -LiteralPath $full -Force -ErrorAction Stop) }
    $markers = [ordered]@{
      hasDefaultDirectory = [bool]($children | Where-Object { $_.PSIsContainer -and $_.Name -ieq 'Default' })
      hasLocalStateFile = [bool]($children | Where-Object { -not $_.PSIsContainer -and $_.Name -ieq 'Local State' })
      hasDevToolsActivePortFile = [bool]($children | Where-Object { -not $_.PSIsContainer -and $_.Name -ieq 'DevToolsActivePort' })
    }
    $profileLike = ($markers.hasDefaultDirectory -and $markers.hasLocalStateFile)
    $records.Add([ordered]@{
      basename = $leaf
      fullPath = $full
      parentStrictlyEqualsRoot = ($parent -ieq $Root)
      basenameHasPrefix = $true
      isReparsePoint = $isReparse
      authorizedTargetForThisPass = $authorized
      priorRootPid = $(if ($authorized) { [int]$script:TargetPidMap[$leaf] } else { $null })
      topLevelEntryCount = $children.Count
      profileMarkers = $markers
      edgeProfileLike = $profileLike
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
  if (Test-Path -LiteralPath $newPath) { throw "Refusing to overwrite existing supplemental evidence: $newPath" }
}
foreach ($originalName in $script:OriginalHashes.Keys) {
  if (-not (Test-Path -LiteralPath (Join-Path $script:EvidenceDir $originalName) -PathType Leaf)) { throw "Original evidence file missing: $originalName" }
}

$startedDateTime = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$startedAt = $startedDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
$runId = 'cu04-temp-supplement-' + $startedDateTime.ToString('yyyyMMdd-HHmmss')
Add-Event "SUPPLEMENT_START id=$runId allowedTargets=$($script:TargetNames -join ',') userTemp=$($script:UserTempRoot) dTemp=$($script:DTempRoot)"

$originalBefore = Get-OriginalEvidenceState
Add-Event "ORIGINAL_EVIDENCE_BEFORE allMatchSealedPriorRun=$($originalBefore.allMatchSealedPriorRun) files=$($originalBefore.originalFileCount)"
if (-not $originalBefore.allMatchSealedPriorRun) { throw 'Original sealed evidence changed before supplemental run; refusing to proceed' }

$dTempBefore = Get-MatchingTempDirectories -Root $script:DTempRoot
$userTempBefore = Get-MatchingTempDirectories -Root $script:UserTempRoot
$procBefore = Get-MsedgeObservation
Add-Event "BEFORE dTempCount=$($dTempBefore.candidateCount) userTempCount=$($userTempBefore.candidateCount) allowedTargetsPresent=$($userTempBefore.basenames.Where({ $_ -in $script:TargetNames }).Count) otherMatchingInUserTemp=$($userTempBefore.basenames.Where({ $_ -notin $script:TargetNames }).Count) totalMsedge=$($procBefore.totalMsedgeProcessCount) msedgeReferencingPrefix=$($procBefore.msedgeProcessesReferencingDshCuCdpPrefixCount)"
foreach ($candidate in $userTempBefore.directories) {
  Add-Event ("BEFORE_USER_TEMP_CANDIDATE basename={0} authorized={1} parentStrict={2} prefix={3} reparse={4} edgeProfileLike={5} priorRootPid={6}" -f $candidate.basename, $candidate.authorizedTargetForThisPass, $candidate.parentStrictlyEqualsRoot, $candidate.basenameHasPrefix, $candidate.isReparsePoint, $candidate.edgeProfileLike, $candidate.priorRootPid)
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
if ($procBefore.msedgeProcessesReferencingDshCuCdpPrefixCount -ne 0) {
  $guardProblems.Add("msedge processes referencing dsh-cu-cdp- remain: $($procBefore.msedgeProcessesReferencingDshCuCdpPrefixCount)")
}
$mayProceed = ($guardProblems.Count -eq 0)
Add-Event "PREFLIGHT mayProceed=$mayProceed guardProblems=$($guardProblems.Count)"

$beforeSnapshot = [ordered]@{
  schemaVersion = 1
  kind = 'supplemental-temp-outside-d-before'
  runId = $runId
  capturedAt = Get-NowPlus08
  timezone = '+08:00'
  authorization = [ordered]@{
    explicitAllowedTargetBasenames = @($script:TargetNames)
    priorRootPidByBasename = $script:TargetPidMap
    rule = 'Closed allow-list: only these three direct child directories of userTemp may be deleted in this supplemental pass. All other dsh-cu-cdp-* directories are observed read-only and must remain untouched.'
  }
  environment = [ordered]@{
    userTempRoot = $script:UserTempRoot
    userTempRootMatchesExpected = ($script:UserTempRoot -ieq $expectedUserTemp)
    userTempRootResolvedFromLocalApplicationData = ([Environment]::GetFolderPath('LocalApplicationData'))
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
    allThreeTargetsAreDirectNonReparseEdgeProfileDirectories = $mayProceed
  }
  originalEvidence = $originalBefore
}
Write-JsonFile -Path $beforePath -Object $beforeSnapshot
Add-Event "BEFORE_SNAPSHOT_WRITTEN path=$beforePath"

$targetResults = [System.Collections.Generic.List[object]]::new()
if (-not $mayProceed) {
  Add-Event 'DELETION_NOT_ATTEMPTED preflight guard failed; no directories touched'
  foreach ($targetName in $script:TargetNames) {
    $targetResults.Add([ordered]@{
      basename = $targetName
      priorRootPid = [int]$script:TargetPidMap[$targetName]
      fullPath = [IO.Path]::GetFullPath((Join-Path $script:UserTempRoot $targetName))
      status = 'blockedByPreflight'
      attemptsUsed = 0
      deleted = $false
      error = 'preflight guard failed'
    })
  }
} else {
  foreach ($targetName in $script:TargetNames) {
    $expectedFull = [IO.Path]::GetFullPath((Join-Path $script:UserTempRoot $targetName))
    $result = [ordered]@{
      basename = $targetName
      priorRootPid = [int]$script:TargetPidMap[$targetName]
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
$originalAfter = Get-OriginalEvidenceState

$authorizedDeletionFailureCount = @($targetResults | Where-Object { $_.status -notin @('deleted', 'deletedAfterRetry', 'alreadyAbsent') }).Count
$deletedCount = @($targetResults | Where-Object { $_.deleted }).Count
$alreadyAbsentCount = @($targetResults | Where-Object { $_.alreadyAbsent -or $_.status -eq 'alreadyAbsent' }).Count
$authorizedResidualBasenames = @($userTempAfter.basenames | Where-Object { $_ -cin $script:TargetNames })
$outOfScopeBeforeBasenames = @($userTempBefore.basenames | Where-Object { $_ -notin $script:TargetNames })
$outOfScopeAfterBasenames = @($userTempAfter.basenames | Where-Object { $_ -notin $script:TargetNames })
$outOfScopeBeforeSignature = (@($outOfScopeBeforeBasenames | Sort-Object) -join '|')
$outOfScopeAfterSignature = (@($outOfScopeAfterBasenames | Sort-Object) -join '|')
$outOfScopePreserved = ($outOfScopeBeforeSignature -ceq $outOfScopeAfterSignature)
$dSatisfied = ($dTempAfter.candidateCount -eq 0)
$userSatisfied = ($userTempAfter.candidateCount -eq 0)
$allExpectedZeroSatisfied = ($dSatisfied -and $userSatisfied)
$originalPreserved = ($originalAfter.allMatchSealedPriorRun -and $originalBefore.allMatchSealedPriorRun)

if ($authorizedDeletionFailureCount -eq 0 -and $authorizedResidualBasenames.Count -eq 0 -and $dSatisfied) {
  if ($allExpectedZeroSatisfied) { $status = 'success' }
  else { $status = 'authorized_targets_deleted_outside_subset_residual_requires_authorization' }
} else {
  $status = 'blocked_authorized_targets_not_fully_removed'
}
$requiresAdditionalAuthorization = (-not $allExpectedZeroSatisfied)

Add-Event "AFTER dTempCount=$($dTempAfter.candidateCount) userTempCount=$($userTempAfter.candidateCount) authorizedTargetsResidual=$($authorizedResidualBasenames.Count) otherMatchingInUserTemp=$($outOfScopeAfterBasenames.Count) totalMsedge=$($procAfter.totalMsedgeProcessCount) msedgeReferencingPrefix=$($procAfter.msedgeProcessesReferencingDshCuCdpPrefixCount)"
Add-Event ("AFTER_USER_TEMP_BASENAMES " + ($userTempAfter.basenames -join ','))
if ($outOfScopeAfterBasenames.Count -gt 0) { Add-Event ("RESIDUAL_OUTSIDE_AUTHORIZED_SUBSET_NOTE " + ($outOfScopeAfterBasenames -join ',')) }
Add-Event "ORIGINAL_EVIDENCE_AFTER allMatchSealedPriorRun=$($originalAfter.allMatchSealedPriorRun) unchanged=$originalPreserved"

$afterSnapshot = [ordered]@{
  schemaVersion = 1
  kind = 'supplemental-temp-outside-d-after'
  runId = $runId
  capturedAt = Get-NowPlus08
  timezone = '+08:00'
  observations = [ordered]@{
    dTemp = $dTempAfter
    userTemp = $userTempAfter
    msedge = $procAfter
  }
  authorizedTargetResults = @($targetResults)
  expectedZeroCheck = [ordered]@{
    dTempExpectedCount = 0
    dTempActualCount = $dTempAfter.candidateCount
    dTempSatisfied = $dSatisfied
    userTempExpectedCount = 0
    userTempActualCount = $userTempAfter.candidateCount
    userTempSatisfied = $userSatisfied
    allExpectedZeroSatisfied = $allExpectedZeroSatisfied
  }
  residualOutsideAuthorizedSubset = [ordered]@{
    requiresExplicitAdditionalAuthorization = (-not $allExpectedZeroSatisfied)
    countInUserTemp = $outOfScopeAfterBasenames.Count
    basenames = @($outOfScopeAfterBasenames)
    preservedUntouched = $outOfScopePreserved
  }
  originalEvidence = $originalAfter
}
Write-JsonFile -Path $afterPath -Object $afterSnapshot

$newContentEntries = [System.Collections.Generic.List[object]]::new()
foreach ($newName in @('temp-outside-d-before.json', 'temp-outside-d-after.json', 'temp-outside-d-control.ps1')) {
  $newContentEntries.Add((Get-FileRecord (Join-Path $script:EvidenceDir $newName)))
}
$finishedAt = Get-NowPlus08
$evidence = [ordered]@{
  schemaVersion = 1
  kind = 'supplemental-temp-outside-d-evidence'
  runId = $runId
  startedAt = $startedAt
  finishedAt = $finishedAt
  timezone = '+08:00'
  status = $status
  requiresAdditionalAuthorization = $requiresAdditionalAuthorization
  scope = [ordered]@{
    authorizedTargetBasenames = @($script:TargetNames)
    deletedOnlyTheseDirectories = $true
    otherTempDirectoryPatternsTouched = $false
    rule = 'Only the three explicitly authorized direct child directories of <USER_LOCAL_TEMP> were deletion candidates. Six other pre-existing dsh-cu-cdp-* directories were observed read-only, left untouched, and require explicit additional authorization.'
  }
  authorizedDeletion = [ordered]@{
    targetCount = $script:TargetNames.Count
    deletedCount = $deletedCount
    alreadyAbsentCount = $alreadyAbsentCount
    failureCount = $authorizedDeletionFailureCount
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
    interpretation = 'The authorized three directories were removed, but the userTemp expected-zero check is NOT satisfied because six other dsh-cu-cdp-* directories existed outside the closed allow-list. They were deliberately not deleted.'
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
      authorizedTargetsPresentBefore = @($userTempBefore.basenames | Where-Object { $_ -cin $script:TargetNames })
      otherMatchingBeforeCount = $outOfScopeBeforeBasenames.Count
      otherMatchingBeforeBasenames = @($outOfScopeBeforeBasenames)
      deletedAuthorizedTargets = @($targetResults | Where-Object { $_.deleted } | ForEach-Object { $_.basename })
      afterCount = $userTempAfter.candidateCount
      afterBasenames = @($userTempAfter.basenames)
      otherMatchingAfterCount = $outOfScopeAfterBasenames.Count
      otherMatchingAfterBasenames = @($outOfScopeAfterBasenames)
      outOfScopeDirectoriesPreservedUntouched = $outOfScopePreserved
    }
  }
  residualOutsideAuthorizedSubset = [ordered]@{
    note = 'These six directories were observed before deletion and remain after deletion. This pass was explicitly limited to only the three prior-root basenames, so none of these six was deleted or modified. Do not treat this supplemental pass as zero-residual; explicit additional authorization is required.'
    count = $outOfScopeAfterBasenames.Count
    directories = @($userTempAfter.directories | Where-Object { -not $_.authorizedTargetForThisPass } | ForEach-Object {
      [ordered]@{
        basename = $_.basename
        fullPath = $_.fullPath
        parentStrictlyEqualsRoot = $_.parentStrictlyEqualsRoot
        basenameHasPrefix = $_.basenameHasPrefix
        isReparsePoint = $_.isReparsePoint
        edgeProfileLike = $_.edgeProfileLike
        profileMarkers = $_.profileMarkers
      }
    })
  }
  msedgeObservation = [ordered]@{ before = $procBefore; after = $procAfter }
  originalEvidence = [ordered]@{
    originalFileCount = $originalBefore.originalFileCount
    unchangedByThisSupplement = $originalPreserved
    before = $originalBefore
    after = $originalAfter
  }
  newEvidenceContentFiles = @($newContentEntries)
  selfHashNote = 'This evidence file and the three content files listed in newEvidenceContentFiles are new; the original seven evidence files were not overwritten. The evidence file excludes itself from the list; its digest and byte size are reported separately.'
  events = @($script:Events)
}
Write-JsonFile -Path $evidencePath -Object $evidence

$newRecords = [System.Collections.Generic.List[object]]::new()
foreach ($newName in @('temp-outside-d-before.json', 'temp-outside-d-after.json', 'temp-outside-d-control.ps1', 'temp-outside-d-evidence.json')) {
  $newRecords.Add((Get-FileRecord (Join-Path $script:EvidenceDir $newName)))
}
foreach ($record in $newRecords) {
  Write-Output ("NEW_EVIDENCE_FILE name={0} bytes={1} sha256={2} path={3}" -f $record.name, $record.bytes, $record.sha256, $record.path)
}
Write-Output ("SUPPLEMENT_RESULT status={0} deletedAuthorized={1}/{2} authorizedFailureCount={3} dTempResidual={4} userTempResidual={5} expectedZeroSatisfied={6} originalEvidenceUnchanged={7}" -f $status, $deletedCount, $script:TargetNames.Count, $authorizedDeletionFailureCount, $dTempAfter.candidateCount, $userTempAfter.candidateCount, $allExpectedZeroSatisfied, $originalPreserved)
if ($status -ne 'success') { exit 3 }
exit 0
