param(
    [Parameter(Mandatory = $true)][string]$JavaHome,
    [string]$NodePath = 'node',
    [string]$DockerPath = 'docker'
)

$ErrorActionPreference = 'Stop'
$scenarios = @('Clinic', 'Schedule', 'Guides', 'Standards', 'Triage', 'Knowledge', 'Index', 'Reports', 'Personal', 'Logs')
$completed = 0
foreach ($scenario in $scenarios) {
    Write-Host "正在执行真实 Web 场景 $scenario"
    & (Join-Path $PSScriptRoot 'run-health-web-live.ps1') -JavaHome $JavaHome -NodePath $NodePath -DockerPath $DockerPath -Scenario $scenario
    $completed++
    Write-Host "真实 Web 场景已通过 $completed/$($scenarios.Count)"
}
Write-Host '真实 Web 角色流程联合验收通过。'
