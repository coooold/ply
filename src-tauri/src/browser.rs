use std::process::Command;

pub fn open(url: &str) -> Result<(), String> {
    launch(url).map_err(|error| format!("无法使用默认浏览器打开：{error}"))
}

#[cfg(not(windows))]
fn run(command: &mut Command) -> Result<String, String> {
    let output = command.output().map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    String::from_utf8(output.stdout).map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn launch(url: &str) -> Result<(), String> {
    // Resolve the HTTPS handler, not the application associated with .html files.
    let app = run(Command::new("/usr/bin/osascript").args([
        "-l",
        "JavaScript",
        "-e",
        r#"ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://localhost/")).path)"#,
    ]))?;
    run(Command::new("/usr/bin/open").args(["-a", app.trim(), "--", url])).map(drop)
}

#[cfg(windows)]
fn launch(url: &str) -> Result<(), String> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr};
    use windows_sys::{
        core::w,
        Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE},
    };

    let mut length = 0;
    // Passing a null output buffer asks Windows how much space to allocate.
    unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_EXECUTABLE,
            w!("https"),
            ptr::null(),
            ptr::null_mut(),
            &mut length,
        );
    }
    if length == 0 {
        return Err("未找到 HTTPS 默认浏览器".into());
    }
    let mut executable = vec![0; length as usize];
    let result = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_EXECUTABLE,
            w!("https"),
            ptr::null(),
            executable.as_mut_ptr(),
            &mut length,
        )
    };
    if result != 0 || length < 2 {
        return Err("无法读取 HTTPS 默认浏览器".into());
    }
    Command::new(OsString::from_wide(&executable[..length as usize - 1]))
        .arg(url)
        .spawn()
        .map(drop)
        .map_err(|error| error.to_string())
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn launch(url: &str) -> Result<(), String> {
    let app = run(Command::new("xdg-settings").args(["get", "default-web-browser"]))?;
    run(Command::new("gtk-launch").args(["--", app.trim(), url])).map(drop)
}
