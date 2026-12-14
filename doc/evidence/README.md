# 验收证据索引

由`node tools/evidence-index.mjs`从现有任务页的实际证据链接生成，不猜同名文件。当前勾选136/136项；模块状态以[总体进度](../tasks/progress.md)及最终验收为准。历史证据中的计数/版本保留当时事实，最新运行态与修复另列，不把历史报告冒充本次重跑。

最新集成证据：

- [接口/表/功能追溯](M16-01.md)
- [完整临床闭环](M16-02.md)
- [真实RAG/模型与医生协同](M16-03.md)
- [权限并发矩阵](M16-04.md)
- [本机隔离部署](M16-05.md)
- [加密备份与重启恢复](M16-06.md)
- [下载票据重放修复](file-ticket-replay.md)

## M01（7/7）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M01-01 固定运行时与依赖清单](../tasks/foundation.md#m01-01) | 已验收 | [M01-01](M01-01.md) |
| [M01-02 建立 Spring Boot 单体骨架](../tasks/foundation.md#m01-02) | 已验收 | [M01-02](M01-02.md) |
| [M01-03 启动三个有状态依赖](../tasks/foundation.md#m01-03) | 已验收 | [M01-03](M01-03.md) |
| [M01-04 建立 Web 骨架](../tasks/foundation.md#m01-04) | 已验收 | [M01-04](M01-04.md) |
| [M01-05 建立微信小程序骨架](../tasks/foundation.md#m01-05) | 已验收 | [M01-05 验收记录](M01-05.md) |
| [M01-06 统一后端基础契约](../tasks/foundation.md#m01-06) | 已验收 | [M01-06](M01-06.md) |
| [M01-07 建立持久任务和事务测试工具](../tasks/foundation.md#m01-07) | 已验收 | [M01-07](M01-07.md) |

## M02（7/7）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M02-01 建立 Flyway 迁移入口](../tasks/database-contract.md#m02-01) | 已验收 | [M02-01](M02-01.md) |
| [M02-02 落地账号与共享表](../tasks/database-contract.md#m02-02) | 已验收 | [M02-02](M02-02.md) |
| [M02-03 落地宠物、排班和临床表](../tasks/database-contract.md#m02-03) | 已验收 | [M02-03](M02-03.md) |
| [M02-04 落地 AI、RAG和内容表](../tasks/database-contract.md#m02-04) | 已验收 | [M02-04](M02-04.md) |
| [M02-05 建立 Mapper 和固定演示夹具](../tasks/database-contract.md#m02-05) | 已验收 | [M02-05实际记录](M02-05.md) |
| [M02-06 冻结 OpenAPI 与类型导出](../tasks/database-contract.md#m02-06) | 已验收 | [M02-06验收记录](M02-06.md) |
| [M02-07 核对数据库约束与跨表归属](../tasks/database-contract.md#m02-07) | 已验收 | [M02-07验收记录](M02-07.md) |

## M03（10/10）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M03-01 实现用户注册和密码登录](../tasks/identity-access.md#m03-01) | 已验收 | [M03-01验收记录](M03-01.md) |
| [M03-02 实现微信 code 换身份](../tasks/identity-access.md#m03-02) | 已验收 | [M03-02 验收记录](M03-02.md) |
| [M03-03 实现 JWT 与会话撤销](../tasks/identity-access.md#m03-03) | 已验收 | [M03-03验收记录](M03-03.md) |
| [M03-04 实现刷新、退出和密码变更](../tasks/identity-access.md#m03-04) | 已验收 | [M03-04 验收记录](M03-04.md) |
| [M03-05 实现本人资料与权限菜单](../tasks/identity-access.md#m03-05) | 已验收 | [M03-05验收记录](M03-05.md) |
| [M03-06 实现管理员账号开通与资料](../tasks/identity-access.md#m03-06) | 已验收 | [M03-06验收记录](M03-06.md) |
| [M03-07 实现角色、菜单与关联管理](../tasks/identity-access.md#m03-07) | 已验收 | [M03-07验收记录](M03-07.md) |
| [M03-08 实现账号启停与密码重置](../tasks/identity-access.md#m03-08) | 已验收 | [M03-08验收记录](M03-08.md) |
| [M03-09 实现授权告知事件](../tasks/identity-access.md#m03-09) | 已验收 | [M03-09验收记录](M03-09.md) |
| [M03-10 实现统一对象授权策略](../tasks/identity-access.md#m03-10) | 已验收 | [M03-10验收记录](M03-10.md) |

## M04（7/7）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M04-01 实现审计及全局写幂等](../tasks/shared-services.md#m04-01) | 已验收 | [M04-01](M04-01.md) |
| [M04-02 实现 S3 私有存储适配器](../tasks/shared-services.md#m04-02) | 已验收 | [M04-02](M04-02.md) |
| [M04-03 实现安全上传与元数据](../tasks/shared-services.md#m04-03) | 已验收 | [M04-03](M04-03.md) |
| [M04-04 实现业务附件绑定策略](../tasks/shared-services.md#m04-04) | 已验收 | [M04-04](M04-04.md) |
| [M04-05 实现下载票据与未绑定清理](../tasks/shared-services.md#m04-05) | 已验收 | [M04-05](M04-05.md) |
| [M04-06 实现同事务站内消息](../tasks/shared-services.md#m04-06) | 已验收 | [M04-06](M04-06.md) |
| [M04-07 实现审计和模型运维查询](../tasks/shared-services.md#m04-07) | 已验收 | [M04-07](M04-07.md) |

## M05（7/7）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M05-01 实现宠物创建及列表](../tasks/pet-health.md#m05-01) | 已验收 | [M05-01验收记录](M05-01.md) |
| [M05-02 实现宠物详情与版本编辑](../tasks/pet-health.md#m05-02) | 已验收 | [M05-02验收记录](M05-02.md) |
| [M05-03 实现宠物归档](../tasks/pet-health.md#m05-03) | 已验收 | [M05-03验收记录](M05-03.md) |
| [M05-04 实现健康日志新增与查询](../tasks/pet-health.md#m05-04) | 已验收 | [M05-04验收记录](M05-04.md) |
| [M05-05 实现健康日志修订](../tasks/pet-health.md#m05-05) | 已验收 | [M05-05验收记录](M05-05.md) |
| [M05-06 实现管理员基础纠错和日志查询](../tasks/pet-health.md#m05-06) | 已验收 | [M05-06验收记录](M05-06.md) |
| [M05-07 实现健康时间线聚合](../tasks/pet-health.md#m05-07) | 已验收 | [M05-07验收记录](M05-07.md) |

## M06（7/7）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M06-01 实现医生资料管理](../tasks/doctors-scheduling.md#m06-01) | 已验收 | [M06-01验收记录](M06-01.md) |
| [M06-02 实现公开医生列表详情](../tasks/doctors-scheduling.md#m06-02) | 已验收 | [M06-02验收记录](M06-02.md) |
| [M06-03 实现排班创建与查询](../tasks/doctors-scheduling.md#m06-03) | 已验收 | [M06-03验收记录](M06-03.md) |
| [M06-04 实现容量调整和开关时段](../tasks/doctors-scheduling.md#m06-04) | 已验收 | [M06-04验收记录](M06-04.md) |
| [M06-05 实现用户可预约时段查询](../tasks/doctors-scheduling.md#m06-05) | 已验收 | [M06-05验收记录](M06-05.md) |
| [M06-06 实现医生启停与前置检查](../tasks/doctors-scheduling.md#m06-06) | 已验收 | [M06-06验收记录](M06-06.md) |
| [M06-07 实现医生工作台与宠物查询](../tasks/doctors-scheduling.md#m06-07) | 已验收 | [M06-07验收记录](M06-07.md) |

## M07（10/10）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M07-01 实现七状态领域规则](../tasks/appointments.md#m07-01) | 已验收 | [M07-01](M07-01.md) |
| [M07-02 实现创建占位事务](../tasks/appointments.md#m07-02) | 已验收 | [M07-02验收记录](M07-02.md) |
| [M07-03 实现两端预约查询与轨迹](../tasks/appointments.md#m07-03) | 已验收 | [M07-03验收记录](M07-03.md) |
| [M07-04 实现医生确认和拒绝](../tasks/appointments.md#m07-04) | 已验收 | [M07-04验收记录](M07-04.md) |
| [M07-05 实现双方取消和待确认超时](../tasks/appointments.md#m07-05) | 已验收 | [M07-05验收记录](M07-05.md) |
| [M07-06 实现开始诊疗和爽约](../tasks/appointments.md#m07-06) | 已验收 | [M07-06验收记录](M07-06.md) |
| [M07-07 实现改期申请与历史](../tasks/appointments.md#m07-07) | 已验收 | [M07-07验收记录](M07-07.md) |
| [M07-08 实现改期接受的原子迁移](../tasks/appointments.md#m07-08) | 已验收 | [M07-08验收记录](M07-08.md) |
| [M07-09 实现改期拒绝、撤回和过期](../tasks/appointments.md#m07-09) | 已验收 | [M07-09验收记录](M07-09.md) |
| [M07-10 完成预约并发与故障专项验收](../tasks/appointments.md#m07-10) | 已验收 | [M07-10验收记录](M07-10.md) |

## M08（5/5）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M08-01 实现病历草稿读取与保存](../tasks/clinical-records.md#m08-01) | 已验收 | [M08-01验收记录](M08-01.md) |
| [M08-02 实现提交病历并完成预约](../tasks/clinical-records.md#m08-02) | 已验收 | [M08-02验收记录](M08-02.md) |
| [M08-03 实现病历修订](../tasks/clinical-records.md#m08-03) | 已验收 | [M08-03验收记录](M08-03.md) |
| [M08-04 实现用户及医生病历查询](../tasks/clinical-records.md#m08-04) | 已验收 | [M08-04验收记录](M08-04.md) |
| [M08-05 验证病历历史、附件与授权一致](../tasks/clinical-records.md#m08-05) | 已验收 | [M08-05验收记录](M08-05.md) |

## M09（6/6）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M09-01 实现健康指南后台录入与编辑](../tasks/health-content.md#m09-01) | 已验收 | [M09-01验收记录](M09-01.md) |
| [M09-02 实现指南发布与下架](../tasks/health-content.md#m09-02) | 已验收 | [M09-02验收记录](M09-02.md) |
| [M09-03 实现用户指南浏览和去重统计](../tasks/health-content.md#m09-03) | 已验收 | [M09-03 验收记录](M09-03.md) |
| [M09-04 实现健康标准医生录入与维护](../tasks/health-content.md#m09-04) | 已验收 | [M09-04验收记录](M09-04.md) |
| [M09-05 实现标准发布与用户查询](../tasks/health-content.md#m09-05) | 已验收 | [M09-05验收记录](M09-05.md) |
| [M09-06 完成健康内容端点契约验收](../tasks/health-content.md#m09-06) | 已验收 | [M09-06 验收记录](M09-06.md) |

## M10（6/6）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M10-01 定义可配置规则Schema与纯规则评估器](../tasks/emergency-triage.md#m10-01) | 已验收 | [M10-01验收记录](M10-01.md) |
| [M10-02 实现规则草稿与新修订](../tasks/emergency-triage.md#m10-02) | 已验收 | [M10-02验收记录](M10-02.md) |
| [M10-03 实现提交审核与医生审核](../tasks/emergency-triage.md#m10-03) | 已验收 | [M10-03验收记录](M10-03.md) |
| [M10-04 实现启用、停用与规则预览](../tasks/emergency-triage.md#m10-04) | 已验收 | [M10-04验收记录](M10-04.md) |
| [M10-05 提供问诊前置分诊服务](../tasks/emergency-triage.md#m10-05) | 已验收 | [M10-05验收记录](M10-05.md) |
| [M10-06 建立分诊回归样例集](../tasks/emergency-triage.md#m10-06) | 已验收 | [M10-06验收记录](M10-06.md) |

## M11（10/10）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M11-01 实现知识文档及版本CRUD](../tasks/knowledge-rag.md#m11-01) | 已验收 | [M11-01验收记录](M11-01.md) |
| [M11-02 实现医生审核流程](../tasks/knowledge-rag.md#m11-02) | 已验收 | [M11-02验收记录](M11-02.md) |
| [M11-03 建立本地 Embedding 服务](../tasks/knowledge-rag.md#m11-03) | 已验收 | [M11-03验收记录](M11-03.md) |
| [M11-04 实现按token分块与profile指纹](../tasks/knowledge-rag.md#m11-04) | 已验收 | [M11-04验收记录](M11-04.md) |
| [M11-05 实现Qdrant集合和适配器](../tasks/knowledge-rag.md#m11-05) | 已验收 | [M11-05验收记录](M11-05.md) |
| [M11-06 实现持久索引任务](../tasks/knowledge-rag.md#m11-06) | 已验收 | [M11-06验收记录](M11-06.md) |
| [M11-07 实现知识发布及下架](../tasks/knowledge-rag.md#m11-07) | 已验收 | [M11-07 验收记录](M11-07.md) |
| [M11-08 实现检索预览与生成检索器](../tasks/knowledge-rag.md#m11-08) | 已验收 | [M11-08 验收记录](M11-08.md) |
| [M11-09 建立RAG离线效果评估集](../tasks/knowledge-rag.md#m11-09) | 已验收 | [RAG 离线评估](rag-evaluation.md) |
| [M11-10 验证真实向量链路与恢复](../tasks/knowledge-rag.md#m11-10) | 已验收 | [M11-10 验收记录](M11-10.md) |

## M12（9/9）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M12-01 实现会话生命周期与列表](../tasks/ai-consultation.md#m12-01) | 已验收 | [M12-01 验收记录](M12-01.md) |
| [M12-02 实现消息持久化和轮询接口](../tasks/ai-consultation.md#m12-02) | 已验收 | [M12-02 验收记录](M12-02.md) |
| [M12-03 实现DeepSeek HTTP适配器](../tasks/ai-consultation.md#m12-03) | 已验收 | [M12-03](M12-03.md) |
| [M12-04 实现上下文与滚动摘要](../tasks/ai-consultation.md#m12-04) | 已验收 | [M12-04 验收记录](M12-04.md) |
| [M12-05 接入规则优先问诊worker](../tasks/ai-consultation.md#m12-05) | 已验收 | [M12-05 验收记录](M12-05.md) |
| [M12-06 实现输出校验、引用快照与最终落库](../tasks/ai-consultation.md#m12-06) | 已验收 | [M12-06 验收记录](M12-06.md) |
| [M12-07 实现失败恢复和显式重试](../tasks/ai-consultation.md#m12-07) | 已验收 | [M12-07 验收记录](M12-07.md) |
| [M12-08 实现医生协同和后台审计读取](../tasks/ai-consultation.md#m12-08) | 已验收 | [M12-08 验收记录](M12-08.md) |
| [M12-09 完成真实DeepSeek问诊验收](../tasks/ai-consultation.md#m12-09) | 已验收 | [真实验收记录](deepseek-live.md) |

## M13（5/5）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M13-01 实现统一报表时间口径](../tasks/reporting.md#m13-01) | 已验收 | [M13-01](M13-01.md) |
| [M13-02 实现概览、预约与医生统计](../tasks/reporting.md#m13-02) | 已验收 | [M13-02 验收记录](M13-02.md) |
| [M13-03 实现AI使用、转化与模型用量](../tasks/reporting.md#m13-03) | 已验收 | [M13-03 验收记录](M13-03.md) |
| [M13-04 实现宠物和健康内容分布](../tasks/reporting.md#m13-04) | 已验收 | [M13-04 验收记录](M13-04.md) |
| [M13-05 完成报表契约与数据隔离验收](../tasks/reporting.md#m13-05) | 已验收 | [M13-05 验收记录](M13-05.md) |

## M14（20/20）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M14-01 建立Web API客户端](../tasks/web-console.md#m14-01) | 已验收 | [M14-01 验收记录](M14-01.md) |
| [M14-02 实现后台登录和动态菜单框架](../tasks/web-console.md#m14-02) | 已验收 | [M14-02 验收记录](M14-02.md) |
| [M14-03 实现账号管理页面](../tasks/web-console.md#m14-03) | 已验收 | [M14-03 验收记录](M14-03.md) |
| [M14-04 实现角色和菜单配置页面](../tasks/web-console.md#m14-04) | 已验收 | [M14-04 验收记录](M14-04.md) |
| [M14-05 实现医生资料与排班页面](../tasks/web-console.md#m14-05) | 已验收 | [M14-05 恢复验收记录](M14-05.md) |
| [M14-06 实现预约列表与基础动作](../tasks/web-console.md#m14-06) | 已验收 | [M14-06 验收记录](M14-06.md) |
| [M14-07 实现预约改期协商页面](../tasks/web-console.md#m14-07) | 已验收 | [M14-07 验收记录](M14-07.md) |
| [M14-08 实现病历草稿与完成接诊页面](../tasks/web-console.md#m14-08) | 已验收 | [M14-08 验收记录](M14-08.md) |
| [M14-09 实现历史病历与修订页面](../tasks/web-console.md#m14-09) | 已验收 | [M14-09 验收记录](M14-09.md) |
| [M14-10 实现医生宠物档案工作区](../tasks/web-console.md#m14-10) | 已验收 | [M14-10 验收记录](M14-10.md) |
| [M14-11 实现关联AI记录与审计页面](../tasks/web-console.md#m14-11) | 已验收 | [M14-11 验收记录](M14-11.md) |
| [M14-12 实现健康指南编辑和发布页面](../tasks/web-console.md#m14-12) | 已验收 | [M14-12 验收记录](M14-12.md) |
| [M14-13 实现健康标准专业维护页面](../tasks/web-console.md#m14-13) | 已验收 | [M14-13 验收记录](M14-13.md) |
| [M14-14 实现急症规则编辑与审核页面](../tasks/web-console.md#m14-14) | 已验收 | [M14-14 验收记录](M14-14.md) |
| [M14-15 实现知识文档与版本审核页面](../tasks/web-console.md#m14-15) | 已验收 | [M14-15 验收记录](M14-15.md) |
| [M14-16 实现索引任务与检索预览页面](../tasks/web-console.md#m14-16) | 已验收 | [M14-16 验收记录](M14-16.md) |
| [M14-17 实现通知、个人资料和公共附件交互](../tasks/web-console.md#m14-17) | 已验收 | [M14-17 验收记录](M14-17.md) |
| [M14-18 实现审计与调用元数据页面](../tasks/web-console.md#m14-18) | 已验收 | [M14-18 验收记录](M14-18.md) |
| [M14-19 实现医院报表与医生工作量页面](../tasks/web-console.md#m14-19) | 已验收 | [M14-19 验收记录](M14-19.md) |
| [M14-20 完成Web真实后端角色流程验收](../tasks/web-console.md#m14-20) | 已验收 | [M14-20 验收记录](M14-20.md) |

## M15（12/12）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M15-01 实现小程序请求封装](../tasks/wechat-miniapp.md#m15-01) | 已验收 | [M15-01 验收记录](M15-01.md) |
| [M15-02 实现注册登录与授权告知](../tasks/wechat-miniapp.md#m15-02) | 已验收 | [M15-02 验收记录](M15-02.md) |
| [M15-03 实现宠物列表与基础资料编辑](../tasks/wechat-miniapp.md#m15-03) | 已验收 | [M15-03 验收记录](M15-03.md) |
| [M15-04 实现日常健康日志页面](../tasks/wechat-miniapp.md#m15-04) | 已验收 | [M15-04 验收记录](M15-04.md) |
| [M15-05 实现AI会话列表和消息恢复](../tasks/wechat-miniapp.md#m15-05) | 已验收 | [M15-05 验收记录](M15-05.md) |
| [M15-06 实现风险提示、引用与预约入口](../tasks/wechat-miniapp.md#m15-06) | 已验收 | [M15-06 验收记录](M15-06.md) |
| [M15-07 实现医生选择和可预约时段页面](../tasks/wechat-miniapp.md#m15-07) | 已验收 | [M15-07](M15-07.md) |
| [M15-08 实现预约列表详情与取消](../tasks/wechat-miniapp.md#m15-08) | 已验收 | [M15-08](M15-08.md) |
| [M15-09 实现双向改期协商页面](../tasks/wechat-miniapp.md#m15-09) | 已验收 | [M15-09](M15-09.md) |
| [M15-10 实现正式病历与健康时间线](../tasks/wechat-miniapp.md#m15-10) | 已验收 | [M15-10](M15-10.md) |
| [M15-11 实现健康科普与通知页面](../tasks/wechat-miniapp.md#m15-11) | 已验收 | [M15-11](M15-11.md) |
| [M15-12 完成本机微信开发者工具联调](../tasks/wechat-miniapp.md#m15-12) | 已验收 | [M15-12 验收记录](M15-12.md) |

## M16（8/8）

| 任务 | 状态 | 实际证据 |
|---|---|---|
| [M16-01 核对158接口与33表完整覆盖](../tasks/integration-delivery.md#m16-01) | 已验收 | [M16-01核验记录](M16-01.md) |
| [M16-02 验收预约到临床闭环](../tasks/integration-delivery.md#m16-02) | 已验收 | [M16-02完整临床闭环](M16-02.md) |
| [M16-03 验收真实RAG到问诊闭环](../tasks/integration-delivery.md#m16-03) | 已验收 | [M16-03真实RAG闭环](M16-03.md) |
| [M16-04 验收权限与并发异常矩阵](../tasks/integration-delivery.md#m16-04) | 已验收 | [M16-04 验收记录](M16-04.md) |
| [M16-05 建立本机部署镜像与统一入口](../tasks/integration-delivery.md#m16-05) | 已验收 | [M16-05本机隔离部署](M16-05.md) |
| [M16-06 验证备份、恢复和任务重启](../tasks/integration-delivery.md#m16-06) | 已验收 | [M16-06加密备份与真实恢复](M16-06.md) |
| [M16-07 完成毕设演示资料与架构说明](../tasks/integration-delivery.md#m16-07) | 已验收 | [M16-07演示资料与运行态](M16-07.md) |
| [M16-08 最终验收与状态回填](../tasks/integration-delivery.md#m16-08) | 已验收 | [M16-08最终验收](M16-08.md) |

