# M15-12 本机微信开发者工具联调记录

状态：2026-12-14已验收，见[M15-12正式记录](M15-12.md)。范围按用户确认改为本电脑毕设展示，不要求公网域名、公网HTTPS或手机真机。

## 已核验

- 本机真实MySQL8.4.13、Qdrant1.20.0、SeaweedFS4.51均使用既有容器和数据卷。真实缓存BGE模型以独立本机容器运行；鉴权健康返回ready、512维、512 token及固定revision `7999e1d3359715c523056ef9478215996d62a620`。没有随机向量或模型替身。
- 后端`http://127.0.0.1:8080`健康UP；Web `http://127.0.0.1:5173/`可访问。`run-local-backend.ps1`显式配置正确Web来源并启用本机附件/RAG，外部AI后台默认关闭。
- `prepare-local-demo.ps1`两次实际执行后仍为3账号、1医生资料、0负ID账号；仅空账号库允许首次管理员引导，随后通过真实API准备医生/主人，不重建或覆盖已有演示行。随机密码在忽略的`.local/demo-access.json`。
- `tools/local-web-smoke.mjs`用真实Chrome、真实后端验证管理员和医生登录200、刷新200、工作区、医生选择及退出；校验Secure/HttpOnly Cookie，localStorage无Token。报告`server/target/local-demo/web-smoke.json`，截图`web-admin.png`、`web-doctor.png`、`web-doctors.png`。
- 现有小程序代码此前通过17页wcc/wcsc，本次类型和150项Vitest再次通过。编译/替身测试与后续原生页面人工操作结果分别留证。
- 用户已确认开发者工具可正常看到首页按钮，并使用`grad_demo_owner`在实际小程序登录成功。此人工反馈仅证明首页和主人登录，不代表预约、病历、附件等后续闭环已通过。
- 用户随后通过实际小程序提交虚构猫预约并提供回执截图：`APT2125454720682196993`，2026-11-25北京时间13:25—13:55，回执状态“待医生确认”。真实MySQL同号记录为`PENDING`、version=0，起止时间与截图一致。截图保存在忽略的`server/target/local-demo/wechat-booking-receipt.png`。
- `tools/local-demo-clinic.mjs`在真实Chrome用对应医生确认200，并等到北京时间13:10的真实提前15分钟接诊窗口。草稿保存后重载核对、提交正式病历、带原因修订均成功；同一主人真实接口读取两版，按第1版`MEDICAL_VERSION`上下文取票，从实际SeaweedFS下载PDF，字节与上传原文一致。SHA256为`b6fb0307f49ff4f1959f7eaa0fe95d6e71f6d842ff8510fe1b5e3fa9cdd57b32`。MySQL同号预约`COMPLETED`、version=3、原时段占用1/2，正式版本两条；未改Clock、未伪造状态。报告`clinic-smoke.json`及`web-demo-draft.png`、`web-demo-medical-history.png`。实际小程序病历、版本和PDF界面反馈尚待用户完成。

## 2026-12-14补齐实际页面结果

用户按手册的真实按钮路径验证后明确反馈：两个病历版本及第1版PDF正常打开；已有AI回复和免责声明正常显示。当前MySQL交叉核对同一预约COMPLETED、正式版本数2、附件READY及原哈希一致，AI历史仍仅1次真实生成。由此补齐此前待答复的页面证据，M15-12完成。此前段落中的“尚待用户完成”描述属于历史状态，以本段及正式验收记录为准。

## 工具连接限制与真实AI证据

- 已安装微信开发者工具Stable v2.01.2510260。用户确认开启服务端口后，官方CLI加`--trust-project`成功启用auto。
- 官方`miniprogram-automator@0.13.0`安装在忽略的`.local/wechat-automation`，未修改业务依赖。默认9420连接被拒；核对IDE端口后的SDK握手也超时。连续两次失败已暂停该SDK路径，保留IDE项目状态，不重置或重装工具。
- Win32 PrintWindow和窗口区域采集均为空白，不作为有效界面截图。此次以用户真实页面操作结果、实际预约回执及同号MySQL/文件/模型调用证据验收，不据CLI退出0宣布通过。
- 外部AI真实调用的具体虚构资料与问题见[M15-12-ai-preview.md](M15-12-ai-preview.md)。自动审批此前拒绝默认启用真实AI，已改为独立开关；用户明确授权后实际轮次完成，来源MODEL、固定免责声明精确匹配。`ai_call_log`只读核验恰好1次GENERATION/COMPLETED，provider=DEEPSEEK、model=deepseek-flash，输入244、输出254、缓存0 Token，latency_ms=2389。报告`ai-smoke.json`、`ai-usage.json`，原始回复只保留本地`.local/ai-demo-response.txt`。
- 首次校验脚本误用了LLM标签和近义免责声明，已按真实契约修正；后续仅读取同一已完成messageId。持久化attempt及已通过报告守卫均有效，复跑未产生第二次外呼。以上是后端真实AI证据，仍不替代尚未完成的小程序界面验证。

## 继续方式

按[本机演示手册](../demo-guide.md)复用现有服务、账号和页面。后续进入M16集成验收；需要人工验证时继续提供具体入口、逐步操作、预期结果和失败反馈方式。
