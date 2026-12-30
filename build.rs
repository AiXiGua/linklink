fn main() {
    println!("cargo:rerun-if-changed=assets/linklink.ico");
    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed=web/dist");
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let ver = env!("CARGO_PKG_VERSION");
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/linklink.ico");
        res.set("ProductName", "连连看");
        res.set("FileDescription", "连连看");
        res.set("FileVersion", ver);
        res.set("ProductVersion", ver);
        res.set("OriginalFilename", &format!("linklink-v{ver}.exe"));
        res.set("InternalName", "linklink");
        if let Err(e) = res.compile() {
            println!("cargo:warning=failed to embed Windows icon resource: {e}");
        }
    }
}
