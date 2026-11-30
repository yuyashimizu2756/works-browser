//! #78: Tauri 設定のセキュリティ回帰テスト（CSP / assetProtocol）。
//!
//! CSP と assetProtocol の最終確認はビルド後のアプリでしかできないが、
//! 設定が危険な状態（CSP 無効・スコープ過大）へ戻っていないことはここで担保する。

use serde_json::Value;

fn config() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{} を読めません: {error}", path.display()));
    serde_json::from_str(&text).expect("tauri.conf.json は JSON")
}

/// `name` で始まるディレクティブを返す。
fn directive<'a>(directives: &[&'a str], name: &str) -> Option<&'a str> {
    directives.iter().copied().find(|line| {
        line.split_whitespace()
            .next()
            .is_some_and(|head| head == name)
    })
}

#[test]
fn csp_is_enabled_without_dangerous_script_directives() {
    let security = &config()["app"]["security"];
    let csp = security["csp"]
        .as_str()
        .expect("csp は null ではなくポリシー文字列にすること");

    let directives: Vec<&str> = csp
        .split(';')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();

    let script = directive(&directives, "script-src").expect("script-src が必要");
    assert!(
        !script.contains("'unsafe-inline'"),
        "script-src に unsafe-inline を入れない: {script}"
    );
    assert!(
        !script.contains("'unsafe-eval'"),
        "script-src に unsafe-eval を入れない: {script}"
    );

    let style = directive(&directives, "style-src").expect("style-src が必要");
    assert!(
        style.contains("'unsafe-inline'"),
        "React / Radix の inline style に style-src 'unsafe-inline' が必要: {style}"
    );

    let default = directive(&directives, "default-src").expect("default-src が必要");
    assert!(
        default.contains("'self'"),
        "default-src に 'self' が必要: {default}"
    );
}

#[test]
fn csp_allows_the_media_schemes_the_app_uses() {
    let security = &config()["app"]["security"];
    let csp = security["csp"].as_str().expect("csp は文字列");
    let directives: Vec<&str> = csp
        .split(';')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();

    for (name, required) in [
        ("img-src", "asset:"),
        ("img-src", "http://asset.localhost"),
        ("img-src", "wbm:"),
        ("img-src", "http://wbm.localhost"),
        ("media-src", "http://wbm.localhost"),
        ("connect-src", "ipc:"),
        ("connect-src", "http://ipc.localhost"),
    ] {
        let value = directive(&directives, name).unwrap_or_else(|| panic!("{name} が必要"));
        assert!(
            value.split_whitespace().any(|token| token == required),
            "{name} に {required} が必要: {value}"
        );
    }
}

#[test]
fn main_window_allows_html5_drag_and_drop() {
    let config = config();
    let windows = config["app"]["windows"]
        .as_array()
        .expect("app.windows は配列");
    let main = windows
        .iter()
        .find(|window| window["label"] == "main")
        .expect("label=main のウィンドウが必要");
    assert_eq!(
        main["dragDropEnabled"],
        Value::Bool(false),
        "Windows で HTML5 D&D を有効にするには dragDropEnabled=false が必要"
    );
}

#[test]
fn asset_protocol_scope_is_limited_to_thumbnails() {
    let config = config();
    let scope = config["app"]["security"]["assetProtocol"]["scope"]
        .as_array()
        .expect("assetProtocol.scope は配列");
    let entries: Vec<&str> = scope.iter().filter_map(Value::as_str).collect();

    assert_eq!(
        entries,
        [
            "$APPLOCALDATA/works-browser/thumbs/**",
            "$LOCALAPPDATA/works-browser/thumbs/**",
        ],
        "サムネイル用の 2 行だけを許可する"
    );
    assert!(
        !entries.contains(&"$APPLOCALDATA/works-browser/**"),
        "config.json / index.db を含むアプリデータ全体を許可しない"
    );
    assert!(
        entries.iter().all(|entry| entry.contains("/thumbs/")),
        "thumbs 以外のパスを scope に入れない: {entries:?}"
    );
}
