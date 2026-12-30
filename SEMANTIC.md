# 本地语义关联 v1

基线 AiXiGua/linklink main 7ce4fda89c725b9384e31ee0fb1d6127b7084be4。代码走查如下。

* src/extractor.rs 用项目内搜索取最多六条候选，按 config.llm 的聊天配置生成 create / merge / supersede 等动作。store.rs 将 Memory（含历史及演进 ID）放入 redb，main 重启重建 SearchIndex，写入后 upsert。没有独立的向量表或通用事实抽取，也没有单条删除路由。
* search.rs 用 jieba、代码拆词及字段加权 BM25。详情另按同项目 +1、同会话 +3、每个同标签 +2。http.rs 的 /api/memories 与详情由 MCP memory_search、memory_get 复用，后者会返回完整 JSON。抽取候选须保持原词法路径，详情新增召回限同一非空项目，不能借此把其他项目正文附给 MCP。
* graph.rs 从快照按项目、状态过滤，再选演进、同会话、共同标签、TF-IDF 余弦（原文案误称语义）。项目只作加权或过滤。/api/graph/query 用搜索种子或焦点扩展，App → GraphCanvas / DetailCard 消费。图谱选全部项目时可发现跨项目问题。

## 取舍

[GraphRAG 方法](https://microsoft.github.io/graphrag/index/methods/)和[数据流](https://microsoft.github.io/graphrag/index/default_dataflow/)区分文本单元、实体与关系。保留两端原文命中以便回查。全面抽取及实体消歧成本高，同名跨项目合并风险大。[Graphiti](https://help.getzep.com/graphiti/getting-started/overview)启发按版本失效、增量维护和混合检索。只把已有演进指针当作有方向的记录，不能视为人工确认的事实。[Neo4j kNN](https://neo4j.com/docs/graph-data-science/current/algorithms/knn/)启发按相似度阈值和近邻数量控制噪音。

多语 embedding 能覆盖开放域改写，每次修改编码一次，但单文件分发需额外权重或外发授权，纯向量近邻难解释。召回后让 LLM 对 K 个候选输出结构化关系仍有调用、延迟及幻觉成本，即使引文存在也需核验方向和时效。首版选离线受控技术概念向量，将中英文同义短语映射到相同问题维度，余弦只表示主题接近。牺牲开放域召回，换取零外发、可审计、可重复。不读聊天库，不复用聊天密钥，不引入数据库或模型服务。

仅从活动记忆标题和正文取证。检索索引随 upsert 替换，图谱沿用当前 redb 快照重建，旧库无需迁移，规则升级重启即失效。删除时从新快照重建。相同 ID 对只展示一条边，已有关系附加语义依据。语义状态一律 inferred、无向，保留来源 ID、更新时间和规则版本；不推断同一实体、解决、依赖或因果。未覆盖或低分则沿用旧机制。
