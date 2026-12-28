// Subq Todo desktop shell.
// All application logic lives in the shared vanilla-JS frontend so the PWA
// and native desktop app behave identically and stay local-first.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Subq Todo");
}
