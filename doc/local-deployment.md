# 本机隔离部署

交付范围为本电脑，不需要域名或公网HTTPS。现有8080/5173开发演示继续保留；本部署是独立的`pet-hospital-delivery`项目，只提供`http://127.0.0.1:18080`统一入口，使用独立的MySQL/Qdrant/SeaweedFS命名卷。

## 构建与启动

需要已锁定的Java21、Node24、pnpm10.20.0、Docker Desktop Linux Engine，以及`.local/embedding/site`依赖和`.local/embedding/models/7999e1d3359715c523056ef9478215996d62a620`真实模型缓存。原环境准备见[版本锁](../tools/versions.lock.md)和[Embedding手册](../embedding/README.md)。缺模型时明确停止，不能以随机向量或空服务替代。

在项目根目录PowerShell中执行，参数替换为本机实际安装位置：

```powershell
& .\tools\build-local-delivery.ps1 -JavaHome '<Java21目录>' -NodePath '<node.exe路径>' -PnpmPath '<pnpm.cjs路径>' -DockerPath '<docker.exe路径>'
& .\tools\start-local-delivery.ps1 -DockerPath '<docker.exe路径>'
& '<node.exe路径>' .\tools\check-local-delivery.mjs --verify-restart
```

构建默认实际运行Maven普通测试及Web `vue-tsc`/Vite，之后只把JAR、健康探针class和Web静态产物拷入专用构建上下文。`-UsePreparedArtifacts`仅供已经实际构建和测试过、且不旧于生产源码的JAR使用，不代表跳过任务验收。真实BGE镜像从固定Python基镜像和本机哈希锁依赖重建。

首次准备只生成`.local/delivery.env`和`.local/delivery/`中的随机凭据及持久JWT密钥；已有文件保持原样。`.local/delivery-images.env`记录本次三个本地构建镜像的不可变ID，Compose `pull_policy: never`按ID启动。依赖镜像与Dockerfile基镜像固定registry digest。不要打印`docker compose config`的展开值、`docker inspect`中的Env、JWT私钥或下载票据。

本部署为隔离验收环境，不自动复制原演示账号或病历。验证脚本经真实注册创建自己的虚构主人，密码仅保存在`.local/delivery/check-state.json`；不输出、不提交。它验证登录、数字/ID契约、真实附件上传、签名下载、数据库hash和未签名访问403，保留原8080演示资料。

## 服务与入口

- Nginx稳定分支提供SPA页面深链接、`/api/`及`/pet-private/`。只有Nginx发布`127.0.0.1:18080`；MySQL、Qdrant、BGE、S3和后端均无宿主端口。
- 数据网络为Compose内部网络；后端及Nginx另有入口网络。MySQL真实健康探针、Qdrant readyz、BGE鉴权ready、S3 TCP、后端actuator及Web探针逐项检查；最终附件实际读取补足S3业务检查。
- Java与Nginx以非root运行、根文件系统只读，临时文件写入tmpfs。私钥和模型只读挂载，MySQL/向量/对象数据独立持久卷。
- S3内部地址`http://storage:8333`；公开签名地址必须保持`http://127.0.0.1:18080`。Nginx保留原Host、路径和查询，不能修改已签名URL的host或添加代理前缀。私有桶固定`pet-private`，未签名访问应403。
- Nginx访问日志只记录方法、无查询参数的URI与状态；不能记录`$request`、`$args`或Authorization。日志与截图不能包含签名URL。
- 隔离部署默认禁用微信换码与AI问诊外呼worker，不复制真实Secret/Key。真实微信/AI链路已经在原演示环境验收；本部署健康通过不冒充再次真实外呼。

## 查看、保留与诊断

浏览器打开统一入口后应看到真实登录页；API通过同源访问。原演示账号仍用于[5173演示手册](demo-guide.md)，不会自动在空的隔离数据库出现。

`start-local-delivery.ps1`可重复启动，已应用迁移只校验不重跑；`check-local-delivery.mjs --verify-restart`实际重启**隔离后端**并比较迁移版本、校验和及应用时间指纹。不要对原演示组执行停止、删除或`down -v`。健康失败时保留本部署容器，先按容器名读取State.Health和必要错误，修复后再运行启动脚本。

本次实测版本依据：[Nginx稳定发布](https://nginx.org/en/download.html)、[Temurin官方镜像](https://hub.docker.com/_/eclipse-temurin)。精确拉取digest和本地构建ID由验收证据记录，不以可变tag代替最终锁。
