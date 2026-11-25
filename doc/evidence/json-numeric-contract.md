# JSON数值响应修复记录

状态：业务修复、测试资源关闭顺序复验及重启后真实HTTP检查均通过。不计新增小任务，不替代M15-12或M16-01验收。

## 问题和修复

全局Long字符串序列化保护大整数ID，但同时把分页`total`、令牌`expiresIn`、报表计数及耗时转成字符串，与严格OpenAPI中的数值类型不符。

保留全局ID规则，在18个DTO文件的30处数值组件上明确采用数值序列化。基本类型`long`使用无参`NumericLongSerializer`；可空包装类型`Long`使用已验证的`JsonSerialize(as = Number.class)`，未知值仍为null。ID、关联ID集合和文件字节数字符串没有改成number。

首轮尝试将基本类型细化为Number导致19个序列化错误；第二轮内置NumberSerializer缺少无参构造器，Spring实例化失败。已改用明确的数值序列化器，保留失败记录并实际复跑通过，没有删断言或跳过测试。18处历史IT中字符串total断言已按设计改为严格数字断言。

## 已完成验证

- 普通Maven `run-maven.ps1 ... -MavenArgs @('-o','test')`退出0，88/88。新增`NumericJsonContractTest`25项，使用实际Spring ObjectMapper：21种分页、数值计数/Token/百分位/空值、有效期，以及大于2^53和负数内置角色ID的字符串表示。直接检查JSON节点类型，避免仅靠值转换掩盖类型错误。
- 真实MySQL8.4.13，`-LoadDotEnv -Pit -Dit.test=M0301IT,M0303IT,M0305IT,M0406IT,M0407IT,M0501IT,M0506IT,M0602IT,M0804IT,M0901IT,M0903IT,M0906IT,M1002IT,M1101IT,M1208IT,M1302IT,M1303IT test-compile failsafe:integration-test failsafe:verify`退出0，17类77/77。身份、分页、病历、指南、知识库、AI审计及报表实际返回通过；M0903为6/6，不作排除。
- OpenAPI检查158个操作、349个schema，source=`7135423b5029`。这是修正运行结果符合原契约，不新增接口或改变生成类型。
- Web vue-tsc、小程序tsc、Web Vitest48/48、小程序Vitest150/150退出0。
- 99份XML累计470项，0失败、0错误、0跳过。最终可复用工具扫描729个可交付文本、99份XML及11份本机JSON报告，真实本机凭据、生产敏感日志及报告敏感模式均0匹配。最终报告位于忽略的`server/target/local-demo/sensitive-scan.json`；早期阶段报告`numeric-source-privacy.json`和`numeric-report-privacy.json`保留。

## 资源关闭复验

首轮77项全部通过且verify成功，但JVM退出时仍有已停止测试数据库对应的缓存连接池重连，超过30秒后被Surefire回收。此为实际运行日志中的警告/错误，不能宣称日志完全无错误。

已为这17类隔离测试显式注入各自DataSource，在`@AfterAll`先关闭自身连接池，再停自身MySQL容器；未修改业务事务规则、未清理既有数据卷。完整17类实际复跑77/77、verify退出0，结束2026-11-25北京时间13:21:09。复验日志17个连接池均关闭，`[ERROR]`0行，旧连接校验/拒绝连接/强制回收模式0匹配；JVM正常结束。该轮99份XML470项仍全部通过。

## 真实运行态

核对旧后端进程主类和可执行文件、持久JWT密钥存在、进行中AI/索引任务均0后，正常重启本机后端加载修复。没有覆盖`.env`、密钥或演示数据。新后端健康UP。

`node tools/check-local-json-contract.mjs --across-restart`退出0：只在内存保留重启前的独立主人会话，实际观察服务先停止再恢复，使用原Bearer读取7类真实分页均成功；`total`为数字，病历版本总数2，宠物大整数ID为字符串。重启后另一次登录的`expiresIn`为数字，重启前为字符串，证明实际运行代码已经切换。两个专用测试会话均独立退出，不退出小程序已有会话。报告`server/target/local-demo/json-runtime-smoke.json`。

可复用的`tools/check-sensitive-output.mjs`只输出匹配数量，不输出真实凭据；默认排除本地凭据、工具缓存和构建目录，另外显式检查测试XML及本机JSON报告。检查范围不冒充完整隐私审计。
