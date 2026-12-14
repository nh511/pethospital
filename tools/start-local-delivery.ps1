param([string]$DockerPath='docker')
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
foreach($name in @('.local/delivery.env','.local/delivery-images.env')){
 if(!(Test-Path -LiteralPath (Join-Path $projectRoot $name))){throw 'Run build-local-delivery.ps1 first; existing environment was preserved.'}
}
$options=@('compose','--project-directory',$projectRoot,'--env-file',(Join-Path $projectRoot '.local/delivery.env'),
 '--env-file',(Join-Path $projectRoot '.local/delivery-images.env'),'-f',(Join-Path $projectRoot 'infra/prod.compose.yaml'))
& $DockerPath @options config --quiet
if($LASTEXITCODE){throw 'Delivery compose validation failed; no expanded secrets were printed.'}
& $DockerPath @options up -d --wait --wait-timeout 240
if($LASTEXITCODE){throw 'Delivery health gate failed; preserve containers and inspect their health/status.'}
$public=Invoke-RestMethod -Uri 'http://127.0.0.1:18080/api/v1/hospital' -TimeoutSec 10
if($public.code -ne 'OK'){throw 'Same-origin hospital API verification failed.'}
Write-Output 'Isolated delivery is healthy at http://127.0.0.1:18080. Existing 8080/5173 demo services and volumes were preserved.'
