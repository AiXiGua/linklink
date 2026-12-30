# Linklink 语义关联

最终基线为 AiXiGua/linklink main v0.4.4（e54142109ec96358bc0dc80250303f360ef88cc6），已在此版本重新验证。当前实现支持可选向量索引和独立关系判定，配置与验证见第二阶段。以下保留第一阶段设计和基线记录。

基线 AiXiGua/linklink main 7ce4fda89c725b9384e31ee0fb1d6127b7084be4。代码走查如下。

* src/extractor.rs 用项目内搜索取最多六条候选，按 config.llm 的聊天配置生成 create / merge / supersede 等动作。store.rs 将 Memory（含历史及演进 ID）放入 redb，main 重启重建 SearchIndex，写入后 upsert。没有独立的向量表或通用事实抽取，也没有单条删除路由。
* search.rs 用 jieba、代码拆词及字段加权 BM25。详情另按同项目 +1、同会话 +3、每个同标签 +2。http.rs 的 /api/memories 与详情由 MCP memory_search、memory_get 复用，后者会返回完整 JSON。抽取候选须保持原词法路径，详情新增召回限同一非空项目，不能借此把其他项目正文附给 MCP。
* graph.rs 从快照按项目、状态过滤，再选演进、同会话、共同标签、TF-IDF 余弦（原文案误称语义）。项目只作加权或过滤。/api/graph/query 用搜索种子或焦点扩展，App → GraphCanvas / DetailCard 消费。图谱选全部项目时可发现跨项目问题。

## 取舍

[GraphRAG 方法](https://microsoft.github.io/graphrag/index/methods/)和[数据流](https://microsoft.github.io/graphrag/index/default_dataflow/)区分文本单元、实体与关系。保留两端原文命中以便回查。全面抽取及实体消歧成本高，同名跨项目合并风险大。[Graphiti](https://help.getzep.com/graphiti/getting-started/overview)启发按版本失效、增量维护和混合检索。只把已有演进指针当作有方向的记录，不能视为人工确认的事实。[Neo4j kNN](https://neo4j.com/docs/graph-data-science/current/algorithms/knn/)启发按相似度阈值和近邻数量控制噪音。

多语 embedding 能覆盖开放域改写，每次修改编码一次，但单文件分发需额外权重或外发授权，纯向量近邻难解释。召回后让 LLM 对 K 个候选输出结构化关系仍有调用、延迟及幻觉成本，即使引文存在也需核验方向和时效。首版选离线受控技术概念向量，将中英文同义短语映射到相同问题维度，余弦只表示主题接近。牺牲开放域召回，换取零外发、可审计、可重复。不读聊天库，不复用聊天密钥，不引入数据库或模型服务。

仅从活动记忆标题和正文取证。检索索引随 upsert 替换，图谱沿用当前 redb 快照重建，旧库无需迁移，规则升级重启即失效。删除时从新快照重建。相同 ID 对只展示一条边，已有关系附加语义依据。语义状态一律 inferred、无向，保留来源 ID、更新时间和规则版本；不推断同一实体、解决、依赖或因果。未覆盖或低分则沿用旧机制。

## 第一阶段使用和契约

打开演示，勾选「仅看语义关联」，搜索「static runtime」。点开节点可回看两个项目对 +crt-static 的记录及各自命中。也可用 GET /api/graph?demo=true&semantic_only=true 和 /api/graph/query?demo=true&semantic_only=true&q=static%20runtime。project 先限制候选范围，再做互选。关闭过滤仍显示旧边。

* tech-v1 的 28 个中英技术概念见 src/semantic.rs。命中一次即置位，排除部分引用示例。二值向量余弦至少 0.65 才参与融合。图谱每端取前三并互选，平分优先快照中相邻记录再按 ID。独立边 kind=semantic，重叠边保留旧 kind，均用 semantic 字段表达推断。source / target 指向记忆，source_updated_at / target_updated_at 对应原文版本。evidence 给出首个共同概念的两段命中，顺序与端点一致。相似度 1 也只表明命中概念集合一致。weight 是遍历权重，不能作概率。只有 supersedes 采用新指向旧的记录方向，查询的 from / to 只表示遍历。没有人工确认入口。
* /api/memories 在词法排序后增加 5 × 相似度，semantic.evidence 按查询、记忆排序。详情在已有同项目候选增加 4 × 相似度，semantic_related 仅注释已返回的同项目邻居。图谱的互选边和详情的局部排序用途不同。修正 MCP 对扁平结果的读取，预览仅含类型、标题、ID 及命中主题，完整详情仍按 ID 获取。会话和抽取不做语义扩展。
* 词表与权重是启发式参数。未覆盖的同义改写、否定、引用、多个概念共存及领域歧义仍可能漏判或误判。没有接入通用向量模型、模型请求或事实确认流程。图谱保留原逐对扫描，CPU 最坏仍为二次复杂度，语义近邻临时存储 O(NK)，没有逐对模型调用。索引随更新替换，单次图查询从 redb 重算，不持久化第二份正文。

## 第一阶段 Windows 验证

* src/semantic_tests.rs 的 bilingual_recall 用 17 条合成记忆和 11 个刻意跨语言的查询，各跑 20 轮。按预期 ID 是否进前三计，原词法 0/11、混合 9/11，未优化构建的平均单次索引查询分别为 171.8 和 264.8 微秒。未命中「无法分配更多堆空间」「打包一直没有进展」。这组样本偏向词表改写，不能推断真实库的总体提升。内置 66 条演示记忆得到 2 条语义边，10 次建图加扩展平均 67.00 毫秒，未计 HTTP 和绘制。
* Rust 43 项通过，包括 6 组反例、同分上限、重复 upsert、合并后的同 ID 覆盖、演进方向、临时 redb 重开与直接删除表内记录后重建。HTTP mock 验证模型不可用或未配置时搜索仍工作且聊天端点零调用。未用真实模型，未执行真实导入。首次验证 Windows 的两项生命周期测试使用 Python sleep 和 msvcrt 文件锁。更新基线后遵循 v0.4.4 的 Linux 限定，Windows 仅保留 sleep 测试适配。
* Vite 构建和 TypeScript 无输出检查通过。使用 Windows GNU 便携 Rust、LLVM MinGW 编译 C，默认 GNU 链接的程序在 tao 初始化失败。最终以 cargo rustc --locked --bin linklink -- -C linker=rust-lld -C linker-flavor=ld.lld 构建，测试增加 --profile test 并运行生成的测试程序。运行时 PATH 包含依赖提供的 x64 WebView2Loader.dll。未验证 MSVC 发布包、单文件分发或原生托盘窗口。
* 用独立 LINKLINK_DATA_DIR、关闭自动更新的临时配置和回环地址运行 serve。Chrome 无头浏览器检查查询、项目切换、空状态、列表详情及双向跳转。合成数据「端口被占用」与 EADDRINUSE 跨项目命中，重启后边与依据一致。stdio MCP 限定 beta 项目只返回 beta 的命中预览。

## 第二阶段实现（原第一阶段提交 359490e，更新基线后重放）

加入可选 OpenAI 兼容 embeddings，独立进程环境开启，不从聊天配置继承 URL 或密钥。语义索引、查询文本外发、关系判定分别授权。仅发送活动记忆标题和正文，演示、会话、历史修订和抽取候选隔离。对小库以归一化向量精确点积、阈值、双向前三近邻生成无向推断。索引延续 redb，本地词表供未配置和失败时回退。

后台按快照差量处理并限制并发，缓存身份绑定端点、模型、维度、输入格式和内容哈希，消费时再次核对。第二道可选判定仅对同项目近邻发出严格 JSON 请求，要求两端引用及方向。机器只能核对结构、分数和引用是否存在，无法证明逻辑蕴含。所有结果保持未核实，不自动合并、替代或改写记忆。
### 启用与数据边界

默认完全离线的部分是新增的语义关联。原有聊天抽取和更新检查仍遵循各自配置。启用前先确认端点可信且允许处理所选数据目录中的**全部活动记忆**。进程启动后会回填存量，选择项目只限制检索范围。演示视图使用内置样本，不对样本和演示查询调用模型，但不暂停已授权的后台索引。

仅从进程环境读取，修改后需完全退出原守护进程并重新启动。不会写入用户设置，也不能由 MCP 或网页更改外发地址。示例以本机已有兼容服务为前提，替换模型名与实际输出维度。无需联网即可保留默认词表模式。

```powershell
$env:LINKLINK_EMBEDDING_URL = 'http://127.0.0.1:8000/v1'
$env:LINKLINK_EMBEDDING_MODEL = 'your-multilingual-model'
$env:LINKLINK_EMBEDDING_DIMENSIONS = '768'
$env:LINKLINK_EMBEDDING_ENABLED = '1'
# 独立选项，取消注释前确认允许发送搜索输入（含实时输入和 MCP 查询）
# $env:LINKLINK_EMBEDDING_QUERIES = '1'
# 独立选项，允许向同一服务的聊天接口提交成对的标题与正文
# $env:LINKLINK_EMBEDDING_RELATION_MODEL = 'your-chat-model'
# $env:LINKLINK_EMBEDDING_RELATIONS = '1'
.\linklink.exe serve
```

* 启用值必须为 1。基址只接受 HTTPS 或回环 HTTP，不允许 URL 凭据、查询串、片段或重定向。接口分别追加 /embeddings 和 /chat/completions。可由安全环境注入 LINKLINK_EMBEDDING_API_KEY，仅用于该基址的 Bearer 头。不复用聊天配置，不记录响应正文或密钥。健康接口的 embedding 字段只返回状态、向量数、查询及判定开关。
* DIMENSIONS 是响应校验值（2–8192），不会要求服务端缩维。LINKLINK_EMBEDDING_THRESHOLD 默认为 0.82，允许 0.5–1。需要针对实际模型调参。原地更新模型或数据预处理时改变 LINKLINK_EMBEDDING_REVISION。若不再授权，将 ENABLED 关闭并重启。已有向量与引文仍属于敏感本地数据，关闭开关不会物理擦除缓存。
* 后台仅发送标题、换行与正文，超过 16 KiB 的记忆不参与向量化。请求不含标签、项目、ID、修订历史或会话原文。启用 QUERIES 后，非空搜索文本另发给向量接口，限 2048 字节，最多两个并发，3 秒超时，失败冷却 15 秒。未启用 QUERIES 时文本种子沿用本地检索，仍可点击图上节点探索向量邻居。
* 每批最多 8 次串行请求，单次超时 12 秒，响应限 512 KiB。失败按任务退避 2–256 秒，进程重启后重新尝试。由记忆事件与周期核对触发。redb 增量表 vector_cache_v1 以记忆 ID 保存归一化向量与哈希，端点、模型、维度、手动版本及标题/正文/项目变化触发失效。消费时复核活动状态和哈希，写回前复查源记录。删除或失效后下一次核对清理。存量库无需导入或迁移正文。
* 同一快照内使用精确余弦，向量通过阈值优先，否则可由独立的 tech-v1 命中。图谱语义互选 K=3，向量边用 embedding-v1 标识，evidence 空字符串不代表原文引证。详情只在同项目已有范围重排。搜索对完整工单 ID 优先精确命中。全图计算最坏 O(N²D)，适合小库。没有外置数据库、捆绑模型或全量成对判定。
* 额外判定只选同一非空项目且向量互为第一近邻的活动记忆，单个新快照至多 floor(N/2) 对，命中及拒绝均按双端版本和模型缓存。方向以 semantic.relation.source → target 为准。只允许 supports（提供支持）、depends_on（起点依赖终点）、solves（起点解决终点）。校验 JSON 字段、模型自评 ≥0.90、两端 6–180 字的逐字引用、方向提示词和部分否定/回滚表述。判定失败仅保留无向相似。引用和词面校验不能证明蕴含，所有有向建议保留 unverified，界面明确显示，绝不自动应用。没有人工确认工作流。
* 原抽取器的 merge 和 supersede 限制为同项目、实际召回的目标，并按来源会话结束时间（缺失时按开始时间）阻止逆序覆盖。新增 supersede 要求用户原句含顺序明确的新旧值和替换措辞，否则回退新增。旧抽取模型漏填字段会降低替换召回。历史已存指针保留同项目方向，倒序导入不会自动补推缺失的替代关系。
### 第二阶段验收（Windows v0.4.4）

Rust 在同一便携工具链上通过 49 项。v0.4.3 上曾通过 50 项，差异是上游将一项进程交接测试改为仅 Linux 执行。Vite 6.4.6 生产构建与 TypeScript 检查通过。src/vector_tests.rs 的输入、模拟向量及判定结果均在测试内构造，无需密钥和外部服务。

| 验收项 | 观测结果 |
| --- | --- |
| 候选 Recall@3 | 6 条记忆，2 种新查询加 1 个项目限定变体，按各查询应命中的 5 个 ID 计，本地 BM25 + 词表 1/5，模拟向量融合 5/5。含回环 HTTP 的 3 次查询均值 1.137 ms。演示库 66 个节点本地建图加扩展 10 次均值 69.04 ms。 |
| 类型与方向 | 7 个手写判定载荷接受 3 个，supports、depends_on、solves 各 1 个。接受结果类型正确 3/3，方向正确 3/3。其余 4 个均弃权。另拒绝捏造引文、空引文、低分、额外字段、非法方向。 |
| 同义改写 | “掉线后补拉权威快照”与 “Reconcile with a fresh snapshot after reconnect” 跨项目只产生无向相似。项目限定仅返回所在项目。 |
| 否定及方向 | “一处端口冲突”与“修改端口没有解决问题，已回滚”拒绝 solves。Importer starts only after the index is ready 指向 Index builder creates the required index，交换方向的判定被拒绝。 |
| 演进和时间 | 项目 A 从 7 天改为 14 天，仅使用明确替代指针。项目 B 相同值无权覆盖。倒序排列、晚导入旧会话、助手建议、回滚和疑问句分别验证。 |
| 缓存竞态 | 人为延迟响应并修改同一 ID，旧向量丢弃。另测已判定后覆盖一端、删除另一端且重启，旧关联不再出现。重复任务与重启复用，切换模型重新索引，零向量和超限工作量分别拒绝与延期。 |
| 精确检索 | 查询 TQ-4317 时，即使模拟向量指向 TQ-43170，首名仍为完整匹配。 |

指标仅验证确定性数据流和规则，不能估计真实模型质量、成本、吞吐或长尾误判。测试没有下载模型或使用真实聊天记录。没有验证 MSVC 发布产物或原生窗口。

Windows 另以隔离目录运行 v0.4.4 的 serve、stdio MCP 与 Chrome 159。默认模式和模拟服务模式分别通过。后者验证项目过滤、相似度与依赖方向双向查看、引文、重启零重复请求、演示查询不出站及 503 降级。生产环境仍需在合规的代表性样本上评估阈值。
