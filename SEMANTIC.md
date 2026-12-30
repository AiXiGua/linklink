# 本地语义关联 v1

基线 AiXiGua/linklink main 7ce4fda89c725b9384e31ee0fb1d6127b7084be4。代码走查如下。

* src/extractor.rs 用项目内搜索取最多六条候选，按 config.llm 的聊天配置生成 create / merge / supersede 等动作。store.rs 将 Memory（含历史及演进 ID）放入 redb，main 重启重建 SearchIndex，写入后 upsert。没有独立的向量表或通用事实抽取，也没有单条删除路由。
* search.rs 用 jieba、代码拆词及字段加权 BM25。详情另按同项目 +1、同会话 +3、每个同标签 +2。http.rs 的 /api/memories 与详情由 MCP memory_search、memory_get 复用，后者会返回完整 JSON。抽取候选须保持原词法路径，详情新增召回限同一非空项目，不能借此把其他项目正文附给 MCP。
* graph.rs 从快照按项目、状态过滤，再选演进、同会话、共同标签、TF-IDF 余弦（原文案误称语义）。项目只作加权或过滤。/api/graph/query 用搜索种子或焦点扩展，App → GraphCanvas / DetailCard 消费。图谱选全部项目时可发现跨项目问题。

## 取舍

[GraphRAG 方法](https://microsoft.github.io/graphrag/index/methods/)和[数据流](https://microsoft.github.io/graphrag/index/default_dataflow/)区分文本单元、实体与关系。保留两端原文命中以便回查。全面抽取及实体消歧成本高，同名跨项目合并风险大。[Graphiti](https://help.getzep.com/graphiti/getting-started/overview)启发按版本失效、增量维护和混合检索。只把已有演进指针当作有方向的记录，不能视为人工确认的事实。[Neo4j kNN](https://neo4j.com/docs/graph-data-science/current/algorithms/knn/)启发按相似度阈值和近邻数量控制噪音。

多语 embedding 能覆盖开放域改写，每次修改编码一次，但单文件分发需额外权重或外发授权，纯向量近邻难解释。召回后让 LLM 对 K 个候选输出结构化关系仍有调用、延迟及幻觉成本，即使引文存在也需核验方向和时效。首版选离线受控技术概念向量，将中英文同义短语映射到相同问题维度，余弦只表示主题接近。牺牲开放域召回，换取零外发、可审计、可重复。不读聊天库，不复用聊天密钥，不引入数据库或模型服务。

仅从活动记忆标题和正文取证。检索索引随 upsert 替换，图谱沿用当前 redb 快照重建，旧库无需迁移，规则升级重启即失效。删除时从新快照重建。相同 ID 对只展示一条边，已有关系附加语义依据。语义状态一律 inferred、无向，保留来源 ID、更新时间和规则版本；不推断同一实体、解决、依赖或因果。未覆盖或低分则沿用旧机制。

## 使用和契约

打开演示，勾选「仅看语义关联」，搜索「static runtime」。点开节点可回看两个项目对 +crt-static 的记录及各自命中。也可用 GET /api/graph?demo=true&semantic_only=true 和 /api/graph/query?demo=true&semantic_only=true&q=static%20runtime。project 先限制候选范围，再做互选。关闭过滤仍显示旧边。

* tech-v1 的 28 个中英技术概念见 src/semantic.rs。命中一次即置位，排除部分引用示例。二值向量余弦至少 0.65 才参与融合。图谱每端取前三并互选，平分优先快照中相邻记录再按 ID。独立边 kind=semantic，重叠边保留旧 kind，均用 semantic 字段表达推断。source / target 指向记忆，source_updated_at / target_updated_at 对应原文版本。evidence 给出首个共同概念的两段命中，顺序与端点一致。相似度 1 也只表明命中概念集合一致。weight 是遍历权重，不能作概率。只有 supersedes 采用新指向旧的记录方向，查询的 from / to 只表示遍历。没有人工确认入口。
* /api/memories 在词法排序后增加 5 × 相似度，semantic.evidence 按查询、记忆排序。详情在已有同项目候选增加 4 × 相似度，semantic_related 仅注释已返回的同项目邻居。图谱的互选边和详情的局部排序用途不同。修正 MCP 对扁平结果的读取，预览仅含类型、标题、ID 及命中主题，完整详情仍按 ID 获取。会话和抽取不做语义扩展。
* 词表与权重是启发式参数。未覆盖的同义改写、否定、引用、多个概念共存及领域歧义仍可能漏判或误判。没有接入通用向量模型、模型请求或事实确认流程。图谱保留原逐对扫描，CPU 最坏仍为二次复杂度，语义近邻临时存储 O(NK)，没有逐对模型调用。索引随更新替换，单次图查询从 redb 重算，不持久化第二份正文。

## Windows 验证

* src/semantic_tests.rs 的 bilingual_recall 用 17 条合成记忆和 11 个刻意跨语言的查询，各跑 20 轮。按预期 ID 是否进前三计，原词法 0/11、混合 9/11，未优化构建的平均单次索引查询分别为 171.8 和 264.8 微秒。未命中「无法分配更多堆空间」「打包一直没有进展」。这组样本偏向词表改写，不能推断真实库的总体提升。内置 66 条演示记忆得到 2 条语义边，10 次建图加扩展平均 67.00 毫秒，未计 HTTP 和绘制。
* Rust 43 项通过，包括 6 组反例、同分上限、重复 upsert、合并后的同 ID 覆盖、演进方向、临时 redb 重开与直接删除表内记录后重建。HTTP mock 验证模型不可用或未配置时搜索仍工作且聊天端点零调用。未用真实模型，未执行真实导入。Windows 的两项生命周期测试单独改用 Python sleep 和 msvcrt 文件锁。
* Vite 构建和 TypeScript 无输出检查通过。使用 Windows GNU 便携 Rust、LLVM MinGW 编译 C，默认 GNU 链接的程序在 tao 初始化失败。最终以 cargo rustc --locked --bin linklink -- -C linker=rust-lld -C linker-flavor=ld.lld 构建，测试增加 --profile test 并运行生成的测试程序。运行时 PATH 包含依赖提供的 x64 WebView2Loader.dll。未验证 MSVC 发布包、单文件分发或原生托盘窗口。
* 用独立 LINKLINK_DATA_DIR、关闭自动更新的临时配置和回环地址运行 serve。Chrome 无头浏览器检查查询、项目切换、空状态、列表详情及双向跳转。合成数据「端口被占用」与 EADDRINUSE 跨项目命中，重启后边与依据一致。stdio MCP 限定 beta 项目只返回 beta 的命中预览。

## 第二阶段设计（359490e 之后）

加入可选 OpenAI 兼容 embeddings，独立进程环境开启，不从聊天配置继承 URL 或密钥。语义索引、查询文本外发、关系判定分别授权。仅发送活动记忆标题和正文，演示、会话、历史修订和抽取候选隔离。对小库以归一化向量精确点积、阈值、双向前三近邻生成无向推断。索引延续 redb，本地词表供未配置和失败时回退。

后台按快照差量处理并限制并发，缓存身份绑定端点、模型、维度、输入格式和内容哈希，消费时再次核对。第二道可选判定仅对同项目近邻发出严格 JSON 请求，要求两端引用及方向。机器只能核对结构、分数和引用是否存在，无法证明逻辑蕴含。所有结果保持未核实，不自动合并、替代或改写记忆。
