[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$JavaHome
)

$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'run-maven.ps1') -JavaHome $JavaHome -MavenArgs @('-o', '-Pit', '-Dit.test=M1109IT', 'verify')

$projectRoot = Split-Path $PSScriptRoot -Parent
$report = Join-Path $projectRoot 'server/target/rag-evaluation/M1109.json'
$result = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
Write-Output ("Recall@5 {0:P2} / {1} positive and {2} out-of-domain cases / wrong species {3} / unpublished {4}" -f
    $result.recallAt5, $result.positiveCases, $result.negativeCases, $result.wrongSpecies, $result.unpublished)
Write-Output $report
