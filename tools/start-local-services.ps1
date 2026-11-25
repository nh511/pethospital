param([string]$DockerPath='docker')
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
$docker=(Get-Command $DockerPath -ErrorAction Stop).Source
$existing=@(& $docker ps -a --format '{{.Names}}')
foreach($name in @('pet-hospital-mysql-1','pet-hospital-qdrant-1','pet-hospital-storage-1')){
 if($existing -notcontains $name){throw "Existing dependency missing: $name. Use infra/compose.yaml to prepare it; no data was recreated."}
}
& $docker start pet-hospital-mysql-1 pet-hospital-qdrant-1 pet-hospital-storage-1 | Out-Null
if($LASTEXITCODE){throw 'Local data services failed to start.'}
$localDir=Join-Path $projectRoot '.local'
$tokenPath=Join-Path $localDir 'demo-services.env'
$utf8=[Text.UTF8Encoding]::new($false)
if(!(Test-Path -LiteralPath $tokenPath)){
 $bytes=New-Object byte[] 32
 $generator=[Security.Cryptography.RandomNumberGenerator]::Create()
 try{$generator.GetBytes($bytes)}finally{$generator.Dispose()}
 $token=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
 $stream=[IO.File]::Open($tokenPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
 try{$payload=$utf8.GetBytes("EMBEDDING_INTERNAL_TOKEN=$token`n");$stream.Write($payload,0,$payload.Length)}finally{$stream.Dispose()}
}
$line=[IO.File]::ReadAllText($tokenPath).Trim()
if($line -notmatch '^EMBEDDING_INTERNAL_TOKEN=([0-9a-f]{64})$'){throw 'Existing local service credentials were preserved; format is not recognized.'}
$token=$matches[1]
$models=Join-Path $localDir 'embedding/models'
if(!(Test-Path -LiteralPath $models -PathType Container)){throw 'Cached real embedding model is missing. Follow embedding/README.md.'}
$imageId=& $docker image inspect pet-hospital-embedding:m1104 --format '{{.Id}}'
if($LASTEXITCODE){throw 'The verified local embedding image is missing. Follow embedding/README.md.'}
$embeddingName='pet-hospital-local-embedding'
if($existing -contains $embeddingName){
 & $docker start $embeddingName | Out-Null
 if($LASTEXITCODE){throw 'Existing embedding container failed to start; it was not recreated.'}
}else{
 $previousToken=$env:EMBEDDING_INTERNAL_TOKEN
 try{
  $env:EMBEDDING_INTERNAL_TOKEN=$token
  & $docker run -d --name $embeddingName -p '127.0.0.1:8188:8188' --mount "type=bind,source=$models,target=/models,readonly" -e EMBEDDING_CACHE_DIR=/models -e EMBEDDING_INTERNAL_TOKEN -e HF_HUB_OFFLINE=1 pet-hospital-embedding:m1104 | Out-Null
  if($LASTEXITCODE){throw 'Real embedding service failed to start.'}
 }finally{$env:EMBEDDING_INTERNAL_TOKEN=$previousToken}
}
$ready=$false
for($attempt=0;$attempt -lt 120;$attempt++){
 try{
  $health=Invoke-RestMethod -Uri 'http://127.0.0.1:8188/internal/health' -Headers @{Authorization="Bearer $token"} -TimeoutSec 2
  if($health.status -eq 'ready' -and $health.dimension -eq 512 -and $health.maxTokens -eq 512 -and $health.revision -eq '7999e1d3359715c523056ef9478215996d62a620'){$ready=$true;break}
 }catch{Start-Sleep -Milliseconds 500}
}
if(!$ready){throw 'Embedding health is not ready; the existing container was preserved for diagnosis.'}
$summary=[ordered]@{mode='local-graduation-demo';services=@('mysql','qdrant','seaweedfs','real-bge-embedding');embeddingImage=$imageId;embeddingHealth=$true;loopbackOnly=$true}
[IO.File]::WriteAllText((Join-Path $localDir 'demo-services-status.json'),($summary | ConvertTo-Json),$utf8)
Write-Output 'Local data services and real cached embedding are ready; no credentials were printed.'
