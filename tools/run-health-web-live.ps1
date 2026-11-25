param(
    [Parameter(Mandatory = $true)][string]$JavaHome,
    [string]$NodePath = 'node',
    [string]$DockerPath = 'docker',
    [ValidateSet('Guides', 'Standards', 'Triage', 'Knowledge', 'Index', 'Personal', 'Logs', 'Reports', 'Schedule', 'Clinic')][string]$Scenario = 'Guides'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$target = Join-Path $projectRoot 'server/target'
if (!(Test-Path -LiteralPath (Join-Path $target 'pet-hospital-0.1.0-SNAPSHOT.jar'))) {
    throw 'Build the Spring Boot JAR first.'
}
$java = Join-Path $JavaHome 'bin/java.exe'
$node = (Get-Command $NodePath -ErrorAction Stop).Source
$docker = (Get-Command $DockerPath -ErrorAction Stop).Source
$crypto = Get-ChildItem (Join-Path $projectRoot '.tools/m2/org/springframework/security/spring-security-crypto') -Recurse -Filter 'spring-security-crypto-*.jar' | Select-Object -First 1
if (!$crypto) { throw 'Spring Security BCrypt dependency was not found in the project Maven cache.' }

function Wait-LocalHttp($process, [string]$url, [hashtable]$headers = @{}) {
    for ($attempt = 0; $attempt -lt 60 -and ($null -eq $process -or !$process.HasExited); $attempt++) {
        try {
            if ((Invoke-WebRequest -UseBasicParsing -Uri $url -Headers $headers -TimeoutSec 2).StatusCode -eq 200) { return }
        } catch {
            Start-Sleep -Seconds 1
        }
    }
    throw "Process $($process.Id) did not serve $url. Check server/target/health-web-*.out and .err."
}

$ports = @(8080, 4173, 23306)
if ($Scenario -in @('Guides', 'Knowledge', 'Personal', 'Schedule', 'Clinic')) { $ports += 28333 }
if ($Scenario -eq 'Index') { $ports += 26333, 28188 }
foreach ($port in $ports) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $port)
    try { $listener.Start() } catch { throw "Local port $port is in use." } finally { $listener.Stop() }
}

$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$db = 'pet-health-web-mysql-' + $suffix
$storage = 'pet-health-web-storage-' + $suffix
$qdrant = 'pet-health-web-qdrant-' + $suffix
$embedding = 'pet-health-web-embedding-' + $suffix
$s3Access = [guid]::NewGuid().ToString('N')
$s3Secret = [guid]::NewGuid().ToString('N')
$phoneKeyBytes = New-Object byte[] 32
$phoneKeyGenerator = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $phoneKeyGenerator.GetBytes($phoneKeyBytes) } finally { $phoneKeyGenerator.Dispose() }
$settings = @{
    MYSQL_ROOT_PASSWORD = [guid]::NewGuid().ToString('N')
    MYSQL_PASSWORD = [guid]::NewGuid().ToString('N')
    MYSQL_USER = 'health_web_app'
    MYSQL_DATABASE = 'health_web'
    DB_URL = 'jdbc:mysql://127.0.0.1:23306/health_web?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8'
    SERVER_PORT = '8080'
    SERVER_ADDRESS = '127.0.0.1'
    JWT_ALLOW_EPHEMERAL = 'true'
    IDENTITY_WEB_ORIGIN = 'http://127.0.0.1:4173'
    S3_ENABLED = ($Scenario -in @('Guides', 'Knowledge', 'Personal', 'Schedule', 'Clinic')).ToString()
    S3_ENDPOINT = 'http://127.0.0.1:28333'
    S3_PUBLIC_ENDPOINT = 'http://127.0.0.1:28333'
    S3_BUCKET = 'health-web-private'
    S3_ACCESS_KEY = $s3Access
    S3_SECRET_KEY = $s3Secret
    AWS_ACCESS_KEY_ID = $s3Access
    AWS_SECRET_ACCESS_KEY = $s3Secret
    PET_HEALTH_WEB_FIXTURE_PASSWORD = 'Fixture-' + [guid]::NewGuid().ToString('N')
    PROFILE_PHONE_KEY_BASE64 = [Convert]::ToBase64String($phoneKeyBytes)
    QDRANT_ENABLED = ($Scenario -eq 'Index').ToString()
    QDRANT_ENDPOINT = 'http://127.0.0.1:26333'
    QDRANT_API_KEY = [guid]::NewGuid().ToString('N')
    QDRANT_COLLECTION = 'health_web_fixture'
    EMBEDDING_ENABLED = ($Scenario -eq 'Index').ToString()
    EMBEDDING_ENDPOINT = 'http://127.0.0.1:28188'
    EMBEDDING_INTERNAL_TOKEN = [guid]::NewGuid().ToString('N')
    KNOWLEDGE_INDEX_WORKER_ENABLED = ($Scenario -eq 'Index').ToString()
}
$settings['QDRANT__SERVICE__API_KEY'] = $settings.QDRANT_API_KEY
$previous = @{}
$dbStarted = $false
$storageStarted = $false
$qdrantStarted = $false
$embeddingStarted = $false
$server = $null
$preview = $null
$originalEncoding = $OutputEncoding
Push-Location $projectRoot
try {
    foreach ($entry in $settings.GetEnumerator()) {
        $previous[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
        [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
    }
    & $docker run --rm -d --name $db -p '127.0.0.1:23306:3306' --env MYSQL_ROOT_PASSWORD --env MYSQL_PASSWORD --env MYSQL_USER --env MYSQL_DATABASE mysql:8.4.13 | Out-Null
    if ($LASTEXITCODE) { throw 'MySQL container failed to start.' }
    $dbStarted = $true
    if ($Scenario -in @('Guides', 'Knowledge', 'Personal', 'Schedule', 'Clinic')) {
        & $docker run --rm -d --name $storage -p '127.0.0.1:28333:8333' --env AWS_ACCESS_KEY_ID --env AWS_SECRET_ACCESS_KEY --env S3_BUCKET chrislusf/seaweedfs:4.51 mini -dir=/data | Out-Null
        if ($LASTEXITCODE) { throw 'SeaweedFS container failed to start.' }
        $storageStarted = $true
    }

    if ($Scenario -eq 'Index') {
        $modelRoot = Join-Path $projectRoot '.local/embedding/models'
        if (!(Test-Path -LiteralPath $modelRoot -PathType Container)) { throw 'Fixed embedding model cache is required.' }
        & $docker run --rm -d --name $qdrant -p '127.0.0.1:26333:6333' --env QDRANT__SERVICE__API_KEY 'qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2' | Out-Null
        if ($LASTEXITCODE) { throw 'Qdrant container failed to start.' }
        $qdrantStarted = $true
        & $docker run --rm -d --name $embedding -p '127.0.0.1:28188:8188' --mount "type=bind,source=$modelRoot,target=/models,readonly" --env EMBEDDING_INTERNAL_TOKEN --env 'EMBEDDING_CACHE_DIR=/models' --env 'HF_HUB_OFFLINE=1' --env 'OMP_NUM_THREADS=2' 'pet-hospital-embedding:m1104' | Out-Null
        if ($LASTEXITCODE) { throw 'Embedding container failed to start.' }
        $embeddingStarted = $true
        Wait-LocalHttp $null 'http://127.0.0.1:26333/collections' @{ 'api-key' = $settings.QDRANT_API_KEY }
        $collection = @{ vectors = @{ size = 512; distance = 'Cosine' } } | ConvertTo-Json -Depth 3 -Compress
        Invoke-RestMethod -Method Put -Uri ('http://127.0.0.1:26333/collections/' + $settings.QDRANT_COLLECTION) -Headers @{ 'api-key' = $settings.QDRANT_API_KEY } -ContentType 'application/json' -Body $collection | Out-Null
        Wait-LocalHttp $null 'http://127.0.0.1:28188/internal/health' @{ Authorization = 'Bearer ' + $settings.EMBEDDING_INTERNAL_TOKEN }
    }

    # These identifiers and passwords are task-local alphanumeric fixture values.
    $mysql = 'MYSQL_PWD=$MYSQL_PASSWORD mysql --default-character-set=utf8mb4 -h 127.0.0.1 -u $MYSQL_USER $MYSQL_DATABASE'
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $probe = 'SELECT 1;' | & $docker exec -i $db sh -c ($mysql + ' -N 2>/dev/null')
        if ($LASTEXITCODE -eq 0 -and $probe -eq '1') { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (!$ready) { throw 'MySQL did not become ready.' }

    $server = Start-Process -FilePath $java -ArgumentList @('-jar', 'server/target/pet-hospital-0.1.0-SNAPSHOT.jar') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $target 'health-web-server.out') -RedirectStandardError (Join-Path $target 'health-web-server.err')
    Wait-LocalHttp $server 'http://127.0.0.1:8080/api/v1/hospital'

    $hashSource = Join-Path $target 'HealthWebFixturePassword.java'
    [IO.File]::WriteAllText($hashSource, @'
import org.springframework.security.crypto.bcrypt.BCrypt;
class HealthWebFixturePassword {
    public static void main(String[] args) {
        System.out.print(BCrypt.hashpw(System.getenv("PET_HEALTH_WEB_FIXTURE_PASSWORD"), BCrypt.gensalt(12)));
    }
}
'@)
    $hash = & $java -cp $crypto.FullName $hashSource
    if ($LASTEXITCODE -or $hash -notmatch '^\$2[aby]\$12\$[./A-Za-z0-9]{53}$') { throw 'Fixture BCrypt generation failed.' }
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    @"
INSERT INTO sys_user (id,username,password_hash,display_name) VALUES
    (141201,'health_fixture_admin','$hash','Fixture administrator'),
    (141202,'health_fixture_doctor','$hash','Fixture doctor'),
    (141203,'health_fixture_owner','$hash','Fixture owner');
INSERT INTO sys_user_role (id,user_id,role_id) VALUES
    (141204,141201,-1103),(141205,141202,-1102),(141206,141203,-1101);
INSERT INTO doctor_profile (id,user_id,doctor_name,status,version)
VALUES (141207,141202,'Fixture doctor','ACTIVE',0);
"@ | & $docker exec -i $db sh -c $mysql
    if ($LASTEXITCODE) { throw 'Health fixtures could not be inserted.' }

    if ($Scenario -eq 'Schedule') {
        @'
INSERT INTO pet (id,owner_user_id,name,species_code) VALUES (141236,141203,'Schedule fixture one','CAT'),(141237,141203,'Schedule fixture two','CAT');
INSERT INTO doctor_slot (id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
VALUES (141235,141207,'2035-01-01','2035-01-01 01:00:00','2035-01-01 01:30:00',2,2,'OPEN');
INSERT INTO appointment (id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,scheduled_end_at,initial_start_at,status,chief_complaint,confirm_deadline_at,idempotency_key,request_hash)
VALUES (141238,'WEB-SCHEDULE-ONE',141203,141236,141207,141235,'2035-01-01 01:00:00','2035-01-01 01:30:00','2035-01-01 01:00:00','PENDING','Synthetic slot fixture','2035-01-01 00:00:00','web-schedule-one-fixture',REPEAT('a',64)),
       (141239,'WEB-SCHEDULE-TWO',141203,141237,141207,141235,'2035-01-01 01:00:00','2035-01-01 01:30:00','2035-01-01 01:00:00','PENDING','Synthetic slot fixture','2035-01-01 00:00:00','web-schedule-two-fixture',REPEAT('b',64));
'@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Doctor schedule fixture insertion failed.' }
    }

    if ($Scenario -in @('Logs', 'Reports', 'Clinic')) {
        @"
INSERT INTO sys_user (id,username,password_hash,display_name) VALUES (141217,'health_fixture_ops','$hash','Fixture operations reader');
INSERT INTO sys_role (id,code,name,status,version) VALUES (141216,'HEALTH_WEB_LOG_READER','Fixture log permissions','ACTIVE',0);
INSERT INTO sys_user_role (id,user_id,role_id) VALUES (141218,141217,-1103),(141219,141217,141216);
INSERT INTO sys_menu (id,name,kind,permission_code,sort_no,status,version)
VALUES (141220,'Fixture audit permission','BUTTON','audit:read',0,'ACTIVE',0),(141221,'Fixture call permission','BUTTON','ai:call-logs:read',0,'ACTIVE',0);
INSERT INTO sys_role_menu (id,role_id,menu_id) VALUES (141222,141216,141220),(141223,141216,141221);
INSERT INTO audit_log (id,actor_user_id,actor_type,action,resource_type,resource_id,before_json,after_json,trace_id,operation_key,result,ip_masked,created_at)
VALUES (141224,141201,'ADMIN','FIXTURE_LOG_ACTION','FIXTURE_RESOURCE',141225,JSON_OBJECT('private','context-marker'),JSON_OBJECT('url','https://example.org/?X-Amz-Signature=fixture-only'),'fixture-log-trace','fixture-secret-operation','SUCCESS','192.0.2.*',DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 HOUR));
INSERT INTO ai_call_log (id,call_kind,business_ref,provider,model,provider_request_id,status,input_snapshot_json,prompt_tokens,completion_tokens,cached_tokens,latency_ms,created_at)
VALUES (141226,'EMBEDDING','knowledge-index:141211','LOCAL_BGE','fixture-bge','hidden-provider-marker','COMPLETED',JSON_OBJECT('private','context-marker','url','https://example.org/?X-Amz-Signature=fixture-only'),0,NULL,0,0,DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 HOUR));
"@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Operations log fixture insertion failed.' }
    }

    if ($Scenario -eq 'Clinic') {
        @"
INSERT INTO sys_user (id,username,password_hash,display_name) VALUES (141227,'health_fixture_other_doctor','$hash','Other fixture doctor');
INSERT INTO sys_user_role (id,user_id,role_id) VALUES (141234,141227,-1102);
INSERT INTO doctor_profile (id,user_id,doctor_name,status,version) VALUES (141228,141227,'Other fixture doctor','ACTIVE',0);
INSERT INTO sys_menu (id,name,kind,permission_code,sort_no,status,version) VALUES (141246,'Fixture AI audit','BUTTON','ai-consult:audit',0,'ACTIVE',0);
INSERT INTO sys_role_menu (id,role_id,menu_id) VALUES (141247,141216,141246);
INSERT INTO sys_menu (id,name,kind,route_path,permission_code,sort_no,status,version)
SELECT 141249,'本人预约联调','MENU','/doctor/appointments','profile:view',0,'ACTIVE',0
WHERE NOT EXISTS (SELECT 1 FROM sys_menu WHERE permission_code='profile:view');
UPDATE sys_menu SET kind='MENU',name='本人预约联调',route_path='/doctor/appointments' WHERE permission_code='profile:view';
UPDATE sys_menu SET kind='MENU',name='联合验收预约',route_path='/admin/appointments' WHERE permission_code='admin:users:view';
INSERT INTO sys_role_menu (id,role_id,menu_id)
SELECT 141251,-1102,m.id FROM sys_menu m WHERE m.permission_code='profile:view'
AND NOT EXISTS (SELECT 1 FROM sys_role_menu r WHERE r.role_id=-1102 AND r.menu_id=m.id);
INSERT INTO pet (id,owner_user_id,name,species_code) VALUES (141240,141203,'Clinic fixture one','CAT'),(141241,141203,'Clinic fixture two','CAT');
SET @clinic_start = DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE);
SET @clinic_end = DATE_ADD(@clinic_start,INTERVAL 30 MINUTE);
INSERT INTO doctor_slot (id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
VALUES (141242,141207,DATE(DATE_ADD(@clinic_start,INTERVAL 8 HOUR)),@clinic_start,@clinic_end,1,1,'OPEN'),
       (141243,141228,DATE(DATE_ADD(@clinic_start,INTERVAL 8 HOUR)),@clinic_start,@clinic_end,1,1,'OPEN');
INSERT INTO doctor_slot (id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
VALUES (141248,141228,DATE(DATE_ADD(@clinic_start,INTERVAL 8 HOUR)),DATE_ADD(@clinic_start,INTERVAL 10 MINUTE),DATE_ADD(@clinic_end,INTERVAL 10 MINUTE),1,0,'OPEN');
INSERT INTO appointment (id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,scheduled_end_at,initial_start_at,status,chief_complaint,confirm_deadline_at,idempotency_key,request_hash)
VALUES (141244,'WEB-CLINIC-ONE',141203,141240,141207,141242,@clinic_start,@clinic_end,@clinic_start,'PENDING','Synthetic clinic one',@clinic_start,'web-clinic-one-fixture',REPEAT('a',64)),
       (141245,'WEB-CLINIC-TWO',141203,141241,141228,141243,@clinic_start,@clinic_end,@clinic_start,'PENDING','Synthetic clinic two',@clinic_start,'web-clinic-two-fixture',REPEAT('b',64));
"@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Clinical role fixture insertion failed.' }
    }

    if ($Scenario -eq 'Reports') {
        @"
INSERT INTO sys_user (id,username,password_hash,display_name) VALUES (141227,'health_fixture_other_doctor','$hash','Other fixture doctor');
INSERT INTO sys_user_role (id,user_id,role_id) VALUES (141234,141227,-1102);
INSERT INTO doctor_profile (id,user_id,doctor_name,status,version) VALUES (141228,141227,'Other fixture doctor','ACTIVE',0);
INSERT INTO pet (id,owner_user_id,name,species_code) VALUES (141229,141203,'Report fixture pet','CAT');
SET @report_start = DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 DAY);
SET @report_end = DATE_ADD(@report_start,INTERVAL 30 MINUTE);
SET @report_created = DATE_SUB(@report_start,INTERVAL 1 DAY);
INSERT INTO doctor_slot (id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
VALUES (141230,141207,DATE(DATE_ADD(@report_start,INTERVAL 8 HOUR)),@report_start,@report_end,1,1,'OPEN'),
       (141231,141228,DATE(DATE_ADD(@report_start,INTERVAL 8 HOUR)),@report_start,@report_end,1,1,'OPEN');
INSERT INTO appointment (id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,scheduled_end_at,initial_start_at,status,chief_complaint,confirm_deadline_at,confirmed_at,completed_at,idempotency_key,request_hash,created_at)
VALUES (141232,'WEB-REPORT-ONE',141203,141229,141207,141230,@report_start,@report_end,@report_start,'COMPLETED','Synthetic reporting fixture',@report_start,DATE_ADD(@report_created,INTERVAL 5 MINUTE),@report_end,'web-report-one-fixture',REPEAT('a',64),@report_created),
       (141233,'WEB-REPORT-TWO',141203,141229,141228,141231,@report_start,@report_end,@report_start,'COMPLETED','Synthetic reporting fixture',@report_start,DATE_ADD(@report_created,INTERVAL 5 MINUTE),@report_end,'web-report-two-fixture',REPEAT('b',64),@report_created);
UPDATE ai_call_log SET finished_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 HOUR) WHERE id=141226;
"@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Reporting fixture insertion failed.' }
    }

    if ($Scenario -eq 'Personal') {
        @'
INSERT INTO user_notice (id,recipient_user_id,event_key,notice_type,title,body,resource_type,resource_id)
VALUES (141212,141201,'personal-admin-fixture','APPOINTMENT_CREATED','Admin fixture notice','Synthetic administrator notification','APPOINTMENT',141215),
       (141213,141202,'personal-doctor-fixture','APPOINTMENT_CREATED','Doctor fixture notice','Synthetic doctor notification','APPOINTMENT',141215),
       (141214,141203,'personal-owner-fixture','APPOINTMENT_CREATED','Owner fixture notice','Synthetic owner notification','APPOINTMENT',141215);
'@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Personal notice fixture insertion failed.' }
    }

    if ($Scenario -eq 'Index') {
        @'
INSERT INTO knowledge_document (id,title,species_code,category_code,creator_user_id)
VALUES (141210,'Index fixture','CAT','CARE',141201);
INSERT INTO knowledge_version (id,document_id,version_no,content,source_title,source_url,content_hash,review_status,reviewer_user_id,reviewed_at)
VALUES (141211,141210,1,'猫的饮水护理：准备多个干净水碗，每天换水，可以尝试宠物饮水机或增加湿粮比例来补充水分。','Fixture source','https://example.org/fixture',SHA2('猫的饮水护理：准备多个干净水碗，每天换水，可以尝试宠物饮水机或增加湿粮比例来补充水分。',256),'APPROVED',141202,UTC_TIMESTAMP(3));
'@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Approved knowledge index fixture insertion failed.' }
    }

    if ($Scenario -eq 'Knowledge') {
        @'
INSERT INTO knowledge_document (id,title,species_code,category_code,tags_json,creator_user_id)
VALUES (141208,'Published fixture','CAT','CARE',JSON_ARRAY('locked'),141201);
INSERT INTO knowledge_version (id,document_id,version_no,content,source_title,source_url,content_hash,review_status,reviewer_user_id,reviewed_at,published_at)
VALUES (141209,141208,1,'Published fixture content','Fixture source','https://example.org/fixture',SHA2('Published fixture content',256),'APPROVED',141202,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3));
UPDATE knowledge_document SET status='PUBLISHED',active_version_id=141209 WHERE id=141208;
'@ | & $docker exec -i $db sh -c $mysql
        if ($LASTEXITCODE) { throw 'Published knowledge fixture insertion failed.' }
    }

    $preview = Start-Process -FilePath $node -ArgumentList @('node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4173','--strictPort') -WorkingDirectory (Join-Path $projectRoot 'web') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $target 'health-web-preview.out') -RedirectStandardError (Join-Path $target 'health-web-preview.err')
    Wait-LocalHttp $preview 'http://127.0.0.1:4173'
    & $node web/e2e/health-content-live.mjs $Scenario
    if ($LASTEXITCODE) { throw 'Health Web browser verification failed.' }
    if ($Scenario -eq 'Index') {
        $query = "SELECT CONCAT(j.expected_chunks,'|',j.indexed_chunks,'|',(SELECT COUNT(*) FROM knowledge_chunk WHERE knowledge_version_id=141211)) FROM knowledge_index_job j WHERE j.knowledge_version_id=141211 AND j.status='READY'"
        $counts = ($query + ';') | & $docker exec -i $db sh -c ($mysql + ' -N')
        if ($LASTEXITCODE -or $counts -notmatch '^(\d+)\|\1\|\1$' -or [int]$Matches[1] -le 0) { throw 'Stored READY job and actual chunk counts differ.' }
        $storedChunks = [int]$Matches[1]
        $vectorCount = Invoke-RestMethod -Method Post -Uri ('http://127.0.0.1:26333/collections/' + $settings.QDRANT_COLLECTION + '/points/count') -Headers @{ 'api-key' = $settings.QDRANT_API_KEY } -ContentType 'application/json' -Body '{"exact":true}'
        if ($vectorCount.result.count -ne $storedChunks) { throw 'Actual Qdrant point count differs from stored chunks.' }
        Write-Host "M1416 database and Qdrant: $storedChunks complete chunks and exact matching points"
    }
    if ($Scenario -eq 'Triage') {
        $query = 'SELECT (SELECT COUNT(*) FROM triage_event) + (SELECT COUNT(*) FROM ai_session) + (SELECT COUNT(*) FROM ai_message)'
        $count = ($query + ';') | & $docker exec -i $db sh -c ($mysql + ' -N')
        if ($LASTEXITCODE -or $count -ne '0') { throw 'Dry previews must not create consultation data.' }
        Write-Host 'M1414 database: no actual triage event, consultation session or message created'
    }
} finally {
    if ($preview -and !$preview.HasExited) { Stop-Process -Id $preview.Id }
    if ($server -and !$server.HasExited) { Stop-Process -Id $server.Id }
    if ($dbStarted) { & $docker stop $db | Out-Null }
    if ($storageStarted) { & $docker stop $storage | Out-Null }
    if ($qdrantStarted) { & $docker stop $qdrant | Out-Null }
    if ($embeddingStarted) { & $docker stop $embedding | Out-Null }
    foreach ($entry in $previous.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
    }
    $OutputEncoding = $originalEncoding
    Pop-Location
}
