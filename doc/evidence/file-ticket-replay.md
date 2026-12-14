# 下载票据重试修复

2026-12-14恢复演练发现：相同主人用同一Idempotency-Key再次请求同一附件票据，旧FileService重复插入带唯一operation_key的审计，返回500。只更换验证键会掩盖客户端重试问题，因此修复生产行为。

- `FileService.downloadTicket`每次先验证文件状态、精确业务绑定与当前账号范围，再重新生成短期签名；只对不含URL的审计回执使用现有IdempotencyService。
- 同键同请求单条审计、新签名；同键异路径/参数409。签名和Authorization不写入审计。绑定撤销后，即使键已成功使用也拒绝重放。
- 增加资源回执重载入口，仍先执行原action/resource/requestHash重放校验，兼容旧审计只有expiresAt、没有replay字段的历史行；不修改旧审计，不重放旧签名。
- 公开响应仍只有url/expiresAt。M0206同时核验冻结schema和真实Springdoc导出，不对外暴露内部DownloadAuditReceipt。158操作/349 schema不变，说明更新后source为f45a5d631fab，双端类型已重新生成。

真实MySQL8.4.13和SeaweedFS的M0405IT由5项增至8项：续签实际时间前进、真实对象读取、单审计/无URL落库、异请求409、双线程同时起跑、关系撤销，以及旧格式审计不变均有有效断言。MockMvc失败响应关闭打印，防止签名URL进入报告。

四类联合`M0401IT,M0405IT,M0803IT,M1602IT`为16/16，普通Maven package 89/89；Web生产类型/构建、小程序tsc及Vitest150/150通过。构建脚本临时固定Node24供pnpm子进程使用，解决本机全局Node20造成的ESM启动错误，不修改全局环境或依赖。

新镜像已用于18080和18081实际复验。恢复脚本原来失败的同键取票无需删除历史审计即可返回200并真实读取原PDF。最新部署镜像及恢复验收见[M16-06](M16-06.md)。原M04-05证据中的5/5为历史结果，保留原记录，不冒充新增8项已经在当时执行。
