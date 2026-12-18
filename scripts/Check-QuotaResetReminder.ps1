<#
.SYNOPSIS
    Checks Antigravity weekly quota reset times and notifies the user 24 hours before reset.
#>
[CmdletBinding()]
param(
    [string]$StatePath = (Join-Path (Split-Path $PSScriptRoot -Parent) '.state\reset-reminder-state.json'),
    [string]$NotifyScript = 'C:\Users\helge\.gemini\config\plugins\GMD - Global Agents-md\scripts\Notify-User.ps1',
    [string]$UsageJson,
    [string]$NowUtc,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-UsagePayload {
    param([string]$OverrideJson)
    if ($OverrideJson) {
        return $OverrideJson | ConvertFrom-Json
    }
    $raw = & agy usage --json 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $raw) {
        return $null
    }
    return ($raw -join "`n") | ConvertFrom-Json
}

function Read-ReminderState {
    param([string]$Path)
    $map = @{}
    if (Test-Path -LiteralPath $Path) {
        try {
            $parsed = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($parsed) {
                foreach ($prop in $parsed.PSObject.Properties) {
                    $val = $prop.Value
                    if ($val -is [DateTime] -or $val -is [DateTimeOffset]) {
                        $map[$prop.Name] = ([DateTimeOffset]$val).ToString('o')
                    } else {
                        $map[$prop.Name] = [string]$val
                    }
                }
            }
        } catch { }
    }
    return $map
}

function Write-ReminderState {
    param([string]$Path, [hashtable]$State)
    $dir = Split-Path $Path -Parent
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $State | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Path -Encoding UTF8
}

function Should-NotifyReset {
    param(
        [DateTimeOffset]$ResetTime,
        [DateTimeOffset]$Now,
        [string]$LastNotifiedIso
    )
    $remainingHours = ($ResetTime - $Now).TotalHours
    if ($remainingHours -le 0 -or $remainingHours -gt 24) {
        return $false
    }
    if (-not $LastNotifiedIso) {
        return $true
    }
    $lastReset = [DateTimeOffset]::MinValue
    if (-not [DateTimeOffset]::TryParse($LastNotifiedIso, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$lastReset)) {
        return $true
    }
    # Ignore minor reset_time jitter (<12h) within the same weekly cycle
    return ([Math]::Abs(($ResetTime - $lastReset).TotalHours) -ge 12)
}

$now = if ($NowUtc) { [DateTimeOffset]::Parse($NowUtc) } else { [DateTimeOffset]::UtcNow }
$payload = Get-UsagePayload -OverrideJson $UsageJson
if (-not $payload -or -not $payload.command -or -not $payload.command.data -or -not $payload.command.data.groups) {
    exit 0
}

$state = Read-ReminderState -Path $StatePath
$stateChanged = $false
$notifications = @()

foreach ($group in $payload.command.data.groups) {
    $weekly = $group.buckets | Where-Object {
        $_.window -eq 'weekly' -and
        -not ($_.PSObject.Properties['disabled'] -and $_.disabled) -and
        ($_.PSObject.Properties['reset_time'] -and $_.reset_time)
    } | Select-Object -First 1
    if (-not $weekly) { continue }

    $rawReset = $weekly.reset_time
    if ($rawReset -is [DateTimeOffset]) {
        $resetTime = $rawReset
    } elseif ($rawReset -is [DateTime]) {
        $resetTime = [DateTimeOffset]$rawReset
    } else {
        $resetTime = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParse([string]$rawReset, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$resetTime)) { continue }
    }

    $key = if ($weekly.id) { [string]$weekly.id } else { [string]$group.name }
    $lastIso = if ($state.ContainsKey($key)) { $state[$key] } else { '' }

    if (Should-NotifyReset -ResetTime $resetTime -Now $now -LastNotifiedIso $lastIso) {
        $hoursLeft = [Math]::Round(($resetTime - $now).TotalHours, 1)
        $resetLocal = $resetTime.ToLocalTime()
        $title = "Quota-Reset in ca. $hoursLeft Std. ($($group.name))"
        $message = "In Muse bzw. Google Drive in die 'zu viele Tokens'-To-do-Liste gucken! (Reset: $($resetLocal.ToString('dd.MM. HH:mm')) Uhr)"

        $notifications += [pscustomobject]@{
            Key     = $key
            Group   = [string]$group.name
            Title   = $title
            Message = $message
            Reset   = $resetTime.ToString('o')
        }

        if (-not $DryRun -and (Test-Path -LiteralPath $NotifyScript)) {
            & pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $NotifyScript `
                -Title $title `
                -Message $message `
                -AppId 'AntigravityQuotaHook' `
                -AppDisplayName 'Antigravity Quota Hook'
        }

        $state[$key] = $resetTime.ToString('o')
        $stateChanged = $true
    }
}

if ($stateChanged -and -not $DryRun) {
    Write-ReminderState -Path $StatePath -State $state
}

if ($DryRun) {
    ConvertTo-Json -InputObject @($notifications) -Depth 3
}
