<#
.SYNOPSIS
  Sends a task to the DevFactory server, waits and downloads the result. It does not need Python.
.EXAMPLE
  $env:DEVFACTORY_URL = "https://devfactory.lan"
  $env:DEVFACTORY_API_TOKEN = "<token>"
  .\devfactory.ps1 -Prompt "A temperature converter" -Languages en,fr
.EXAMPLE
  .\devfactory.ps1 -File .\task.txt -Out .\result
#>
[CmdletBinding()]
param(
    [string]$Prompt,
    [string]$File,
    [string[]]$Languages = @("en"),
    [string]$Out,
    [string]$Url = $env:DEVFACTORY_URL,
    [string]$Token = $env:DEVFACTORY_API_TOKEN,
    [int]$PollSeconds = 10,
    [int]$TimeoutMinutes = 120
)
$ErrorActionPreference = "Stop"

if (-not $Url) { throw "Give -Url or set DEVFACTORY_URL." }
if ($File) { $Prompt = Get-Content -Path $File -Raw -Encoding UTF8 }
if (-not $Prompt) { throw "Give -Prompt or -File." }

$headers = @{}
if ($Token) { $headers.Authorization = "Bearer $Token" }
$base = $Url.TrimEnd("/")

# "en,fr" may arrive as a single text from the External Tools of Visual Studio.
$codes = @($Languages | ForEach-Object { $_ -split "," } | Where-Object { $_ })
$body = @{ prompt = [string]$Prompt; languages = $codes } | ConvertTo-Json
$job = Invoke-RestMethod -Method Post -Uri "$base/v1/jobs" -Headers $headers `
    -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
Write-Host "Job $($job.id) queued."

$seen = 0
$deadline = (Get-Date).AddMinutes($TimeoutMinutes)
do {
    Start-Sleep -Seconds $PollSeconds
    $state = Invoke-RestMethod -Uri "$base/v1/jobs/$($job.id)" -Headers $headers
    $lines = @($state.progress)
    if ($lines.Count -gt $seen) { $lines[$seen..($lines.Count - 1)] | ForEach-Object { Write-Host $_ }; $seen = $lines.Count }
    if ((Get-Date) -gt $deadline) { throw "Timed out. Job $($job.id) is still on the server." }
} while ($state.status -notin "done", "error", "cancelled")

if (-not $Out) { $Out = "devfactory-$($job.id.Substring(0, 8))" }
$zip = Join-Path ([IO.Path]::GetTempPath()) "$($job.id).zip"
Invoke-WebRequest -Uri "$base/v1/jobs/$($job.id)/artifacts.zip" -Headers $headers -OutFile $zip -UseBasicParsing
Expand-Archive -Path $zip -DestinationPath $Out -Force
Remove-Item $zip
Write-Host "Files in $((Resolve-Path $Out).Path)"

if ($state.status -eq "error") { Write-Error $state.error }
$state.result | Format-List
if ($state.result.status -eq "tests_failed") { exit 1 }
