# scripts/deploy/restart-guard.ps1
# Pure helper function for checking whether a DSH restart is currently in progress.

function Test-RestartInProgress {
    [CmdletBinding()]
    param(
        [string[]]$TaskNames = @('DSHBounceNow', 'DSHUpgradeSwap', 'DSHBounceInline', 'DSHBounce'),
        [int]$WindowMinutes = 5
    )

    $now = Get-Date

    foreach ($taskName in $TaskNames) {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        if (-not $task) {
            continue
        }

        $stateStr = [string]$task.State
        if ($stateStr -eq 'Running') {
            return @{
                InProgress = $true
                TaskName   = $taskName
                State      = $stateStr
                Reason     = 'Running'
            }
        }

        $info = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction SilentlyContinue
        if ($info) {
            if ($info.LastRunTime -and $info.LastRunTime -ne [datetime]::MinValue) {
                $elapsedMin = ($now - [datetime]$info.LastRunTime).TotalMinutes
                if ($elapsedMin -ge 0 -and $elapsedMin -le $WindowMinutes) {
                    return @{
                        InProgress = $true
                        TaskName   = $taskName
                        State      = $stateStr
                        Reason     = 'RecentLastRun'
                    }
                }
            }

            if ($info.NextRunTime -and $info.NextRunTime -ne [datetime]::MinValue) {
                $deltaMin = ([datetime]$info.NextRunTime - $now).TotalMinutes
                if ($deltaMin -ge 0 -and $deltaMin -le $WindowMinutes) {
                    return @{
                        InProgress = $true
                        TaskName   = $taskName
                        State      = $stateStr
                        Reason     = 'UpcomingNextRun'
                    }
                }
            }
        }
    }

    return @{
        InProgress = $false
        TaskName   = $null
        State      = $null
        Reason     = 'None'
    }
}
