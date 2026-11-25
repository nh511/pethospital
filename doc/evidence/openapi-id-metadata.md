# Springdoc ID元数据修复

状态：已验证；作为交付预查差异修复，不新增任务、不勾选M15-12或M16-01。

本机实际`GET /v3/api-docs`原有38处模型ID/ID数组及103处路径、查询参数ID标为integer，与全局Long ID实际字符串格式不符。158个业务接口已全部注册，问题是自动文档类型，不是缺失控制器。

新增`OpenApiIdSchemaConfiguration`，仅将名称为id、以Id/Ids结尾且原类型为int64的元数据转换为字符串，处理ID数组、组件模型和操作参数。正数ID的数值下界改为字符串正ID模式，移除不适用于字符串的数值约束；非零有符号ID支持内置角色/菜单。数组数量限制保留。分页total、expiresIn、计数、Token及耗时没有变成字符串。已有字符串clientMessageId等字段不改动，业务JSON解析、序列化、权限和事务未调整。

验证：

- 普通Maven `run-maven.ps1 ... -MavenArgs @('-o','test')`退出0，89/89；M0206ContractTest为3/3。实际Springdoc用例检查ID与ID数组、请求和路径参数、附件上限，以及数值统计保持整数。运行态路由集合严格等于完整158项设计。
- `node tools/openapi-contract.mjs check`退出0，158操作、349 schema，source=`7135423b5029`；冻结的严格契约与双端生成类型没有变化。
- 已核验本项目Java进程身份后重启加载修复，使用相同本机配置和持久密钥，健康UP。重新抓取实际`/v3/api-docs`，执行`node tools/check-delivery-coverage.mjs --runtime`退出0：158条业务路由无缺失或额外项，模型/参数整数ID均0。
- 比较报告`server/target/local-demo/openapi-id-comparison.json`：模型38→0、参数103→0；PetPage.total、TokenBundle.expiresIn、Metric.numerator和denominator仍为integer。原始前后文档分别为`runtime-openapi-before-id-fix.json`及`runtime-openapi-precheck.json`，均仅为接口元数据，无凭据或病例。
- 当前99份XML累计471项，0失败、0错误、0跳过。本次只改变文档配置，最近的17类真实MySQL77/77见[数值响应修复](json-numeric-contract.md)，没有冒充再次运行数据库事务回归。

本机小程序的病历/PDF及已有AI回复页面仍待用户反馈；不能以本记录替代该实际页面验收。
