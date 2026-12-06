mod speech;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            speech::speech_status,
            speech::speech_prepare,
            speech::speech_transcribe,
            speech::asr_selftest_input,
            speech::asr_selftest_report
        ])
        .run(tauri::generate_context!())
        .expect("error while running PTE Sprint");
}
