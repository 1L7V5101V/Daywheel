fn main() {
    println!("cargo:rerun-if-env-changed=DAYWHEEL_DEFAULT_SERVER_URL");
    tauri_build::build();
}
