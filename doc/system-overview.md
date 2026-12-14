# 毕业设计架构与演示说明

系统提供主人、医生、管理员三个业务角色，使用微信小程序和Web两个客户端，后端为Spring Boot单体。16个模块是工作包，不是16个微服务。当前交付环境是本电脑和微信开发者工具；真实数据库、对象存储、BGE/Qdrant及已授权的虚构资料DeepSeek联调分别留证。

## 运行结构

```mermaid
flowchart LR
    O[主人：微信小程序] --> API[Spring Boot 单体 API]
    W[医生/管理员：Vue Web] --> API
    API --> DB[(MySQL：账号/宠物/预约/病历/任务/审计)]
    API --> S3[(SeaweedFS 私有S3：附件)]
    API --> BGE[固定本地BGE：分块/512维向量]
    API --> Q[(Qdrant：当前profile向量)]
    API --> DS[DeepSeek：经授权的必要上下文]
    API --> JOB[MySQL持久任务与租约]
    JOB --> API
```

本机原演示为8080后端和5173 Web。另有18080的Nginx统一入口镜像部署及18081隔离恢复实验，数据卷分别独立。MySQL事务负责状态、容量、正式病历快照、通知和审计的一致性；S3/向量/模型调用有各自失败与恢复边界，不伪装成同一个跨服务事务。

## 实体关系与权限

```mermaid
erDiagram
    SYS_USER ||--o{ PET : owns
    SYS_USER ||--o| DOCTOR_PROFILE : doctor
    DOCTOR_PROFILE ||--o{ DOCTOR_SLOT : schedules
    PET ||--o{ APPOINTMENT : attends
    DOCTOR_SLOT ||--o{ APPOINTMENT : reserves
    APPOINTMENT ||--o{ APPOINTMENT_CHANGE_REQUEST : proposes
    APPOINTMENT ||--o| MEDICAL_RECORD : produces
    MEDICAL_RECORD ||--o{ MEDICAL_RECORD_VERSION : appends
    PET ||--o{ AI_SESSION : consults
    AI_SESSION ||--o{ AI_MESSAGE : contains
    AI_MESSAGE ||--o{ AI_REFERENCE : snapshots
    KNOWLEDGE_DOCUMENT ||--o{ KNOWLEDGE_VERSION : versions
    KNOWLEDGE_VERSION ||--o{ KNOWLEDGE_CHUNK : chunks
    KNOWLEDGE_VERSION ||--o{ KNOWLEDGE_INDEX_JOB : indexes
    FILE_OBJECT ||--o{ FILE_BINDING : authorized_by
```

完整33表字段、约束及索引见[数据库字典](database-dictionary.md)与[设计](../docs/02-database-design.md)，图中只列关键关系。

| 范围 | 主人 | 对应有效医生 | 管理员 |
|---|---|---|---|
| 宠物与健康自述 | 仅本人宠物；不能写临床诊断 | 已确认/诊疗中及完成后默认30天范围内只读 | 脱敏摘要；基础纠错与完整日志分别要求独立权限 |
| 预约与改期 | 本人创建、取消、发起/处理对方改期 | 本人确认、接诊、处理/提出改期 | 全院管理；不能代替双方批准改期 |
| 正式病历 | 本人宠物只读正式版本及精确绑定附件 | 接诊医生草稿/提交；原署名医生追加修订 | 管理身份本身不自动获得所有诊断或问诊上下文 |
| 知识与规则 | 只消费可见结果 | 实际医生审核 | 录入、提交、批准后发布/启停 |
| AI与附件 | 本人会话及当前授权附件 | 合法预约关联会话；AI仅作参考 | 问诊审计/上下文需独立权限；取票每次重验当前范围 |

Bearer每次校验签名、issuer、audience以及数据库会话/账号状态。角色、动作权限与对象归属同时生效，不能凭隐藏按钮实现隔离。大ID字符串传输；总数、有效期、比例等统计保持数字。

## 业务状态与失败行为

```mermaid
stateDiagram-v2
    [*] --> PENDING: 创建预约并占位
    PENDING --> CONFIRMED: 对应医生确认
    PENDING --> REJECTED: 医生拒绝并释放
    PENDING --> CANCELLED: 取消/超时并释放
    CONFIRMED --> IN_CONSULTATION: 真实接诊时间窗口
    CONFIRMED --> CANCELLED: 开始前合法取消
    CONFIRMED --> NO_SHOW: 真实爽约窗口
    IN_CONSULTATION --> COMPLETED: 正式病历/附件/通知/审计同事务
```

独立改期申请为OPEN→ACCEPTED/REJECTED/WITHDRAWN/EXPIRED。接受时按固定锁序先占新名额再释放旧名额，保持预约主状态和初始时间；满员、过期、关闭、重叠、版本冲突或通知写入失败都不能留下半迁移。

草稿对主人不可见；正式提交和修订按版本追加不可变快照。旧版附件独立保留，取票只幂等审计、每次重新签名，票据不写入数据库。临床完整链与通知失败回滚见[M16-02](evidence/M16-02.md)。

```mermaid
flowchart TD
    A[主人消息与明确筛查答案] --> R[前置规则分诊]
    R -->|急症命中| F[固定建议/医院联系/免责声明：不调用模型]
    R -->|继续AI| C[已提交临床摘要/近期轮次/必要上下文去标识]
    C --> E[真实BGE与Qdrant检索]
    E --> V[MySQL二次验证物种/profile/批准/发布指针]
    V --> L[真实模型生成与结构/引用校验]
    L --> P[只保存最终回复/引用快照/固定免责声明]
    L --> U[外呼结果未知：停止自动重发，显式重试换代]
```

持久任务用lease、worker token与generation fencing拒绝旧代写入。恢复实验中未知外呼只保留FAILED_UNKNOWN，不把“进程重启”当作再次调用授权。真实外呼正常链、可控HTTP故障及崩溃状态夹具分别计量。

## 真实评估与用量

固定BGE revision为7999e1d3359715c523056ef9478215996d62a620，512维Cosine。按同一tokenizer分块，正文目标320、重叠48、含特殊token≤512。检索阈值0.60、候选先20、MySQL可见性过滤后取Top5；相似度不是医学可信度。

[M11-09评估](evidence/rag-evaluation.md)在12篇标注资料、22道正例及2道域外题的固定集上，Recall@5为22/22，错物种及未发布片段0，域外空结果2/2。这是该检索集的覆盖表现，不能换算为疾病诊断准确率；6道题还有同物种或COMMON的非标注候选。

| 实际批次 | 模型记录 | 输入/输出Token | 范围 |
|---|---|---|---|
| M12-09 | 两轮真实调用 | 289/238、498/305 | 实际检索、上下文与引用验证，见[真实证据](evidence/deepseek-live.md) |
| M15-12 | 单轮真实调用 | 244/254 | 虚构饮食活动观察，已有回复实际小程序可读 |
| M16-03 | 两轮真实调用 | 376/260、639/247 | 审核/索引/发布/医生协同全链，缓存0，1450ms/1194ms |

这些是各批次已记录用量，不是全院账单或金额，不推断未知价格/收入。M16-06恢复无真实模型调用。固定免责声明为“AI 生成可能有误，请以线下诊断为主”。

## 演示与交付边界

[演示手册](demo-guide.md)给出角色、入口、按钮、预期结果及失败反馈。用户已实际确认小程序两版病历/第1版PDF、已有AI回复/免责声明。真实Chrome截图、数据库/S3/模型证据见[索引](evidence/README.md)；官方微信SDK握手失败路径已暂停，未把空白截图、编译成功或API通过当作原生页面证据。

医院地址/电话由本机配置提供；坐标缺省时只复制地址。虚构病例及审核资料只作毕设功能演示，不是临床研究。系统不声称诊断准确率、治疗效果、正式医院投产、全面病毒查杀或公网/手机真机验收。本机启动、镜像、备份和恢复范围分别见[部署](local-deployment.md)与[恢复](backup-recovery.md)。
