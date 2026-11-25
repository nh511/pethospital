# M12-09 DeepSeek 真实验收记录

2026-11-13 真实验收通过。

`M1209IT` 和 Maven `live` 配置已准备。测试使用虚构主人和宠物，启动隔离 MySQL、BGE 与 Qdrant，验证两轮模型回复、上一轮上下文、真实引用及急症零外呼。开跑前要求显式启用 live 并提供真实凭据。后台调度在测试中关闭，调用由测试逐轮触发。

准备好固定本地模型、Docker 和项目根目录 `.env` 中的 `DEEPSEEK_API_KEY` 后，从项目根目录执行。使用 Java 21。

```powershell
$env:RUN_DEEPSEEK_LIVE = 'true'
& .\tools\run-maven.ps1 -JavaHome $env:JAVA_HOME -LoadDotEnv -MavenArgs @('-o','-Plive','-Dit.test=M1209IT','verify')
```

首次运行时 Docker Linux 引擎未启动，测试在建立数据库前退出。正常启动 Docker Desktop 后，同一命令复跑成功。普通 Maven 58/58，真实 `M1209IT` 1/1。累计 92 份 XML 共 419 项，0 失败、0 错误、0 跳过。

MySQL 8.4.13、BGE 和 Qdrant 在隔离容器中运行。虚构猫咪的两轮问诊均生成带固定免责声明的回复，第二轮请求含前一轮用户输入与助手回复，检索引用已保存。急症用例返回规则回复，外部模型调用为 0。

| 轮次 | 模型 | 供应商回执 | 输入 Token | 输出 Token | 缓存 Token | 延迟（毫秒） |
|---|---|---|---:|---:|---:|---:|
| 1 | deepseek-flash | 已核对 | 289 | 238 | 0 | 2726 |
| 2 | deepseek-flash | 已核对 | 498 | 305 | 0 | 2497 |

两轮总用量 1,330 Token。API 响应未提供实付金额。回执与用量保存在本地 `server/target/deepseek-live/m1209.json`。对测试日志和该结果文件检查已配置的两个密钥，0 匹配。

总进度 94/136，M12 小任务 9/9，完整模块 0/16。
