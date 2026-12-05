//! プロンプト工房の解析（#117）。
//!
//! いまはプロンプト文字列を文単位のチャンクに分け、ロールを推定する処理だけを持つ。
//! UI から使うときは [`chunk::chunk_prompt`] を呼ぶ。

pub mod category;
pub mod chunk;
pub mod clipmeta;
pub mod history;
pub mod importer;
pub mod library;
pub mod media;
pub mod takes;

pub use category::{classify, reclassify_units, Category, ReclassifySummary};
pub use chunk::{chunk_prompt, role_of, Chunk, Role};
pub use takes::TakeStatus;
