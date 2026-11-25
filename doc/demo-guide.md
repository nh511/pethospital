# 本机毕业设计演示

交付范围已按用户确认调整为本电脑上的Web、微信开发者工具和真实后端，无需购买域名或手机真机。

## 启动

在项目根目录打开PowerShell，依次执行。现有数据容器、卷和`.env`均保留；脚本不会运行旧的固定数据重建导入器。

```powershell
$javaHome=$env:JAVA_HOME
$dockerPath=(Get-Command docker).Source
& .\tools\start-local-services.ps1 -DockerPath $dockerPath
& .\tools\run-local-backend.ps1 -JavaHome $javaHome
```

后端终端保持运行。另开终端启动Web：

```powershell
# 请先在当前终端配置Node24与pnpm10.20.0。
pnpm --dir web dev --port 5173 --strictPort
```

访问`http://127.0.0.1:5173/`；后端健康探针为`http://127.0.0.1:8080/actuator/health`。

首次准备演示账号：

```powershell
& .\tools\prepare-local-demo.ps1 -JavaHome $javaHome -DockerPath $dockerPath
```

账号文件位于项目内部的`.local`子文件夹，完整路径是：

```text
<项目目录>\.local\demo-access.json
```

可在PowerShell执行 `notepad "<项目目录>\.local\demo-access.json"` 直接查看。

管理员`grad_demo_admin`、医生`grad_demo_doctor`、主人`grad_demo_owner`。随机密码只在这个被忽略的本地文件中，不要提交或粘贴到聊天。脚本只在空账号库引导首个管理员，其余账号和医生资料通过正常接口创建；重复执行复用账号，不重置密码。已有非演示账号时拒绝初始引导，不覆盖数据。

## 小程序

微信开发者工具导入`miniapp`文件夹。公开副本使用游客AppID占位，本地演示请在`miniapp/project.config.json`填写自己的AppID；AppSecret仅在后端`.env`。本机地址为`http://127.0.0.1:8080/api/v1`；在工具的本地设置中允许本机HTTP请求。这个设置仅用于已约定的开发者工具演示，证据应标明运行环境。

在“设置→安全设置”开启服务端口后，可使用本机自动化入口。当前工具的自动化SDK握手仍在排查；CLI显示成功和空白截图均不计页面验收。

## 推荐操作顺序

1. 管理员查看医生资料；医生设置今天的可预约时段。
2. 主人在小程序账号中心登录，添加虚构宠物并记录健康日志。
3. 主人选医生和时段预约，医生确认；按页面规则协商改期、开始诊疗、提交病历和修订。
4. 主人在健康档案查看正式病历、历史版本、附件、时间线及通知。
5. 使用AI前阅读AI告知并明确授权；真实外部调用启用规则见下一段。

## 真实AI调用

默认本机启动关闭外部AI后台处理，避免启动即发送排队内容。`-EnableExternalAi`是单独的显式开关；启用后使用`.env`中的真实DeepSeek Key，问诊输入及必要宠物上下文会发送到配置的模型服务，并产生实际API用量。当前已核对目标为HTTPS `api.deepseek.com`。只用虚构演示资料，不输入个人隐私或真实病例。

本机BGE向量化仍完全使用缓存模型和回环端口；内部随机凭据只保存在`.local/demo-services.env`。

用户现已允许使用预览中的虚构资料进行真实AI联调；本轮后端已完成一次真实调用。如果重启后要继续这项已授权的演示，在后端启动命令末尾加`-EnableExternalAi`；每次实际调用均计费，仍只使用虚构资料。

## 当前实际证据

- 三个演示账号、一个医生资料已准备；脚本重复运行后数量不变。
- 本机Chrome已验证管理员/医生登录、刷新、工作区和退出；报告及截图在`server/target/local-demo`。
- 小程序17页的本地编译及150项替身测试此前已通过，不能代替尚未完成的开发者工具页面闭环。

停止前后端时在各自终端按Ctrl+C。数据服务不自动停止；再次运行启动脚本会复用已有容器。不要使用`docker compose down -v`、删除卷或重建演示数据来清理环境。
