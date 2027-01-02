# 合成基准与兼容性约定

基线 d8131cc。只用新建临时库，禁用自动更新，不使用真实对话和外部模型。先在同一台 Linux 机器准备基线与优化后的 release 可执行文件，两次均使用 Cargo.lock 和 web/bun.lock。不要复用生产数据目录。

~~~sh
(cd web && bun install --frozen-lockfile && bun run build)
cargo build --release --locked
cargo build --release --locked --example seed
python3 tests/perf.py target/release/linklink
python3 tests/import_perf.py target/release/linklink
LINKLINK_BIN=target/release/linklink python3 tests/rem_empty.py
LINKLINK_BIN=target/release/linklink python3 tests/dreaming_smoke.py --browser
cargo test --locked
~~~

旧版使用相同的 seed 和脚本，把路径替换为旧二进制，rem_empty.py 追加 --baseline。seed 只创建不存在的合成 redb，验证旧数据库启动与索引迁移，不把生成速度算作真实导入。perf.py 可附加多个规模参数，10000 以上固定一万条记忆，每会话十条消息。需显式设置 LARGE_GRAPH=1 才运行高成本的一万条记忆图谱。每项首次请求单列 first，随后的 n 个样本用 nearest-rank 给出 p50、p95、p99（毫秒），不清空操作系统缓存。样本较少时尾数等于最大值，不能推算生产 SLA。RSS 为服务进程测量点的常驻集，非峰值。正文、库、索引磁盘占用均不代表模型账单。

必须保持原始记录、脱敏字符偏移、分页和总数、分类标签、项目和来源限制、隐藏/恢复与临时轮次开关。项目 A 中 TQ-4317、端口被占用、不能回滚应命中 msg0-0 或 msg0-1；B 独有标识和不存在的编号在 A 必须返回零条。图谱比较端点、类型、权重、语义证据，不能把数组序号当作边身份。模型授权项目、失败和无价值结果分开验证。

## 本次复测

同一台云端 Linux，rustc 和 cargo 1.101.0，Bun 1.5.0，Python 3.12.16。原版和新版都用仓库 release 配置。没有读入个人数据。浏览器为 Chromium，模型为回环 mock。

~~~sh
# 用同一份新脚本测两个已编译的服务，OLD 指向 d8131cc 二进制
LARGE_GRAPH=1 python3 tests/perf.py "$OLD" 100 500 1000 1500 10000 100000 1000000
WAIT_INDEX=1 LARGE_GRAPH=1 python3 tests/perf.py target/release/linklink 100 500 1000 1500 10000 100000 1000000
python3 tests/index_restart.py target/release/linklink
LINKLINK_BIN=target/release/linklink python3 tests/rem_empty.py --failure
cargo run --release --locked --example dense_probe
(cd web && bun run tsc --noEmit --jsx react-jsx --target ES2022 --module ESNext --moduleResolution bundler --allowSyntheticDefaultImports --skipLibCheck --lib ES2022,DOM,DOM.Iterable --types vite/client src/main.tsx)
~~~

WAIT_INDEX 仅用于新版，首次请求返回后等待 SQLite 水位提交再测 warm，轮询约 20 毫秒一次。M4 同步版数据在 m4.jsonl、million-new.jsonl，最终版在 new.jsonl、million-final.jsonl。旧版小规模、万条图、十万和百万消息依次取 edits-old、large-old、baseline、million-old。云机有调度噪声，部分验证与编译重叠。每项是单批合成工作负载，首查未清系统页缓存，CLI 另做三轮交替测试。保留全部原始测量。见 RESULTS.md。

## 行为和回滚

- M0 用包含 3 个来源的同一组笔记复现有效空对象的重复调用。M1 在 redb 事务中预留次数并按规范化 REM 证据、项目、修订、提供方指纹和 prompt 版本保存结果。Deep 证据对保留方向。Light 仍以分类和作业记录为准。只对合法空对象写负缓存。模型调用前后检查授权和版本，失败共享退避，超限进入冷却。中断在远端接收与本地提交之间时，预留的调用不会退费，90 秒租约后可能再次请求。没有跨服务恰好一次保证。缓存键无明文提示和凭证，旧决策暂未定期回收。状态详情按事务版本失效，进度和授权每次读取，首查与响应体仍可能很大。
- M2 保留 redb 权威记录。写事务内按来源、角色、外部标识去重，无标识保留邻近重复判断。增量日志按会话或记忆记录，保留 65536 条。FTS5 contentless 索引使用脱敏后文本的字符片段、概念和 Jieba 词元，候选取回后核对原始快照，重新计算有效分类、隐藏、来源、项目与偏移。归纳引用按实时有效证据补入。单字符、复杂 Unicode、向量查询和不可用的索引使用完整扫描。改变长会话需重新索引该会话。索引可能包含可推断内容的词片及标识，应与原库同级保护。
- M3 用共享会话、标签、替代指针、概念和低频词倒排选对，高频残差用柯西不等式保守剪枝。向量覆盖的节点保留精确比较。保留全范围 DF、双端度数、mutual top-K 和推断证据。每库缓存至多四个查询范围的不可变图和邻接，记忆及提案变更统一失效。单次编辑仍会重算范围图，高密度冷路径仍可能平方增长。
- M4 保留原有授权开关和结果字段。记忆用 BM25 加短语与概念，历史用原证据分层，归纳沿有效证据加入历史。向量可用时在各入口合并独立前 64 位，RRF 常量 60，基于同文和同来源做二值 MMR 降权，保留总数。字面命中优先，绝不把去重降权当作删除。未对所有历史消息另算逐条 BM25，两个入口仍分别分页。可选 since_ms 包含起点，before_ms 不含终点。消息用创建时间，记忆及会话用更新时间，归纳用生成时间。保留原文位置和引用。
- 记忆向量新写入采用 LLV2 小端 f32，旧 JSON 可读。历史仍需 LINKLINK_HISTORY_LOCAL_URL 指定字面回环地址并匹配服务配置，LINKLINK_HISTORY_LOCAL_PROJECT 精确指定项目，另设 LINKLINK_HISTORY_PERSIST=1 才落盘。仅覆盖最近 2048 个脱敏分块。MCP 查询向量仍需主机设置 LINKLINK_HISTORY_EMBED_QUERIES=1。关闭授权后不会加载为可检索历史，已保存的缓存没有安全擦除保证。未使用外部模型验证。
- M5 首次 HTTP 历史检索后台建立索引，期间回退扫描。设置 LINKLINK_DISABLE_FTS=1 后重启即可禁用。停服后可移走 data.redb.search-v1.sqlite 及同名 SQLite 辅助文件重建，不要移除 data.redb。损坏时扫描兜底。老版本写入不会维护新日志或去重表，跨版本写入应使用升级前单独备份的 redb。完整回滚在停服时连同数据一起恢复原快照，期间新增数据另行备份。不要让两个版本共用一个活动数据库。

## 验证边界

cargo test --locked 通过 83 个单元测试及 2 个集成测试。覆盖 Codex 旧格式、父前缀排他边界、缺父恢复、改写、追加重导、默认模型关闭、整理、MCP 和 HTTP。浏览器脚本检查主题、隐藏恢复、设置、窄屏及图谱。index_restart.py 在未提交水位时强制结束进程，重建、重启复用和关闭索引的 13 组完整 JSON 一致。含中英文同义、工单标识、时间窗口、分类、分页、跨项目隔离及无结果查询。REM 测试覆盖模型切换、证据新增与失败后强制结束再启动。未做真实模型质量评价、断电物理损坏、Windows 或 macOS 实机验证。

恢复方式为在包含 d8131ccf0a5dde8a731a1aa8b377fd69ccda1b3d 的独立克隆内先验证压缩包内 sha256 清单，再执行下列命令。各阶段为从同一基线起的累计包，不要依次叠加补丁。

~~~sh
sha256sum -c M5.sha256
git bundle verify M5.bundle
git fetch ./M5.bundle refs/heads/perf/memory-retrieval:refs/heads/review-memory
git switch review-memory
~~~
