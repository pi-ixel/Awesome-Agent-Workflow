fn main() {
    let root = std::path::PathBuf::from(std::env::var_os("SHERPA_ROOT").unwrap());
    cc::Build::new()
        .include(root.join("include"))
        .file("config.c")
        .compile("setup");
    println!(
        "cargo:rustc-link-search=native={}",
        root.join("lib").display()
    );
    println!("cargo:rustc-link-lib=sherpa-onnx-c-api");
    println!("cargo:rerun-if-changed=config.c");
}
