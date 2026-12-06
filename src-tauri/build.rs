use std::{env, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_swift_speech();
    }
    tauri_build::build()
}

/// Compile swift/Speech.swift into a static library and link the Speech framework.
fn build_swift_speech() {
    println!("cargo:rerun-if-changed=swift/Speech.swift");
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        other => other,
    }
    .to_string();
    let target = format!("{arch}-apple-macos12.0");
    let lib = out.join("libpte_speech.a");
    let status = Command::new("xcrun")
        .args(["swiftc", "-emit-library", "-static", "-parse-as-library", "-swift-version", "5", "-O",
               "-module-name", "PteSpeech", "-target", &target, "-o"])
        .arg(&lib)
        .arg("swift/Speech.swift")
        .status()
        .expect("failed to run swiftc (install Xcode Command Line Tools)");
    assert!(status.success(), "swiftc failed");

    // Swift runtime: system copy in /usr/lib/swift, compatibility shims from the toolchain.
    let info = Command::new("xcrun").args(["swiftc", "-print-target-info", "-target", &target]).output().unwrap();
    let info: serde_json::Value = serde_json::from_slice(&info.stdout).unwrap();
    for p in info["paths"]["runtimeLibraryPaths"].as_array().unwrap() {
        println!("cargo:rustc-link-search=native={}", p.as_str().unwrap());
    }
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=pte_speech");
    println!("cargo:rustc-link-lib=framework=Speech");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}
