//! #205: プロンプト候補のカテゴリ再分類 CLI。
//!
//! アプリ（ウィンドウ）を起動せずに、既存の候補を [分類器](works_browser_lib::promptlab::category)
//! で分類し直す。**role だけ** を更新し、本文は変えない。2 回実行しても結果は同じ。
//!
//! ```text
//! cargo run --bin reclassify_units
//! cargo run --bin reclassify_units -- --db <index.db> --json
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
use works_browser_lib::promptlab::category;

#[derive(Serialize)]
struct JsonOutput {
    db: String,
    total: u64,
    updated: u64,
    unchanged: u64,
    categories: std::collections::BTreeMap<String, u64>,
    samples: std::collections::BTreeMap<String, Vec<String>>,
}

struct Args {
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
            eprintln!("再分類に失敗しました: {message}");
            ExitCode::FAILURE
        }
    }
}

const USAGE: &str = "\
使い方: reclassify_units [--db <index.db>] [--json]

  --db <path>     対象の索引 DB（省略時は WORKS_BROWSER_DB / アプリの既定）
  --json          結果を JSON で出す
  -h, --help      この使い方を出す";

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Option<Args>, String> {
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
                return Err(format!("知らない引数です: {other}"));
            }
        }
    }

    Ok(Some(Args { db, json }))
}

fn run(args: &Args) -> Result<(), String> {
    let db_path = args.db.clone().unwrap_or_else(db::default_db_path);
    let conn = db::open(&db_path).map_err(|error| format!("索引 DB を開けません: {error}"))?;
    let summary = category::reclassify_units(&conn)?;

    if args.json {
        let output = JsonOutput {
            db: db::display_path(&db_path),
            total: summary.total,
            updated: summary.updated,
            unchanged: summary.unchanged,
            categories: summary.categories,
            samples: summary.samples,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&output).map_err(|error| error.to_string())?
        );
    } else {
        println!(
            "対象 {} 件 / 更新 {} 件 / 変更なし {} 件",
            summary.total, summary.updated, summary.unchanged
        );
        for (category, count) in &summary.categories {
            println!("  {category}: {count}");
            if let Some(examples) = summary.samples.get(category) {
                for example in examples {
                    println!("    - {example}");
                }
            }
        }
        println!("DB: {}", db::display_path(&db_path));
    }
    Ok(())
}
