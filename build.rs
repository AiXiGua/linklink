fn main() {
    println!("cargo:rerun-if-changed=assets/linklink.ico");
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/linklink.ico");
        res.set("ProductName", "连连看 linklink");
        res.set("FileDescription", "连连看 (linklink) - 本地 Agent 记忆图谱");
        res.set("OriginalFilename", "linklink.exe");
        if let Err(e) = res.compile() {
            println!("cargo:warning=failed to embed Windows icon resource: {e}");
        }
    }
}
