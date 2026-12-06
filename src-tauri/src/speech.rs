//! Tauri commands wrapping the Swift on-device speech recognizer.
use serde_json::Value;

#[cfg(target_os = "macos")]
mod ffi {
    use std::ffi::{c_char, CStr, CString};
    extern "C" {
        fn pte_speech_status(locale: *const c_char) -> *mut c_char;
        fn pte_speech_prepare(locale: *const c_char) -> *mut c_char;
        fn pte_speech_transcribe(path: *const c_char, locale: *const c_char) -> *mut c_char;
        fn pte_speech_free(p: *mut c_char);
    }
    unsafe fn take(p: *mut c_char) -> String {
        if p.is_null() {
            return "{\"error\":\"null\"}".into();
        }
        let s = CStr::from_ptr(p).to_string_lossy().into_owned();
        pte_speech_free(p);
        s
    }
    pub fn status(locale: &str) -> String {
        let l = CString::new(locale).unwrap();
        unsafe { take(pte_speech_status(l.as_ptr())) }
    }
    pub fn prepare(locale: &str) -> String {
        let l = CString::new(locale).unwrap();
        unsafe { take(pte_speech_prepare(l.as_ptr())) }
    }
    pub fn transcribe(path: &str, locale: &str) -> String {
        let p = CString::new(path).unwrap();
        let l = CString::new(locale).unwrap();
        unsafe { take(pte_speech_transcribe(p.as_ptr(), l.as_ptr())) }
    }
}

#[cfg(not(target_os = "macos"))]
mod ffi {
    const NA: &str = "{\"available\":false,\"authorization\":\"unknown\",\"onDevice\":false,\"error\":\"unsupported_platform\"}";
    pub fn status(_: &str) -> String { NA.into() }
    pub fn prepare(_: &str) -> String { NA.into() }
    pub fn transcribe(_: &str, _: &str) -> String { NA.into() }
}

fn parse(s: String) -> Result<Value, String> {
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn speech_status(locale: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || parse(ffi::status(&locale)))
        .await
        .map_err(|e| e.to_string())?
}

/// macOS 26+: downloads the on-device model. macOS 12–15: requests Speech authorization.
#[tauri::command]
pub async fn speech_prepare(locale: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || parse(ffi::prepare(&locale)))
        .await
        .map_err(|e| e.to_string())?
}

/// Body: raw WAV bytes. Header `x-locale` selects the recognizer locale (default en-US).
/// The file is written to a private temp path and removed after recognition.
#[tauri::command]
pub async fn speech_transcribe(request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw audio body".into());
    };
    let locale = request
        .headers()
        .get("x-locale")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("en-US")
        .to_string();
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::env::temp_dir().join(format!(
            "pte-sprint-asr-{}-{}.wav",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
        let out = ffi::transcribe(path.to_str().unwrap(), &locale);
        let _ = std::fs::remove_file(&path);
        parse(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Self-test hook: only active when PTE_ASR_SELFTEST=<wav path> is set at launch.
/// Returns [wav bytes, question id] or null.
#[tauri::command]
pub fn asr_selftest_input() -> Option<(Vec<u8>, String)> {
    let path = std::env::var("PTE_ASR_SELFTEST").ok()?;
    let qid = std::env::var("PTE_ASR_SELFTEST_Q").unwrap_or_else(|_| "rs-001".into());
    std::fs::read(path).ok().map(|b| (b, qid))
}

#[tauri::command]
pub fn asr_selftest_report(report: Value, app: tauri::AppHandle) {
    if let Ok(out) = std::env::var("PTE_ASR_SELFTEST_OUT") {
        let _ = std::fs::write(out, serde_json::to_string_pretty(&report).unwrap_or_default());
    }
    app.exit(0);
}
