//! #193: プロンプト候補の一括インポート CLI。
//!
//! アプリ（ウィンドウ）を起動せずに、JSON を候補ライブラリへ取り込む。
//!
//! ```text
//! cargo run --bin import_units -- <path.json>
//! cargo run --bin import_units -- <path.json> --db <index.db> --json
//! ```
//!
//! DB は次の順で決める:
//! 1. `--db <path>`
//! 2. 環境変数 `WORKS_BROWSER_DB`
//! 3. アプリと同じ既定（`db::default_db_path()`）
//!
//! 終了コード: 0 = 成功、1 = 読み込み / 保存の失敗、2 = 引数の誤り。

use std::path::PathBuf;
use std::process::ExitCode;

use serde::Serialize;
use works_browser_lib::index::db;
use works_browser_lib::promptlab::importer;

#[derive(Serialize)]
struct JsonOutput {
    db: String,
    added: u64,
    skipped: u64,
    failed: u64,
}

struct Args {
    path: PathBuf,
    db: Option<PathBuf>,
    json: bool,
}

fn main() -> ExitCode {
    let args = match parse_args(std::env::args().skip(1)) {
        Ok(Some(args)) => args,
        Ok(None) => return ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };

    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("インポートに失敗しました: {message}");
            ExitCode::FAILURE
        }
    }
}

const USAGE: &str = "\
使い方: import_units <path.json> [--db <index.db>] [--json]

  <path.json>     取り込む JSON（{version, units: [...]}）
  --db <path>     保存先の索引 DB（省略時は WORKS_BROWSER_DB / アプリの既定）
  --json          結果を JSON で出す
  -h, --help      この使い方を出す";

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Option<Args>, String> {
    let mut path: Option<PathBuf> = None;
    let mut db: Option<PathBuf> = None;
    let mut json = false;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(None);
            }
            "--json" => json = true,
            "--db" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--db の後に DB のパスを指定してください".to_string())?;
                db = Some(PathBuf::from(value));
            }
            other if other.starts_with('-') => {
                return Err(format!("知らないオプションです: {other}"));
            }
            other => {
                if path.replace(PathBuf::from(other)).is_some() {
                    return Err("取り込む JSON は 1 つだけ指定してください".to_string());
                }
            }
        }
    }

    let path = path.ok_or_else(|| "取り込む JSON のパスを指定してください".to_string())?;
    Ok(Some(Args { path, db, json }))
}

fn run(args: &Args) -> Result<(), String> {
    let db_path = args.db.clone().unwrap_or_else(db::default_db_path);
    let conn = db::open(&db_path).map_err(|error| format!("索引 DB を開けません: {error}"))?;
    let outcome = importer::import_file(&conn, &args.path)?;
    let summary = outcome.summary;

    for error in &outcome.errors {
        eprintln!("{error}");
    }

    if args.json {
        let output = JsonOutput {
            db: db::display_path(&db_path),
            added: summary.added,
            skipped: summary.skipped,
            failed: summary.failed,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&output).map_err(|error| error.to_string())?
        );
    } else {
        println!(
            "追加 {} 件 / スキップ {} 件 / 失敗 {} 件",
            summary.added, summary.skipped, summary.failed
        );
        println!("DB: {}", db::display_path(&db_path));
    }
    Ok(())
}
