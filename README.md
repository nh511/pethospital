# AI 问诊宠物医院系统

一个面向宠物主人、医生和管理员的宠物医院管理系统，支持微信小程序预约、Web 接诊与病历管理，以及带急症筛查和知识引用的 AI 问诊参考。

项目面向本机毕业设计演示。宠物主人使用微信小程序，医生和管理员使用 Web 工作台。当前 main 分支对应 2026-12-14 的本机验收版本。双端改版的实装截图与验证记录见下文。

## 功能特性

- **宠物档案** — 维护健康日志与时间线，查看正式病历、修订历史、附件和通知。
- **就诊预约** — 主人在小程序选宠物、医生和时段，确认信息后提交，可查询状态、改期或取消。
- **医生工作台** — 管理排班、确认预约和接诊，在预约详情中查阅已授权的宠物资料和关联问诊，保存并提交病历。
- **医院管理** — 管理账号、角色权限、健康指南、急症规则和知识库，查看运营报表与授权范围内的审计记录。
- **AI 问诊** — 支持多轮会话。急症规则先行筛查，问诊可结合 BGE 向量检索和 DeepSeek 生成参考回复，并保留历史引用。页面提供急症提示和联系医院入口。

系统架构、角色权限和业务状态见[系统说明](doc/system-overview.md)。

## 技术栈

| 模块 | 框架和版本 |
| --- | --- |
| 后端 | Java 21、Spring Boot 3.5.16、Spring Security 6.5.11、MyBatis-Plus 3.5.18、Flyway 11.7.2、Springdoc 2.10.0 |
| Web | Vue 3.5.22、Vite 8.0.0、TypeScript 5.9.3、Element Plus 2.11.5、ECharts 6.0.0 |
| 微信小程序 | 原生 TypeScript 5.9.3、WXML、WXSS |
| 数据与存储 | MySQL 8.4.13、Qdrant 1.20.0、SeaweedFS 4.51（S3 兼容） |
| AI 与向量化 | Python 3.11.14、FastAPI 0.162.0、`BAAI/bge-small-zh-v1.5`、DeepSeek `deepseek-flash` |

依赖版本、模型 revision 与镜像摘要见[工具链版本锁](tools/versions.lock.md)。

## 前置依赖

- 在 Windows PowerShell 中运行下方命令。准备 JDK 21、Maven 3.9.9、Node.js 24 和 pnpm 10.20.0。
- 启动 Docker Desktop 的 Linux 容器引擎，并确认 `docker compose version` 可用。MySQL、Qdrant 和 SeaweedFS 由 Compose 启动。
- 使用微信开发者工具预览小程序。运行 Web 端到端测试需要本机 Chrome。
- 体验完整 RAG 或构建隔离部署镜像时，先准备 BGE 模型缓存与锁定的 Python 依赖。新增真实 AI 回复需要本机 DeepSeek API Key。[Embedding 服务手册](embedding/README.md)

## 快速开始

### 1. 获取源码

已有项目目录的读者可直接进入配置步骤。

```powershell
git clone https://github.com/nh511/pethospital.git pet-hospital
Set-Location pet-hospital
```

### 2. 初始化配置和数据服务

从项目根目录执行。`init-env.ps1` 根据 `.env.example` 生成 `.env` 与随机的本地服务凭据。`generate-jwt-key.ps1` 为全新环境生成登录所需的持久密钥。

```powershell
if (!(Test-Path .env)) {
    .\tools\init-env.ps1
}
if (!(Test-Path .local/jwt-private.pem) -and !(Test-Path .local/jwt-public.pem)) {
    .\tools\generate-jwt-key.ps1
}
docker compose --env-file .env -f infra/compose.yaml up -d
docker compose --env-file .env -f infra/compose.yaml ps
```

在 `.env` 中填写医院公开信息。演示病历附件时设置 `S3_ENABLED=true`。下面的基础启动流程可体验登录、排班、预约和病历。完整的向量检索与真实 AI 演示通过本机演示脚本启动。[本机演示手册](doc/demo-guide.md)

### 3. 启动后端和客户端

**后端**。替换 JDK 路径，在项目根目录执行并保持终端运行。脚本将 `.env` 加载到后端进程，Flyway 随应用启动执行数据库迁移。

```powershell
$env:IDENTITY_WEB_ORIGIN = "http://127.0.0.1:5173"
.\tools\run-maven.ps1 -JavaHome "<JDK 21 安装目录>" -LoadDotEnv -MavenArgs @("spring-boot:run")
```

后端健康检查通过后，可在另一个终端初始化本机演示账号。首次引导管理员使用空账号库。账号信息保存在 `.local/demo-access.json`。

```powershell
.\tools\prepare-local-demo.ps1 -JavaHome "<JDK 21 安装目录>"
```

**Web**。在另一个终端执行以下命令。

```powershell
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev --port 5173 --strictPort
```

**小程序**。执行 `pnpm --dir miniapp install --frozen-lockfile` 后，用微信开发者工具导入 `miniapp/` 并点击「编译」。仓库使用游客 AppID 占位。需要使用真实微信登录时，在开发者工具中配置自己的 AppID，AppSecret 填写在本机后端环境中。本机 API 地址是 `http://127.0.0.1:8080/api/v1`。本地 HTTP 请求设置见[小程序演示步骤](doc/demo-guide.md#小程序)。

### 4. 容器部署

隔离部署构建 Web、后端和 Embedding 镜像，并使用独立的数据卷。构建脚本使用本机 Maven 缓存和已安装的 Web 依赖。先完成上面的依赖准备，再按手册准备 BGE 模型缓存和 Python 依赖。[本机隔离部署手册](doc/local-deployment.md)

```powershell
.\tools\build-local-delivery.ps1 -JavaHome "<JDK 21 目录>" -NodePath "<node.exe 路径>" -PnpmPath "<pnpm.cjs 路径>" -DockerPath "<docker.exe 路径>"
.\tools\start-local-delivery.ps1 -DockerPath "<docker.exe 路径>"
```

### 5. 访问地址

| 入口 | 地址 |
| --- | --- |
| Web 医院首页 | [5173 首页](http://127.0.0.1:5173/) |
| Web 医生与管理员登录 | [5173 登录页](http://127.0.0.1:5173/login) |
| 后端健康检查 | [8080 健康端点](http://127.0.0.1:8080/actuator/health) |
| 微信小程序 | 微信开发者工具模拟器 |
| 容器部署统一入口 | [18080 首页](http://127.0.0.1:18080/) |

## 项目结构

```text
server/                                    Spring Boot 后端与测试
  src/main/java/com/pethospital/           身份、排班、预约、病历、问诊等业务模块
  src/main/resources/db/migration/         Flyway 数据库迁移
web/                                       医院首页、医生与管理员工作台、浏览器测试
miniapp/                                   微信小程序页面、组件、请求层与测试
embedding/                                 BGE 向量化服务与 Python 依赖锁
infra/                                     Compose、Dockerfile 和 Nginx 配置
tools/                                     启动、演示账号、校验、备份与恢复脚本
doc/                                       OpenAPI 契约、演示手册与验收证据
docs/                                      功能规格、数据库设计与接口设计
```

## 接口文档与使用说明

- 冻结契约包含 158 个接口操作，Web 和小程序的 TypeScript 接口类型由此生成。[OpenAPI 契约](doc/openapi.yaml) · [接口覆盖登记](doc/api-coverage.md) · [数据库字典](doc/database-dictionary.md)
- 后端启动后可读取 Springdoc 生成的 API JSON。需要图形界面时，在后端环境设置 `SWAGGER_ENABLED=true` 并重启。[API JSON](http://127.0.0.1:8080/v3/api-docs) · [Swagger UI](http://127.0.0.1:8080/swagger-ui/index.html)

### 典型操作流程

1. 医生在 Web 工作台设置可预约时段。
2. 主人从小程序首页「登录 / 个人中心」登录并建立宠物档案。从首页「就诊预约」选择宠物、医生与时段，填写主诉并提交。
3. 医生进入「预约工作台」确认预约并接诊，完成后提交正式病历。主人可在小程序查看病历、历史版本与附件。
4. 主人确认 AI 服务告知后，可从首页「AI 问诊」进入会话列表。演示已有结果时直接打开历史会话。[本机演示手册](doc/demo-guide.md)

### 常用配置

| 配置项 | 用途 |
| --- | --- |
| `MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD`、`DB_URL` | 数据库名、账号和 JDBC 地址。Compose 将 MySQL 映射到 `127.0.0.1:13306`。使用其他库名时同步更新 `DB_URL` |
| `IDENTITY_WEB_ORIGIN` | Web 登录来源，本机默认按 `http://127.0.0.1:5173` 配置 |
| `JWT_PRIVATE_KEY_LOCATION`、`JWT_PUBLIC_KEY_LOCATION` | JWT 持久密钥路径，默认使用 `.local/` 中生成的密钥 |
| `PROFILE_PHONE_KEY_BASE64` | 手机号加密密钥，更新手机号资料时使用 |
| `HOSPITAL_NAME`、`HOSPITAL_ADDRESS`、`HOSPITAL_PHONE`、`HOSPITAL_BUSINESS_HOURS` | 两端展示的医院公开资料。使用微信地图时，成对设置 GCJ-02 经纬度 `HOSPITAL_LATITUDE` 和 `HOSPITAL_LONGITUDE` |
| `S3_ENABLED`、`S3_ENDPOINT`、`S3_PUBLIC_ENDPOINT` | 附件存储开关、内部连接地址与客户端签名下载地址 |
| `QDRANT_ENABLED`、`EMBEDDING_ENABLED`、`DEEPSEEK_API_KEY` | 向量检索、Embedding 和模型服务配置。开启外部问诊 worker 的方式见演示手册 |
| `WECHAT_MODE`、`WECHAT_APP_ID`、`WECHAT_APP_SECRET` | 微信身份换码配置。本机账号密码登录可使用 `WECHAT_MODE=disabled` |

凭据和私钥保存在本机环境或密钥文件中。环境变量与后端默认值见[配置模板](.env.example)和[后端配置](server/src/main/resources/application.yml)。

## 常见问题

- **端口冲突或前端请求失败**。Web 使用 5173，后端使用 8080，MySQL、Qdrant 和 SeaweedFS 分别使用 13306、6333 和 8333。修改 Web 端口时同步更新 `IDENTITY_WEB_ORIGIN`。修改后端端口时更新 `web/vite.config.ts` 中的代理和 `miniapp/app.ts` 中的 API 地址。
- **MySQL 连接失败或 Flyway 校验报错**。先通过 `docker compose --env-file .env -f infra/compose.yaml ps` 检查容器，再核对账号密码和 `DB_URL`。已有数据库的结构调整应追加新的迁移脚本。[数据库迁移说明](server/src/main/resources/db/migration/README.md) · [备份恢复手册](doc/backup-recovery.md)
- **依赖安装或前端构建失败**。核对 `node --version`、`pnpm --version` 和 `mvn --version`，然后分别在 Web 和小程序按各自锁文件执行 `install --frozen-lockfile`。
- **小程序连不上本机服务**。先确认健康检查与医院资料接口可访问，再检查微信开发者工具的本地 HTTP 请求设置。[健康检查](http://127.0.0.1:8080/actuator/health) · [医院资料接口](http://127.0.0.1:8080/api/v1/hospital) · [本机演示手册](doc/demo-guide.md)

## 贡献指南

提交问题时附上环境版本、账号角色、复现步骤与实际结果，分享前移除密码、令牌和签名链接。提交改动时可使用独立分支，沿用现有模块组织和代码风格，并在合并请求中附上验证结果。变更 API 时同步更新设计与 OpenAPI 契约，再运行 `node tools/openapi-contract.mjs generate` 更新双端类型。

常用回归命令如下。Playwright 使用 Web 构建产物，并在本机 4173 端口启动预览服务。

```powershell
mvn -f server/pom.xml test
pnpm --dir web build
pnpm --dir web test
pnpm --dir web exec playwright test --workers=2
pnpm --dir miniapp typecheck
pnpm --dir miniapp test
node tools/openapi-contract.mjs check
```

## 版本记录

- **双端界面改版（本机实现）**。更新 Web 首页、登录页和导航，预约列表与详情可并排查看。小程序调整首页、三步预约和问诊页急症提示。Web 构建、48 项单元测试与 20 项浏览器端到端测试通过。小程序 151 项自动化测试和原生模板、样式编译通过，模拟器交互待复验。
- **2026-12-14 毕业设计本机交付**。136 项任务、16 个模块通过原始验收，范围包含 Web、微信小程序和真实后端依赖。[最终验收](doc/evidence/M16-08.md) · [技术基线和进度](doc/tasks/progress.md)

## 界面截图

下图展示本机改版后的 Web 应用，使用示例医院和预约数据。

![Web 医院首页](doc/screenshots/web-home.png)

![医生预约工作台](doc/screenshots/web-appointments.png)

## 许可证

项目许可证待维护者确认。
