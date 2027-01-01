//! Embeds the Windows resources in folio.exe: the app icon (assets/folio.ico) and the version
//! information Explorer and Task Manager show, so Start, the tray and notifications show "Folio"
//! with its mark. The application manifest (per-monitor DPI awareness, Common Controls 6,
//! asInvoker, Windows 10 and later) is gpui's: gpui_platform embeds it in every Windows build.

fn main() {
    println!("cargo:rerun-if-changed=assets/folio.ico");
    println!("cargo:rerun-if-changed=build.rs");
    // The target, not the host: this runs on Linux for cross builds too.
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    // `captures`: the capture feature where it draws (Windows, and Linux, where it's all the box
    // builds for); `search_box`: wherever the box builds, the app's platforms and those.
    println!("cargo::rustc-check-cfg=cfg(captures)");
    println!("cargo::rustc-check-cfg=cfg(search_box)");
    let captures = std::env::var_os("CARGO_FEATURE_CAPTURE").is_some() && (os == "windows" || os == "linux");
    if captures {
        println!("cargo::rustc-cfg=captures");
    }
    if captures || os == "windows" || os == "macos" {
        println!("cargo::rustc-cfg=search_box");
    }
    if os != "windows" {
        return;
    }
    let dir = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let asset = |name: &str| std::path::absolute(dir.join("assets").join(name)).unwrap().display().to_string().replace('\\', "/");
    let version = std::env::var("CARGO_PKG_VERSION").unwrap();
    let numbers: Vec<u32> = version.split(['.', '-']).take(3).map(|n| n.parse().unwrap_or(0)).collect();
    let (major, minor, patch) = (numbers[0], numbers.get(1).copied().unwrap_or(0), numbers.get(2).copied().unwrap_or(0));
    // Forward slashes: the resource compiler reads backslashes as escapes.
    let rc = format!(
        r#"1 ICON "{ico}"
1 VERSIONINFO
FILEVERSION {major},{minor},{patch},0
PRODUCTVERSION {major},{minor},{patch},0
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904b0"
    BEGIN
      VALUE "FileDescription", "Folio"
      VALUE "FileVersion", "{version}"
      VALUE "OriginalFilename", "folio.exe"
      VALUE "ProductName", "Folio"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
        ico = asset("folio.ico"),
    );
    let path = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("folio.rc");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(rc.as_str()) {
        std::fs::write(&path, rc).unwrap();
    }
    embed_resource::compile(&path, embed_resource::NONE).manifest_optional().unwrap();
}
