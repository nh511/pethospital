# M11-09 RAG 离线检索评估

日期 2026-11-10。结论通过。

| 指标 | 验收门槛 | 实测 |
| --- | ---: | ---: |
| Recall@5 | ≥ 0.80 | 1.00，22/22 |
| 错物种片段 | 0 | 0 |
| 未发布片段 | 0 | 0 |
| 域外问题空结果 | 2 | 2 |

[评估夹具](../../server/src/test/resources/knowledge/m11-09-evaluation-v1.json)含 12 篇标注来源的护理短文、22 道正例和 2 道域外问题。每道正例标注一个片段，标签由文档键和实际分块序号组成。Recall@5 为正例逐题召回比例的算术平均，域外题单独计数。Qdrant 中额外保留了高相关的草稿、下架和错物种向量，测试先确认这些向量确实可从原始候选查到。

模型使用 `BAAI/bge-small-zh-v1.5`，revision `7999e1d3359715c523056ef9478215996d62a620`。在真实 MySQL 8.4.13、固定 BGE 和 Qdrant 1.20.0 上调用正式 `RagRetriever`。沿用 0.60 阈值，正例相关片段得分 0.6086 至 0.8011。6 道题还返回了同物种或 COMMON 的非标注候选，结果反映该评估集的检索覆盖范围。测试没有调用生成模型。

资料来源均以中文转述并用于演示评估。

- 猫咪饮水和家庭护理。[Cornell Hydration](https://www.vet.cornell.edu/departments-centers-and-institutes/cornell-feline-health-center/health-information/feline-health-topics/hydration)、[Cornell Choosing and Caring for Your New Cat](https://www.vet.cornell.edu/departments-centers-and-institutes/cornell-feline-health-center/health-information/feline-health-topics/choosing-and-caring-your-new-cat)
- 犬粪卫生、公共活动与炎热路面。[CDC Dogs](https://www.cdc.gov/healthy-pets/about/dogs.html)、[AKC Dog Paws and Hot Pavement](https://www.akc.org/expert-advice/health/dog-paws-hot-pavement/)
- 犬猫食品储存、碗具清洁、口腔清洁和芯片登记。[FDA Proper Storage of Pet Food & Treats](https://www.fda.gov/animal-veterinary/animal-health-literacy/proper-storage-pet-food-treats)、[AVMA Pet Dental Care](https://avma.org/PetDental)、[AVMA Microchipping FAQs](https://avma.org/microchipping-animals-faq)

按 [Embedding 本地运行说明](../../embedding/README.md) 准备固定镜像和缓存，确认 Docker 可用后，从项目根目录执行。

```powershell
& .\tools\evaluate-rag.ps1 -JavaHome $env:JAVA_HOME
```

脚本执行 `M1109IT` 并将逐题排名写到 `server/target/rag-evaluation/M1109.json`。独立 1/1，联合 `M1106IT,M1107IT,M1108IT,M1109IT` 11/11。普通 Maven 58/58，OpenAPI 158 操作和 280 schema，双端类型及小程序 Vitest 3/3 通过。暂停的 M0903IT 单列，75 份有效 XML 共 357 项，0 失败、0 错误、0 跳过，敏感扫描 0 匹配。

小任务 78/136，M11 9/10，完整模块 0/16。转入 M11-10。
