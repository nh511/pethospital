param(
 [Parameter(Mandatory=$true)][string]$JavaHome,
 [string]$DockerPath='docker',
 [string]$ApiBase='http://127.0.0.1:8080/api/v1'
)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
$endpoint=[uri]$ApiBase
if($endpoint.Host -notin @('127.0.0.1','localhost','::1') -or $endpoint.Scheme -notin @('http','https')){throw 'Demo setup only accepts a loopback API.'}
$java=Join-Path $JavaHome 'bin/java.exe'
if(!(Test-Path -LiteralPath $java)){throw 'Java runtime not found.'}
$docker=(Get-Command $DockerPath -ErrorAction Stop).Source
$localDir=Join-Path $projectRoot '.local'
New-Item -ItemType Directory -Path $localDir -Force | Out-Null
$accessPath=Join-Path $localDir 'demo-access.json'
$utf8=[Text.UTF8Encoding]::new($false)
if(!(Test-Path -LiteralPath $accessPath)){
 $bytes=New-Object byte[] 20
 $generator=[Security.Cryptography.RandomNumberGenerator]::Create()
 try{$generator.GetBytes($bytes)}finally{$generator.Dispose()}
 $access=[ordered]@{admin='grad_demo_admin';doctor='grad_demo_doctor';owner='grad_demo_owner';password=('Grad_'+[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant())}
 $stream=[IO.File]::Open($accessPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
 try{$payload=$utf8.GetBytes(($access | ConvertTo-Json));$stream.Write($payload,0,$payload.Length)}finally{$stream.Dispose()}
}
$access=Get-Content -LiteralPath $accessPath -Raw | ConvertFrom-Json
if($access.admin -ne 'grad_demo_admin' -or $access.doctor -ne 'grad_demo_doctor' -or $access.owner -ne 'grad_demo_owner' -or $access.password -notmatch '^Grad_[0-9a-f]{40}$'){
 throw 'Existing demo credential file does not match this setup; it was preserved.'
}
# The container supplies its own DB credentials. Neither values nor SQL hashes are printed.
$mysql='MYSQL_PWD=$MYSQL_PASSWORD mysql --default-character-set=utf8mb4 -h 127.0.0.1 -u $MYSQL_USER $MYSQL_DATABASE -N'
function Read-LocalSql([string]$sql){
 $previousSqlEncoding=$OutputEncoding
 try{$OutputEncoding=$utf8;$result=$sql | & $docker exec -i pet-hospital-mysql-1 sh -c $mysql}finally{$OutputEncoding=$previousSqlEncoding}
 if($LASTEXITCODE){throw 'Local demo database operation failed.'}
 return $result
}
$existingAdmin=Read-LocalSql "SELECT COUNT(*) FROM sys_user WHERE username='grad_demo_admin';"
$crypto=Get-ChildItem -LiteralPath (Join-Path $projectRoot '.tools/m2/org/springframework/security/spring-security-crypto') -Recurse -Filter 'spring-security-crypto-*.jar' | Select-Object -First 1
if(!$crypto){throw 'Project BCrypt library was not found.'}
$target=Join-Path $projectRoot 'server/target'
New-Item -ItemType Directory -Path $target -Force | Out-Null
$hashSource=Join-Path $target 'LocalDemoPassword.java'
[IO.File]::WriteAllText($hashSource,@'
import org.springframework.security.crypto.bcrypt.BCrypt;
class LocalDemoPassword {
 public static void main(String[] args) {
  String password=System.getenv("LOCAL_DEMO_PASSWORD");
  String oldHash=System.getenv("LOCAL_DEMO_HASH");
  if(oldHash!=null) System.out.print(BCrypt.checkpw(password,oldHash));
  else System.out.print(BCrypt.hashpw(password,BCrypt.gensalt(12)));
 }
}
'@,$utf8)
$previousPassword=$env:LOCAL_DEMO_PASSWORD
$previousHash=$env:LOCAL_DEMO_HASH
try{
 $env:LOCAL_DEMO_PASSWORD=$access.password
 if([int]$existingAdmin -eq 0){
  $accountCount=Read-LocalSql 'SELECT COUNT(*) FROM sys_user;'
  if([int]$accountCount -ne 0){throw 'Existing accounts detected. Initial administrator bootstrap refused; no accounts were overwritten.'}
  $roleId=(Read-LocalSql "SELECT id FROM sys_role WHERE code='ADMIN' AND status='ACTIVE';").Trim()
  if($roleId -notmatch '^\-?[0-9]+$'){throw 'Active built-in administrator role was not found.'}
  $env:LOCAL_DEMO_HASH=$null
  $hash=& $java -cp $crypto.FullName $hashSource
  if($LASTEXITCODE -or $hash -notmatch '^\$2[aby]\$12\$[./A-Za-z0-9]{53}$'){throw 'Local BCrypt generation failed.'}
  $adminId=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()*1000
  $bindingId=$adminId+1
  $sql="START TRANSACTION; INSERT INTO sys_user(id,username,password_hash,display_name) VALUES ($adminId,'grad_demo_admin','$hash','毕设演示管理员'); INSERT INTO sys_user_role(id,user_id,role_id) VALUES ($bindingId,$adminId,$roleId); COMMIT;"
  $null=Read-LocalSql $sql
 }else{
  $env:LOCAL_DEMO_HASH=(Read-LocalSql "SELECT password_hash FROM sys_user WHERE username='grad_demo_admin';").Trim()
  $passwordMatches=& $java -cp $crypto.FullName $hashSource
  if($LASTEXITCODE -or $passwordMatches -ne 'true'){throw 'Existing demo account has another password; it was not reset.'}
 }
}finally{$env:LOCAL_DEMO_PASSWORD=$previousPassword;$env:LOCAL_DEMO_HASH=$previousHash}

function Invoke-DemoApi([string]$method,[string]$path,$body=$null,[string]$token=''){
 $headers=@{}
 if($token){$headers.Authorization='Bearer '+$token}
 if($method -ne 'GET'){$headers['Idempotency-Key']=[guid]::NewGuid().ToString('N')}
 $request=@{Method=$method;Uri=($ApiBase.TrimEnd('/')+$path);Headers=$headers;ContentType='application/json';TimeoutSec=30;ErrorAction='Stop'}
 if($null -ne $body){$request.Body=$utf8.GetBytes(($body | ConvertTo-Json -Depth 15 -Compress))}
 try{$result=Invoke-RestMethod @request}catch{throw "Local demo API failed: $method $path. Credentials and response body are withheld."}
 if($result.code -ne 'OK'){throw "Local demo API rejected: $method $path"}
 return $result.data
}
$admin=Invoke-DemoApi 'POST' '/auth/web/login' @{username=$access.admin;password=$access.password}
$token=$admin.accessToken
function Find-DemoUser([string]$username){
 $page=1
 do{
  $result=Invoke-DemoApi 'GET' "/admin/users?page=$page&pageSize=100" $null $token
  $found=@($result.items | Where-Object {$_.username -eq $username})
  if($found.Count){return $found[0]}
  $page++
 }while(($page-1)*100 -lt [long]$result.total)
 return $null
}
$doctor=Find-DemoUser $access.doctor
if(!$doctor){$doctor=Invoke-DemoApi 'POST' '/admin/users' @{username=$access.doctor;initialPassword=$access.password;displayName='毕设演示医生';roleCode='DOCTOR'} $token}
$null=Invoke-DemoApi 'POST' '/auth/web/login' @{username=$access.doctor;password=$access.password}
$owner=Find-DemoUser $access.owner
if(!$owner){
 $policies=Invoke-DemoApi 'GET' '/policies/current'
 $privacy=$policies.items | Where-Object {$_.purpose -eq 'PRIVACY'} | Select-Object -First 1
 if(!$privacy){throw 'Privacy notice was not found.'}
 $null=Invoke-DemoApi 'POST' '/auth/user/register' @{username=$access.owner;password=$access.password;displayName='毕设演示主人';privacyPolicyVersion=$privacy.policyVersion}
}
$null=Invoke-DemoApi 'POST' '/auth/user/login' @{username=$access.owner;password=$access.password}
$profiles=Invoke-DemoApi 'GET' '/admin/doctors?page=1&pageSize=100' $null $token
if(!@($profiles.items | Where-Object {$_.userId -eq $doctor.id}).Count){
 $null=Invoke-DemoApi 'POST' '/admin/doctors' @{userId=[string]$doctor.id;doctorName='演示医生';title='演示用医生资料';specialties='宠物健康咨询';introduction='仅用于毕业设计流程展示的虚构人物。'} $token
}
$summary=[ordered]@{apiBase=$ApiBase;web='http://127.0.0.1:5173/';admin=$access.admin;doctor=$access.doctor;owner=$access.owner;credentialsFile='.local/demo-access.json';mode='本机毕设演示；账号和人物为虚构';prepared=$true}
[IO.File]::WriteAllText((Join-Path $localDir 'demo-summary.json'),($summary | ConvertTo-Json),$utf8)
Write-Output 'Local demonstration accounts are ready. Credentials are in .local/demo-access.json; no password was printed.'
