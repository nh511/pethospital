param([Parameter(Mandatory=$true)][string]$JavaHome,[switch]$EnableExternalAi)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
$sources=@((Join-Path $projectRoot '.env'),(Join-Path $projectRoot '.local/demo-services.env'))
$profileKey=Join-Path $projectRoot '.local/profile-phone.env'
if(Test-Path -LiteralPath $profileKey){$sources=@($profileKey)+$sources}
$previousLocalEnv=@{}
try{
 foreach($source in $sources){
  if(!(Test-Path -LiteralPath $source)){throw 'Local service configuration is missing. Run start-local-services.ps1 first.'}
  foreach($line in [IO.File]::ReadAllLines($source)){
   if([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith('#')){continue}
   if($line -notmatch '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$'){throw 'Invalid local environment entry.'}
   $key=$matches[1];$value=$matches[2]
   if($key -eq 'PROFILE_PHONE_KEY_BASE64' -and [string]::IsNullOrWhiteSpace($value) -and
      ![string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($key,'Process'))){continue}
   if(!$previousLocalEnv.ContainsKey($key)){$previousLocalEnv[$key]=[Environment]::GetEnvironmentVariable($key,'Process')}
   [Environment]::SetEnvironmentVariable($key,$value,'Process')
  }
 }
 $required=@('MYSQL_PASSWORD','S3_ACCESS_KEY','S3_SECRET_KEY','QDRANT_API_KEY','EMBEDDING_INTERNAL_TOKEN')
 if($EnableExternalAi){$required+='DEEPSEEK_API_KEY'}
 foreach($key in $required){
  if([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($key,'Process'))){throw "Required local demo setting is missing: $key"}
 }
 # Explicit flags enable the existing real services for this local demo, without editing .env.
 $worker=if($EnableExternalAi){'true'}else{'false'}
 $options=@('--identity.auth.web-origin=http://127.0.0.1:5173','--storage.s3.enabled=true',
  '--rag.qdrant.enabled=true','--rag.embedding.enabled=true','--rag.index.worker-enabled=true',("--ai.consultation.worker-enabled=$worker"))
 & (Join-Path $PSScriptRoot 'run-maven.ps1') -JavaHome $JavaHome -MavenArgs @(
  '-o','spring-boot:run','-Dspring-boot.run.main-class=com.pethospital.PetHospitalApplication',
  ('-Dspring-boot.run.arguments='+($options -join ' '))
 )
}finally{foreach($entry in $previousLocalEnv.GetEnumerator()){[Environment]::SetEnvironmentVariable($entry.Key,$entry.Value,'Process')}}
