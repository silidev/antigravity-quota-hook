Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'scripts\Check-QuotaResetReminder.ps1'
$thisFile = $MyInvocation.MyCommand.Path

function Assert-Equals {
    param(
        [string]$TestName,
        $Expected,
        $Actual
    )
    if ($Expected -ne $Actual) {
        throw "FAIL [$TestName] in $thisFile`: expected '$Expected', got '$Actual'"
    }
}

$sampleJson = @'
{
  "command": {
    "data": {
      "groups": [
        {
          "name": "Gemini Models",
          "buckets": [
            { "id": "gemini-weekly", "window": "weekly", "reset_time": "2026-12-20T10:36:51Z" },
            { "id": "gemini-5h", "window": "5h", "reset_time": "2026-12-18T18:27:51Z" }
          ]
        },
        {
          "name": "Claude and GPT models",
          "buckets": [
            { "id": "3p-weekly", "window": "weekly", "reset_time": "2026-12-19T15:25:31Z" }
          ]
        }
      ]
    }
  }
}
'@

$tempState = Join-Path ([System.IO.Path]::GetTempPath()) ("quota-reset-test-" + [Guid]::NewGuid().ToString('N') + '.json')

try {
    # 1. Both > 24h away -> 0 notifications
    $out1 = & $scriptPath -UsageJson $sampleJson -NowUtc '2026-12-18T14:00:00Z' -StatePath $tempState -DryRun
    $arr1 = @($out1 | ConvertFrom-Json)
    Assert-Equals -TestName 'MoreThan24hNoNotify' -Expected 0 -Actual $arr1.Count

    # 2. Claude/GPT <= 24h away, Gemini > 24h away -> 1 notification
    $out2 = & $scriptPath -UsageJson $sampleJson -NowUtc '2026-12-18T16:00:00Z' -StatePath $tempState -DryRun
    $arr2 = @($out2 | ConvertFrom-Json)
    Assert-Equals -TestName 'Within24hNotifiesOnce_Count' -Expected 1 -Actual $arr2.Count
    Assert-Equals -TestName 'Within24hNotifiesOnce_Key' -Expected '3p-weekly' -Actual $arr2[0].Key

    # 3. Persist state and verify jittered reset_time (<12h) does NOT re-notify
    @{ '3p-weekly' = '2026-12-19T15:25:31+00:00' } | ConvertTo-Json | Set-Content -LiteralPath $tempState -Encoding UTF8
    $jitteredJson = $sampleJson -replace '2026-12-19T15:25:31Z', '2026-12-19T15:26:05Z'
    $out3 = & $scriptPath -UsageJson $jitteredJson -NowUtc '2026-12-18T18:00:00Z' -StatePath $tempState -DryRun
    $arr3 = @($out3 | ConvertFrom-Json)
    Assert-Equals -TestName 'JitteredResetDoesNotDuplicate' -Expected 0 -Actual $arr3.Count

    # 4. Both within 24h (3p already notified, gemini new) -> only gemini notifies
    $out4 = & $scriptPath -UsageJson $sampleJson -NowUtc '2026-12-19T12:00:00Z' -StatePath $tempState -DryRun
    $arr4 = @($out4 | ConvertFrom-Json)
    Assert-Equals -TestName 'SecondGroupNotifiesIndependently_Count' -Expected 1 -Actual $arr4.Count
    Assert-Equals -TestName 'SecondGroupNotifiesIndependently_Key' -Expected 'gemini-weekly' -Actual $arr4[0].Key

    # 5. Next week's reset (>12h jump) notifies again
    $nextWeekJson = $sampleJson -replace '2026-12-19T15:25:31Z', '2026-12-26T15:25:31Z'
    $out5 = & $scriptPath -UsageJson $nextWeekJson -NowUtc '2026-12-25T16:00:00Z' -StatePath $tempState -DryRun
    $arr5 = @($out5 | ConvertFrom-Json)
    Assert-Equals -TestName 'NextCycleNotifiesAgain_Count' -Expected 1 -Actual $arr5.Count
    Assert-Equals -TestName 'NextCycleNotifiesAgain_Key' -Expected '3p-weekly' -Actual $arr5[0].Key

    # 6. Already passed reset_time -> 0 notifications
    $out6 = & $scriptPath -UsageJson $sampleJson -NowUtc '2026-12-21T00:00:00Z' -StatePath $tempState -DryRun
    $arr6 = @($out6 | ConvertFrom-Json)
    Assert-Equals -TestName 'ExpiredResetDoesNotNotify' -Expected 0 -Actual $arr6.Count

    Write-Host 'ALL 6 QUOTA RESET REMINDER TESTS PASSED'
} finally {
    Remove-Item -LiteralPath $tempState -ErrorAction SilentlyContinue
}
