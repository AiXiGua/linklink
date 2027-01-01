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
