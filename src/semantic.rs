//! Offline, binary concept vectors. Only specific problem phrases are features.
//! Never interpret a shared topic as an assertion, identity or direction.
use crate::model::{Memory, MemoryStatus};
use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

pub const TOP_K: usize = 3;
const MIN_SIM: f64 = 0.65;
const PATTERNS: &[(&str, &str)] = &[
    (
        "端口冲突",
        r"端口.{0,6}(?:被占用|已占用|冲突|占用)|address already in use|port.{0,7}already in use|eaddrinuse|10048 错误",
    ),
    (
        "内存耗尽",
        r"内存(?:不足|耗尽|不够用)|爆内存|out of memory|heap limit exceeded|oom(?:killed)?",
    ),
    (
        "内存泄漏",
        r"内存泄[漏露]|内存持续增长|memory leak(?:s)?|unbounded memory growth",
    ),
    (
        "构建挂起",
        r"(?:构建|编译|打包|cargo build).{0,8}(?:卡住|卡死|挂起|无响应)|(?:build|compilation|compiler) (?:hangs?|stalls?|freezes?|stuck)|stuck (?:on|during) build",
    ),
    (
        "连接超时",
        r"(?:建立连接|连接|联网).{0,5}超时|connect(?:ion)? (?:timeout|timed out)|etimedout",
    ),
    (
        "连接被拒",
        r"拒绝连接|连接被拒|connection refused|econnrefused",
    ),
    ("连接重置", r"连接.{0,5}重置|connection reset|econnreset"),
    (
        "证书过期",
        r"证书.{0,4}过期|expired certificate|certificate (?:has )?expired",
    ),
    (
        "登录失效",
        r"(?:登录态|登录状态|令牌|token|会话).{0,5}(?:过期|失效)|(?:token|session) (?:has )?expired|expired (?:token|session)",
    ),
    (
        "限流",
        r"请求过于频繁|请求太多|触发限流|too many requests|rate limit(?:ed| exceeded|ing)?|http 429",
    ),
    (
        "权限不足",
        r"权限不足|没有访问权限|拒绝访问|禁止访问|permission denied|access denied|eacces",
    ),
    (
        "磁盘已满",
        r"磁盘.{0,4}(?:已满|空间不足)|硬盘满了|no space left on device|disk full|enospc",
    ),
    (
        "数据库锁定",
        r"(?:数据库|sqlite).{0,5}(?:被锁|锁定|锁冲突)|database is locked|sqlite_busy",
    ),
    (
        "静态链接运行库",
        r"\+crt-static|静态链接(?:运行库|crt)|静态(?:编译|链接).{0,4}运行时|static(?:ally linked)? (?:crt|runtime)",
    ),
    (
        "浅色界面",
        r"浅色.{0,4}(?:主题|背景|模式|界面)|亮色主题|light (?:theme|mode)",
    ),
    (
        "原子写入",
        r"原子(?:写入|替换| rename)|atomic (?:write|rename|replace)|写临时文件再重命名",
    ),
    (
        "字符截断",
        r"(?:多字节|utf-8).{0,8}截断|跨块乱码|split utf-8 sequence|truncated multibyte",
    ),
    ("死锁", r"死锁|deadlocks?|circular wait|循环等待"),
    (
        "竞态条件",
        r"竞态条件|竞争条件|race conditions?|数据竞争|data race",
    ),
    (
        "空指针",
        r"空指针|空引用|对象引用未设置|null pointer|null reference|nullpointerexception",
    ),
    (
        "栈溢出",
        r"栈溢出|调用栈过深|maximum call stack size exceeded|stackoverflowerror|stack overflow error",
    ),
    (
        "依赖冲突",
        r"依赖.{0,6}(?:冲突|不兼容)|dependency conflict|conflicting dependencies|unable to resolve dependency tree",
    ),
    (
        "重复提交",
        r"重复提交|重复请求|重复下单|duplicate (?:request|submission|order)s?",
    ),
    (
        "指数退避",
        r"指数(?:级)?(?:退避|回退)|重试间隔翻倍|exponential backoff|doubling retry delay",
    ),
    ("缓存穿透", r"缓存穿透|cache penetration"),
    (
        "缓存击穿",
        r"缓存击穿|缓存惊群|cache stampede|thundering herd",
    ),
    (
        "跨域限制",
        r"跨域.{0,5}(?:报错|限制|被拒|失败)|cors (?:error|policy)|blocked by cors|跨源请求被阻止",
    ),
    (
        "域名解析失败",
        r"(?:域名|dns).{0,4}解析失败|could not resolve host|name resolution failed|enotfound",
    ),
];
static RULES: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| {
    PATTERNS
        .iter()
        .map(|&(name, pattern)| (name, Regex::new(&format!("(?i:{pattern})")).unwrap()))
        .collect()
});

#[derive(Clone, Debug, Default)]
pub struct Concepts(Vec<(usize, String)>);

#[derive(Clone, Debug, Serialize)]
pub struct Match {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relation: Option<crate::vectors::Relation>,
    pub concept: &'static str,
    pub evidence: [String; 2],
    pub similarity: f64,
    pub status: &'static str,
    pub direction: &'static str,
    pub version: &'static str,
}

impl Concepts {
    pub(crate) fn ids(&self)->impl Iterator<Item=usize> + '_ {self.0.iter().map(|p|p.0)}
    pub fn memory(m: &Memory) -> Self {
        if m.status != MemoryStatus::Active {
            return Self::default();
        }
        // A quoted example query in a note about search is not its subject.
        static EXAMPLE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r#"(?i)[“"][^”"\n]{1,120}[”"]\s*(?:这类|这样的|等示例|作为示例)|(?:示例|例如|example:)\s*[“"][^”"\n]{1,120}[”"]"#).unwrap()
        });
        let body = EXAMPLE.replace_all(&m.content, "\n");
        Self::parse(&format!("{}\n{}", m.title, body))
    }
    pub fn parse(text: &str) -> Self {
        let mut hits = Vec::new();
        for (i, (_, re)) in RULES.iter().enumerate() {
            // ASCII boundaries without excluding mixed-language phrases such as 遇到OOM.
            if let Some(hit) = re.find_iter(text).find(|hit| {
                let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
                let s = hit.as_str();
                !(s.starts_with(word) && text[..hit.start()].ends_with(word)
                    || s.ends_with(word) && text[hit.end()..].starts_with(word))
            }) {
                hits.push((i, hit.as_str().to_owned()))
            }
        }
        Self(hits)
    }
    pub fn similarity(&self, other: &Self) -> Option<f64> {
        let shared = self
            .0
            .iter()
            .filter(|(i, _)| other.0.iter().any(|(j, _)| i == j))
            .count();
        if shared == 0 {
            return None;
        }
        let score = shared as f64 / ((self.0.len() * other.0.len()) as f64).sqrt();
        (score >= MIN_SIM).then_some(score)
    }

    pub fn compare(&self, other: &Self) -> Option<Match> {
        let similarity = self.similarity(other)?;
        let mut common = self.0.iter().filter_map(|(i, a)| {
            other
                .0
                .iter()
                .find(|(j, _)| i == j)
                .map(|(_, b)| (*i, a, b))
        });
        let (i, a, b) = common.next()?;
        Some(Match {
            relation: None,
            concept: RULES[i].0,
            evidence: [a.clone(), b.clone()],
            similarity,
            status: "inferred",
            direction: "undirected",
            version: "tech-v1",
        })
    }
}
