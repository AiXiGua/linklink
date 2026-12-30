use regex::Regex;
use std::sync::OnceLock;

struct Patterns {
    private_tag: Regex,
    pem_block: Regex,
    bearer: Regex,
    openai_key: Regex,
    github_token: Regex,
    aws_key: Regex,
    kv_secret: Regex,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| Patterns {
        private_tag: Regex::new(r"(?is)<private>.*?</private>").unwrap(),
        pem_block: Regex::new(r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----").unwrap(),
        bearer: Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b").unwrap(),
        openai_key: Regex::new(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b").unwrap(),
        github_token: Regex::new(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b").unwrap(),
        aws_key: Regex::new(r"\bAKIA[0-9A-Z]{16}\b").unwrap(),
        kv_secret: Regex::new(r#"(?i)\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|password|passwd|client[_-]?secret)\s*[:=]\s*['"]?([A-Za-z0-9._~+/!@#$%^&*()-]{8,})['"]?"#).unwrap(),
    })
}

pub fn redact(input: &str) -> String {
    let p = patterns();
    let s = p.private_tag.replace_all(input, "[已隐藏隐私内容]");
    let s = p.pem_block.replace_all(&s, "[REDACTED_PRIVATE_KEY]");
    let s = p.bearer.replace_all(&s, "Bearer [REDACTED]");
    let s = p.openai_key.replace_all(&s, "[REDACTED_API_KEY]");
    let s = p.github_token.replace_all(&s, "[REDACTED_GITHUB_TOKEN]");
    let s = p.aws_key.replace_all(&s, "[REDACTED_AWS_KEY]");
    let s = p.kv_secret.replace_all(&s, "$1=[REDACTED]");
    s.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_private_blocks_and_secrets() {
        let raw = "配置 api_key=supersecret123456 还有 <private>银行卡号 6222</private> 和 sk-abcdefghijklmnopqrstuvwxyz1234";
        let cleaned = redact(raw);
        assert!(!cleaned.contains("supersecret123456"), "got: {cleaned}");
        assert!(!cleaned.contains("6222"), "got: {cleaned}");
        assert!(!cleaned.contains("sk-abcdefgh"), "got: {cleaned}");
        assert!(cleaned.contains("[已隐藏隐私内容]"));
        assert!(cleaned.contains("[REDACTED]"));
        assert!(cleaned.contains("[REDACTED_API_KEY]"));
    }

    #[test]
    fn preserves_normal_chinese_and_code() {
        let raw = "使用 redb 作为唯一事实源，路径在 src/store.rs 的 UserConfig::load。";
        assert_eq!(redact(raw), raw);
    }
}
