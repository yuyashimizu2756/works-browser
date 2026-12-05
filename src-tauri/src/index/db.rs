//! SQLite 索引（接続・マイグレーション・問い合わせ）。
//!
//! スキーマは `docs/scan-design.md` の 4 章が正。バージョンは `meta` テーブルの
//! `version` キーで管理し、`SCHEMA_VERSION` を上げたときに差分マイグレーションを足す。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::{IndexError, Result};

/// 現在のスキーマバージョン（`meta.version` に入る値）。
pub const SCHEMA_VERSION: i64 = 20;

/// 作品分割に指定できる最大の深さ。
pub const MAX_DEPTH: i64 = 8;

/// 初期スキーマ。ここを変更したら `SCHEMA_VERSION` を上げ、`migrate` に差分を足す。
const SCHEMA_V1: &str = r#"
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE roots (
  id           INTEGER PRIMARY KEY,
  path         TEXT NOT NULL UNIQUE,   -- 表示・設定用
  real_path    TEXT NOT NULL,          -- 正規化後（junction 解決済み）
  label        TEXT NOT NULL,
  depth        INTEGER NOT NULL DEFAULT 1,
  enabled      INTEGER NOT NULL DEFAULT 1,
  duplicate_of INTEGER REFERENCES roots(id),
  created_at   INTEGER NOT NULL
);

CREATE TABLE works (
  id            INTEGER PRIMARY KEY,
  root_id       INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  rel_path      TEXT NOT NULL,
  title         TEXT NOT NULL,
  kind          TEXT NOT NULL,         -- 'video' | 'image' | 'mixed'
  cover_file_id INTEGER,
  file_count    INTEGER NOT NULL DEFAULT 0,
  total_bytes   INTEGER NOT NULL DEFAULT 0,
  mtime         INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (root_id, rel_path)
);

CREATE TABLE files (
  id            INTEGER PRIMARY KEY,
  work_id       INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  rel_path      TEXT NOT NULL,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,         -- 'video' | 'image'
  bytes         INTEGER NOT NULL,
  width         INTEGER,
  height        INTEGER,
  duration_ms   INTEGER,
  mtime         INTEGER NOT NULL,
  volume_serial INTEGER,
  file_index    INTEGER,
  thumb_path    TEXT,
  phash         TEXT,
  UNIQUE (work_id, rel_path)
);

CREATE INDEX idx_files_work  ON files(work_id, name);
CREATE INDEX idx_files_ident ON files(volume_serial, file_index);
CREATE INDEX idx_works_mtime ON works(mtime DESC);
CREATE INDEX idx_works_title ON works(title COLLATE NOCASE);

CREATE VIRTUAL TABLE files_fts USING fts5(name, content='files', content_rowid='id');

-- 外部コンテンツ FTS はトリガで同期する
CREATE TRIGGER files_fts_ai AFTER INSERT ON files BEGIN
  INSERT INTO files_fts(rowid, name) VALUES (new.id, new.name);
END;

CREATE TRIGGER files_fts_ad AFTER DELETE ON files BEGIN
  INSERT INTO files_fts(files_fts, rowid, name) VALUES ('delete', old.id, old.name);
END;

CREATE TRIGGER files_fts_au AFTER UPDATE OF name ON files BEGIN
  INSERT INTO files_fts(files_fts, rowid, name) VALUES ('delete', old.id, old.name);
  INSERT INTO files_fts(rowid, name) VALUES (new.id, new.name);
END;

CREATE TABLE scan_runs (
  id          INTEGER PRIMARY KEY,
  root_id     INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL DEFAULT 'running', -- running | done | cancelled | duplicate | failed
  added       INTEGER NOT NULL DEFAULT 0,
  updated     INTEGER NOT NULL DEFAULT 0,
  removed     INTEGER NOT NULL DEFAULT 0,
  duplicates  INTEGER NOT NULL DEFAULT 0,
  files       INTEGER NOT NULL DEFAULT 0,
  works       INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_scan_runs_root ON scan_runs(root_id, id DESC);
"#;

/// サムネイル（#3）用の差分。
///
/// - `thumb_mtime` / `thumb_bytes` … サムネイル生成時点の元ファイルの mtime / size。
///   元ファイルが変わると再生成するための比較用（`files.mtime` / `files.bytes` と比較）。
/// - 既存 DB の作品カバーは「最初の画像」優先だったので、動画優先（最初の動画 → 最初の画像）に直す。
const SCHEMA_V2: &str = r#"
ALTER TABLE files ADD COLUMN thumb_mtime INTEGER;
ALTER TABLE files ADD COLUMN thumb_bytes INTEGER;

UPDATE works SET cover_file_id = COALESCE(
  (SELECT id FROM files WHERE files.work_id = works.id AND kind = 'video'
   ORDER BY name COLLATE NOCASE LIMIT 1),
  (SELECT id FROM files WHERE files.work_id = works.id AND kind = 'image'
   ORDER BY name COLLATE NOCASE LIMIT 1),
  (SELECT id FROM files WHERE files.work_id = works.id
   ORDER BY name COLLATE NOCASE LIMIT 1)
);
"#;

/// ファイルモード（#21）用の索引。
///
/// `files` を 65,000 件そのまま並べるので、並び替えと絞り込みの列に索引を張る。
/// `name` は `ORDER BY name COLLATE NOCASE` に合わせて NOCASE で作る。
const SCHEMA_V3: &str = r#"
CREATE INDEX idx_files_mtime ON files(mtime DESC);
CREATE INDEX idx_files_name ON files(name COLLATE NOCASE);
CREATE INDEX idx_files_bytes ON files(bytes DESC);
CREATE INDEX idx_files_duration ON files(duration_ms DESC);

CREATE INDEX idx_works_bytes ON works(total_bytes DESC);
CREATE INDEX idx_works_file_count ON works(file_count DESC);
"#;

/// 再生位置（#5）用の差分。
///
/// 動画の「続きから再生」を `file_id` 単位で残す。`position_ms` は 0 以上、
/// `duration_ms` は保存時点の長さ（メタデータが無ければ NULL）。
/// ファイルが消えると `ON DELETE CASCADE` で一緒に消える。
const SCHEMA_V4: &str = r#"
CREATE TABLE IF NOT EXISTS file_positions (
  file_id     INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  position_ms INTEGER NOT NULL,
  duration_ms INTEGER,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_file_positions_updated ON file_positions(updated_at DESC);
"#;

/// タグ・評価・開封回数（#6 / スキーマ v5）。
///
/// - `tags` … ライブラリ全体で共有するタグ。名前は大文字小文字を区別しない。
/// - `work_tags` … 作品とタグの多対多。作品 / タグが消えたら一緒に消える。
/// - `marks` … 1 作品 1 行のお気に入り・5 段階評価・メモ・開封回数。
///   `works` を再走査しても行は更新されるだけなので、タグと評価は残る。
const SCHEMA_V5: &str = r#"
CREATE TABLE IF NOT EXISTS tags (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  color      TEXT NOT NULL DEFAULT '#22d3ee',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS work_tags (
  work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  tag_id     INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (work_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_work_tags_tag ON work_tags(tag_id);

CREATE TABLE IF NOT EXISTS marks (
  work_id        INTEGER PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
  favorite       INTEGER NOT NULL DEFAULT 0,
  rating         INTEGER,
  note           TEXT,
  last_opened_at INTEGER,
  open_count     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_marks_favorite ON marks(favorite, work_id);
CREATE INDEX IF NOT EXISTS idx_marks_last_opened ON marks(last_opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_marks_open_count ON marks(open_count DESC);
CREATE INDEX IF NOT EXISTS idx_marks_rating ON marks(rating DESC);
"#;

/// ルート絞り込み（#8 / #43）用の索引。
///
/// `find_files` / `find_works` は `w.root_id IN (SELECT id FROM roots WHERE enabled = 1)`
/// で無効化したルートを除外する。索引が無いと SQLite は `roots` を `SCAN` するため、
/// クエリプランに `SCAN` が出ないよう `enabled` に索引を張る。
const SCHEMA_V6: &str = r#"
CREATE INDEX IF NOT EXISTS idx_roots_enabled ON roots(enabled);
"#;

/// 生成メタデータのキャッシュ（#60、スキーマ v7）。
///
/// - `meta_json` … 正規化済み `GenerationMeta` の JSON。`NULL` は未抽出、
///   空文字は「抽出したが生成情報が無かった」を表す（再抽出を避けるため）。
/// - `meta_mtime` … 抽出時点の `files.mtime`。ファイルが変わったら再抽出する。
///
/// 検索用の FTS は v8 で作る（既存 DB でも列追加と FTS 構築を分けて流せるように）。
const SCHEMA_V7: &str = r#"
ALTER TABLE files ADD COLUMN meta_json TEXT;
ALTER TABLE files ADD COLUMN meta_mtime INTEGER;
CREATE INDEX IF NOT EXISTS idx_files_meta_mtime ON files(meta_mtime);
"#;

/// 生成メタデータ検索用の FTS5（#60、スキーマ v8）。
///
/// `files` の外部コンテンツにはせず、抽出時に明示的に入れ替える。
/// 生成情報が無いファイルは行を作らないので、`files_meta_fts` に載っている
/// `file_id` がそのまま「メタデータ付き」の判定に使える。
const SCHEMA_V8: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS files_meta_fts USING fts5(
  file_id UNINDEXED,
  prompt,
  negative_prompt,
  model,
  loras,
  tokenize = 'unicode61'
);

-- ファイルが消えたら FTS の行も消す（外部コンテンツにしていないため明示する）
CREATE TRIGGER IF NOT EXISTS files_meta_fts_ad AFTER DELETE ON files BEGIN
  DELETE FROM files_meta_fts WHERE file_id = old.id;
END;
"#;

/// 重複・類似検出用のハッシュ（#67、スキーマ v9）。
///
/// - `content_hash` … ファイル内容の SHA-1。バイト単位で同一なら完全一致の重複。
/// - `dhash` … 9x8 のグレースケール差分ハッシュ（64bit）。見た目が近い画像の判定に使う。
/// - `hash_mtime` / `hash_bytes` … 計算時点の `files.mtime` / `files.bytes`。
///   元ファイルが変わったら再計算する（`thumb_mtime` と同じ考え方）。
///
/// 既存の `phash TEXT` 列は v1 の未使用枠なので触らない。
const SCHEMA_V9: &str = r#"
ALTER TABLE files ADD COLUMN content_hash TEXT;
ALTER TABLE files ADD COLUMN dhash INTEGER;
ALTER TABLE files ADD COLUMN hash_mtime INTEGER;
ALTER TABLE files ADD COLUMN hash_bytes INTEGER;
CREATE INDEX IF NOT EXISTS idx_files_content_hash ON files(content_hash);
CREATE INDEX IF NOT EXISTS idx_files_hash_mtime ON files(hash_mtime);
"#;

/// スマートフォルダ（保存検索、#69、スキーマ v10）。
///
/// - `name` … 表示名。大文字小文字を区別しない一意制約（タグと同じ扱い）。
/// - `query_json` … UI の絞り込み条件をそのまま JSON 文字列で保存する。
///   列を増やさず、条件の追加（例: 最低評価）にもスキーマ変更なしで追随できる。
/// - `sort_order` … サイドバーの並び順。保存時に末尾（`MAX + 1`）へ置く。
const SCHEMA_V10: &str = r#"
CREATE TABLE IF NOT EXISTS smart_folders (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  query_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_smart_folders_sort ON smart_folders(sort_order, id);
"#;

/// サムネイルの失敗理由（#42、スキーマ v11）。
///
/// `thumb_error` は生成に失敗してプレースホルダを書いたときだけ短い理由が入る。
/// `NULL` は「失敗していない（未生成 or 生成済み）」。成功時は NULL に戻す。
/// 既存の `thumb_path` はそのまま残すので、既存のサムネを再生成しない。
const SCHEMA_V11: &str = r#"
ALTER TABLE files ADD COLUMN thumb_error TEXT;
"#;

/// 中間ファイル（#46、スキーマ v12）。
///
/// `segments/` 配下は連結前の素材（`seg00_00002_.mp4` など）で、完成品
/// （`final_long.mp4`）と同じ作品に並ぶとライトボックスで同じ映像が 2 回出る。
/// 索引は残したまま `is_intermediate = 1` を立て、既定の一覧から外す
/// （設定「中間ファイルも表示する」で従来どおり見える）。
///
/// 既存 DB は再走査せずにここでバックフィルする。走査を待たずに作品カードの
/// 本数・サイズが正しくなるよう、`works` の集計も同じトランザクションで直す。
/// カバーは `migrate` が [`refresh_covers`] で選び直す（`final_long` 優先）。
const SCHEMA_V12: &str = r#"
ALTER TABLE files ADD COLUMN is_intermediate INTEGER NOT NULL DEFAULT 0;

-- Windows（`\`）と Linux / macOS（`/`）の両方の区切りで拾う。
-- `segments` はパスの途中の階層なので、前後の区切りも含めて一致させる。
UPDATE files SET is_intermediate = 1
 WHERE lower(rel_path) LIKE '%\segments\%' OR lower(rel_path) LIKE '%/segments/%';

-- 中間ファイルを除いて数え直す。可視ファイルが 0 件の作品（segments しか無い）は
-- 全件に戻して、作品そのものを消さない（`works.file_count > 0` で一覧から消えるため）。
UPDATE works SET
  file_count = COALESCE(
    NULLIF((SELECT COUNT(*) FROM files
             WHERE files.work_id = works.id AND files.is_intermediate = 0), 0),
    (SELECT COUNT(*) FROM files WHERE files.work_id = works.id)),
  total_bytes = COALESCE(
    NULLIF((SELECT SUM(bytes) FROM files
             WHERE files.work_id = works.id AND files.is_intermediate = 0), 0),
    (SELECT COALESCE(SUM(bytes), 0) FROM files WHERE files.work_id = works.id)),
  kind = CASE
    WHEN EXISTS (SELECT 1 FROM files
                  WHERE files.work_id = works.id AND files.is_intermediate = 0
                    AND files.kind = 'image')
     AND EXISTS (SELECT 1 FROM files
                  WHERE files.work_id = works.id AND files.is_intermediate = 0
                    AND files.kind = 'video') THEN 'mixed'
    WHEN EXISTS (SELECT 1 FROM files
                  WHERE files.work_id = works.id AND files.is_intermediate = 0
                    AND files.kind = 'video') THEN 'video'
    WHEN EXISTS (SELECT 1 FROM files
                  WHERE files.work_id = works.id AND files.is_intermediate = 0) THEN 'image'
    WHEN EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id AND files.kind = 'video')
      THEN 'video'
    ELSE 'image'
  END;
"#;

/// お気に入りをファイル単位にする（#51、スキーマ v13）。
///
/// 作品単位だった `marks.favorite` は読まない・書かない（列は残す）。★は
/// `files.favorite` だけが正で、`favorite = 1` の行だけを引けるよう部分索引を張る。
/// 既存のお気に入りは 0 件なので移行は不要（既定値 0 のまま）。
const SCHEMA_V13: &str = r#"
ALTER TABLE files ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_files_favorite ON files(favorite) WHERE favorite = 1;
"#;

/// 実体なしで除去した件数（#54、スキーマ v14）。
///
/// 走査後の突き合わせ（[`reconcile_missing`]）や、実体が無いファイルを開いたときの
/// 除去件数を `scan_runs` に残す。`removed`（走査で見つからなかった件数）とは分け、
/// 「索引にはあったが実体が無かった」件数だけを数える。
const SCHEMA_V14: &str = r#"
ALTER TABLE scan_runs ADD COLUMN missing_removed INTEGER NOT NULL DEFAULT 0;
"#;

/// お気に入りのフォルダ分け（#57、スキーマ v15）。
///
/// - `favorite_folders` … ブラウザのブックマークと同じ親子構造。`parent_id` が
///   `NULL` なら最上位。親を消すと子も消える（`ON DELETE CASCADE`）が、ファイルは
///   消さない（[`delete_favorite_folder`]）。
/// - `files.favorite_folder_id` … v15 当時の単一所属。**v16 以降は読み取りに
///   使わない**（所属は `favorite_folder_items` だけが正）。列は #149 の復元で
///   代表フォルダをミラーするためだけに残す。
/// - `files.favorite` … `favorite = 1` かつ所属行なしは**未分類**。
///
/// 既存のお気に入り（v13 の `files.favorite = 1`）はそのまま未分類として扱えるので
/// データのバックフィルは不要。
const SCHEMA_V15: &str = r#"
CREATE TABLE IF NOT EXISTS favorite_folders (
  id         INTEGER PRIMARY KEY,
  parent_id  INTEGER REFERENCES favorite_folders(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_favorite_folders_parent
  ON favorite_folders(parent_id, sort_order, id);

ALTER TABLE files ADD COLUMN favorite_folder_id INTEGER
  REFERENCES favorite_folders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_files_favorite_folder ON files(favorite_folder_id);
"#;

/// お気に入りを 1 ファイル複数フォルダにする（#88、スキーマ v16）。
///
/// - `favorite_folder_items` … ファイルとフォルダの多対多。**所属はこの表だけが正**。
///   フォルダ / ファイルを消すと行だけが `ON DELETE CASCADE` で消える。
/// - `files.favorite_folder_id` は v15 の名残。読み取りには使わない（#149 の復元で
///   代表フォルダをミラーするだけ）。
/// - `files.favorite` は「どれかのフォルダに入っている、または未分類のお気に入り」。
///
/// 既存の単一フォルダ所属（`favorite = 1` かつ `favorite_folder_id IS NOT NULL`）を
/// そのまま移す。`favorite = 0` の行は（不変条件どおり）NULL なので移さない。
const SCHEMA_V16: &str = r#"
CREATE TABLE IF NOT EXISTS favorite_folder_items (
  folder_id  INTEGER NOT NULL REFERENCES favorite_folders(id) ON DELETE CASCADE,
  file_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (folder_id, file_id)
);

CREATE INDEX IF NOT EXISTS idx_favorite_folder_items_file
  ON favorite_folder_items(file_id);

INSERT OR IGNORE INTO favorite_folder_items(folder_id, file_id, created_at)
  SELECT favorite_folder_id, id, CAST(strftime('%s', 'now') AS INTEGER) * 1000
    FROM files
   WHERE favorite = 1 AND favorite_folder_id IS NOT NULL;
"#;

/// プロンプト工房のデータ（#118、スキーマ v17）。
///
/// 既存の `works` / `files` とは独立した表だけを足す。バッチは元フォルダ
/// （`root_path` + `batch`）で一意、項目はバッチ内の `name` で一意。
/// 子の表は親を消すと `ON DELETE CASCADE` で消える（`pl_bookmarks.source_item_id` と
/// `pl_jobs.item_id` は `NULL` 可で、元の項目を指さない行も作れる）。
const SCHEMA_V17: &str = r#"
CREATE TABLE IF NOT EXISTS pl_batches (
  id         INTEGER PRIMARY KEY,
  root_path  TEXT NOT NULL,
  batch      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (root_path, batch)
);

CREATE TABLE IF NOT EXISTS pl_items (
  id         INTEGER PRIMARY KEY,
  batch_id   INTEGER NOT NULL REFERENCES pl_batches(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  prompt     TEXT NOT NULL,
  clip_path  TEXT,
  thumb_key  TEXT,
  ref        TEXT,
  face_sim   REAL,
  mtime      INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (batch_id, name)
);

CREATE TABLE IF NOT EXISTS pl_chunks (
  id       INTEGER PRIMARY KEY,
  item_id  INTEGER NOT NULL REFERENCES pl_items(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  text     TEXT NOT NULL,
  role     TEXT NOT NULL,
  weight   REAL NOT NULL DEFAULT 1.0,
  UNIQUE (item_id, position)
);

CREATE TABLE IF NOT EXISTS pl_bookmarks (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  source_item_id INTEGER REFERENCES pl_items(id) ON DELETE CASCADE,
  negative       INTEGER NOT NULL DEFAULT 0,
  chunks_json    TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pl_bookmarks_source
  ON pl_bookmarks(source_item_id);

CREATE TABLE IF NOT EXISTS pl_jobs (
  id           INTEGER PRIMARY KEY,
  item_id      INTEGER REFERENCES pl_items(id) ON DELETE CASCADE,
  state        TEXT NOT NULL,
  progress     REAL NOT NULL DEFAULT 0,
  stage        TEXT,
  params_json  TEXT,
  results_json TEXT,
  created_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_pl_jobs_item ON pl_jobs(item_id, id);
CREATE INDEX IF NOT EXISTS idx_pl_jobs_state ON pl_jobs(state);
"#;

/// プロンプト候補のデータ層（#132、スキーマ v18）。
///
/// 「単語・句・文・ブロック」の 4 粒度を `prompt_units.kind` で持つ。
/// **物理削除はしない**。削除は `deleted_at`、編集は `prompt_unit_versions` への
/// 追記で表し、本文の現在値だけを `prompt_units.text` に持つ。
/// 検索は FTS5 の **trigram** トークナイザで日本語の部分一致
/// （「ポニー」→「ポニーテール」）を行う。
///
/// `tags` は JSON 配列（`["髪","黒"]`）で保存する。FTS に載せるのは本文だけ。
const SCHEMA_V18: &str = r#"
CREATE TABLE IF NOT EXISTS prompt_units (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,                 -- 'word' | 'phrase' | 'sentence' | 'block'
  text        TEXT NOT NULL,
  lang        TEXT NOT NULL DEFAULT '',      -- 'ja' | 'en' など
  role        TEXT NOT NULL DEFAULT '',      -- 'hair' | 'face' など
  tags        TEXT NOT NULL DEFAULT '[]',    -- JSON 配列
  favorite    INTEGER NOT NULL DEFAULT 0,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_prompt_units_live
  ON prompt_units(deleted_at, favorite, created_at);
CREATE INDEX IF NOT EXISTS idx_prompt_units_kind ON prompt_units(kind);
CREATE INDEX IF NOT EXISTS idx_prompt_units_role ON prompt_units(role);
CREATE INDEX IF NOT EXISTS idx_prompt_units_lang ON prompt_units(lang);
CREATE INDEX IF NOT EXISTS idx_prompt_units_usage ON prompt_units(usage_count);

CREATE TABLE IF NOT EXISTS prompt_unit_versions (
  id         INTEGER PRIMARY KEY,
  unit_id    INTEGER NOT NULL REFERENCES prompt_units(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_prompt_unit_versions_unit
  ON prompt_unit_versions(unit_id, id);

CREATE VIRTUAL TABLE IF NOT EXISTS prompt_units_fts USING fts5(
  text,
  content = 'prompt_units',
  content_rowid = 'id',
  tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS prompt_units_fts_ai AFTER INSERT ON prompt_units BEGIN
  INSERT INTO prompt_units_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS prompt_units_fts_ad AFTER DELETE ON prompt_units BEGIN
  INSERT INTO prompt_units_fts(prompt_units_fts, rowid, text)
    VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS prompt_units_fts_au AFTER UPDATE OF text ON prompt_units BEGIN
  INSERT INTO prompt_units_fts(prompt_units_fts, rowid, text)
    VALUES ('delete', old.id, old.text);
  INSERT INTO prompt_units_fts(rowid, text) VALUES (new.id, new.text);
END;

-- 既存行があっても FTS を本文と一致させる（新規 DB では空なので no-op）。
INSERT INTO prompt_units_fts(prompt_units_fts) VALUES ('rebuild');

CREATE TABLE IF NOT EXISTS collections (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_collections_live
  ON collections(deleted_at, created_at);

CREATE TABLE IF NOT EXISTS collection_items (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  unit_id       INTEGER NOT NULL REFERENCES prompt_units(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  PRIMARY KEY (collection_id, unit_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_items_unit
  ON collection_items(unit_id);
"#;

/// お気に入りをパス基準で保持する（#149、スキーマ v19）。
///
/// - `favorite_paths` … お気に入りの絶対パス。`files` 行がルート変更・再走査で
///   作り直されても消えない。`path` は表示用の正規化パス（区切りは `/`）、
///   `path_key` は大文字小文字を無視して照合するための小文字キー。
///   `file_id` は現在の索引行へのリンクで、索引から見つからない間は `NULL`
///   （UI で「見つかりません」）。
/// - `favorite_path_folders` … パスの所属フォルダ（多対多）。`favorite_paths` を
///   消す / パスを変えると追随する。`favorite_paths.folder_id` は v15 相当の
///   単一所属を移したときの代表フォルダ（未分類は NULL）。
///
/// 既存の `files.favorite = 1` と `favorite_folder_items` は
/// [`backfill_favorite_paths`] で移す。
const SCHEMA_V19: &str = r#"
CREATE TABLE IF NOT EXISTS favorite_paths (
  path       TEXT PRIMARY KEY,
  path_key   TEXT NOT NULL UNIQUE,
  folder_id  INTEGER REFERENCES favorite_folders(id) ON DELETE SET NULL,
  file_id    INTEGER REFERENCES files(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_favorite_paths_file ON favorite_paths(file_id);
CREATE INDEX IF NOT EXISTS idx_favorite_paths_folder ON favorite_paths(folder_id);

CREATE TABLE IF NOT EXISTS favorite_path_folders (
  path       TEXT NOT NULL
             REFERENCES favorite_paths(path) ON DELETE CASCADE ON UPDATE CASCADE,
  folder_id  INTEGER NOT NULL REFERENCES favorite_folders(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (path, folder_id)
);

CREATE INDEX IF NOT EXISTS idx_favorite_path_folders_folder
  ON favorite_path_folders(folder_id);
"#;

/// 生成ジョブの履歴（#169、スキーマ v20）。
///
/// 終わったジョブだけを 1 行ずつ追記する（`success` / `error` / `canceled`）。
/// 履歴は **追記のみ** なので、`UPDATE` / `DELETE` はトリガで拒否する。
/// `params_json` は生成時の幅・高さ・フレーム数・steps・seed・DEMO を持つ
/// （`promptlab::history::HistoryParams`）。
const SCHEMA_V20: &str = r#"
CREATE TABLE IF NOT EXISTS pl_generation_history (
  id          INTEGER PRIMARY KEY,
  job_id      TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  status      TEXT NOT NULL,                 -- 'success' | 'error' | 'canceled'
  duration_ms INTEGER NOT NULL,
  prompt      TEXT NOT NULL,
  negative    TEXT NOT NULL DEFAULT '',
  params_json TEXT NOT NULL DEFAULT '{}',
  output_path TEXT,
  error       TEXT
);

CREATE INDEX IF NOT EXISTS idx_pl_generation_history_time
  ON pl_generation_history(started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pl_generation_history_status
  ON pl_generation_history(status, started_at DESC);

CREATE TRIGGER IF NOT EXISTS pl_generation_history_no_update
BEFORE UPDATE ON pl_generation_history BEGIN
  SELECT RAISE(ABORT, 'generation history is append-only');
END;

CREATE TRIGGER IF NOT EXISTS pl_generation_history_no_delete
BEFORE DELETE ON pl_generation_history BEGIN
  SELECT RAISE(ABORT, 'generation history is append-only');
END;
"#;

/// 現在時刻（UNIX エポックからのミリ秒）。
pub fn now_ms() -> i64 {
    system_time_ms(SystemTime::now())
}

fn system_time_ms(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(_) => 0,
    }
}

/// ファイルの mtime をミリ秒で返す。
pub fn modified_ms(meta: &fs::Metadata) -> i64 {
    meta.modified().map(system_time_ms).unwrap_or_default()
}

/// `\\?\C:\...` のような拡張長パスプレフィックスを表示用に落とす。
pub fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    }
}

/// #149: お気に入りのパスを表示・保存用に正規化する。
///
/// パスの正規化はここ 1 か所にまとめる。保存・照合のどちらも必ずこの関数を通す。
/// #147（プロンプトのブクマ）と同じ考え方で、表示用のパスと照合用キーを分ける。
///
/// - `\\?\C:\...` / `\\?\UNC\...` の拡張長プレフィックスを落とす
/// - `\` と `/` を同じ区切り（`/`）にそろえる
/// - 連続する区切りを 1 つにまとめる（UNC の先頭 `//` は残す）
/// - ドライブ文字を大文字にする
/// - 末尾の区切り（ルート以外）を落とす
pub fn normalize_path_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let display = display_path(Path::new(trimmed));
    let unified = display.replace('\\', "/");
    let unc = unified.starts_with("//");
    let body = if unc { &unified[2..] } else { unified.as_str() };

    let mut collapsed = String::with_capacity(body.len());
    let mut previous_separator = false;
    for ch in body.chars() {
        if ch == '/' {
            if previous_separator {
                continue;
            }
            previous_separator = true;
        } else {
            previous_separator = false;
        }
        collapsed.push(ch);
    }
    while collapsed.len() > 1 && collapsed.ends_with('/') {
        collapsed.pop();
    }

    let mut normalized = if unc {
        format!("//{collapsed}")
    } else {
        collapsed
    };
    if let Some(first) = normalized.chars().next() {
        if first.is_ascii_alphabetic() && normalized.as_bytes().get(1) == Some(&b':') {
            normalized.replace_range(0..1, &first.to_ascii_uppercase().to_string());
        }
    }
    // ドライブ直下（`C:`）はルートを表す `/` を残す。
    if normalized.len() == 2 && normalized.ends_with(':') {
        normalized.push('/');
    }
    normalized
}

/// [`Path`] 版の [`normalize_path_text`]。
pub fn normalize_path(path: &Path) -> String {
    normalize_path_text(&path.to_string_lossy())
}

/// 大文字小文字を無視して照合するためのキー（小文字）。
pub fn normalize_path_key(raw: &str) -> String {
    normalize_path_text(raw).to_lowercase()
}

/// ルートの実体パス + 相対パスを、保存用の正規化パスにする。
pub fn joined_path(root_real_path: &Path, rel_path: &str) -> String {
    normalize_path(&join_root_path(root_real_path, rel_path))
}

fn join_root_path(root_real_path: &Path, rel_path: &str) -> PathBuf {
    root_real_path.join(rel_path.replace('/', std::path::MAIN_SEPARATOR_STR))
}

/// 開発時はワークツリー内の `.cache/index.db`、リリース時は
/// `%APPDATA%\works-browser\index.db` を使う。
pub fn default_db_path() -> PathBuf {
    if let Ok(custom) = std::env::var("WORKS_BROWSER_DB") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }

    if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.cache/index.db")
    } else {
        let base = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        base.join("works-browser").join("index.db")
    }
}

fn configure(conn: &Connection) -> Result<()> {
    // #50: 走査（大量の UPSERT）と深いページングのために読み取りキャッシュを広げる。
    // - `mmap_size` 256MB … 索引の読み取りをページキャッシュ経由のコピーにしない
    // - `cache_size` 64MB（負値は KiB 指定）… 既定 2MB では初回走査でページが溢れる
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
     PRAGMA synchronous = NORMAL;
     PRAGMA temp_store = MEMORY;
     PRAGMA foreign_keys = ON;
     PRAGMA mmap_size = 268435456;
     PRAGMA cache_size = -65536;",
    )?;
    conn.busy_timeout(Duration::from_secs(5))?;
    Ok(())
}

/// ファイル DB を開き、必要ならスキーマを作成する。
pub fn open(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|source| IndexError::Io {
            path: display_path(parent),
            source,
        })?;
    }
    let conn = Connection::open(path)?;
    configure(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

/// テスト用のインメモリ DB。
pub fn open_in_memory() -> Result<Connection> {
    let conn = Connection::open_in_memory()?;
    configure(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

/// `meta.version` を見て未適用のマイグレーションを流す。
pub fn migrate(conn: &Connection) -> Result<()> {
    let has_meta: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
        [],
        |row| row.get(0),
    )?;

    let current = if has_meta > 0 {
        schema_version(conn)?
    } else {
        0
    };
    if current > SCHEMA_VERSION {
        return Err(IndexError::SchemaTooNew {
            found: current,
            supported: SCHEMA_VERSION,
        });
    }

    if current < 1 {
        conn.execute_batch(SCHEMA_V1)?;
    }

    if current < 2 {
        conn.execute_batch(SCHEMA_V2)?;
    }

    if current < 3 {
        conn.execute_batch(SCHEMA_V3)?;
    }

    if current < 4 {
        conn.execute_batch(SCHEMA_V4)?;
    }

    if current < 5 {
        conn.execute_batch(SCHEMA_V5)?;
    }

    if current < 6 {
        conn.execute_batch(SCHEMA_V6)?;
    }

    if current < 7 {
        conn.execute_batch(SCHEMA_V7)?;
    }

    if current < 8 {
        conn.execute_batch(SCHEMA_V8)?;
    }

    if current < 9 {
        conn.execute_batch(SCHEMA_V9)?;
    }

    if current < 10 {
        conn.execute_batch(SCHEMA_V10)?;
    }

    if current < 11 {
        conn.execute_batch(SCHEMA_V11)?;
    }

    if current < 12 {
        conn.execute_batch(SCHEMA_V12)?;
        // #46: 中間ファイルを除いた顔になるようカバーを選び直す（`final_long` 優先）。
        refresh_covers(conn)?;
    }

    if current < 13 {
        conn.execute_batch(SCHEMA_V13)?;
    }

    if current < 14 {
        conn.execute_batch(SCHEMA_V14)?;
    }

    if current < 15 {
        conn.execute_batch(SCHEMA_V15)?;
    }

    if current < 16 {
        conn.execute_batch(SCHEMA_V16)?;
    }

    if current < 17 {
        conn.execute_batch(SCHEMA_V17)?;
    }

    if current < 18 {
        conn.execute_batch(SCHEMA_V18)?;
    }

    if current < 19 {
        conn.execute_batch(SCHEMA_V19)?;
        backfill_favorite_paths(conn)?;
    }

    if current < 20 {
        conn.execute_batch(SCHEMA_V20)?;
    }

    if current < SCHEMA_VERSION {
        conn.execute(
            "INSERT INTO meta(key, value) VALUES ('version', ?1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [SCHEMA_VERSION.to_string()],
        )?;
    }

    Ok(())
}

/// `meta.version` の値。未設定なら 0。
pub fn schema_version(conn: &Connection) -> Result<i64> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(raw
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or_default())
}

/// `meta` テーブルの値を読む。
pub fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>> {
    let value: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(value)
}

/// `meta` テーブルの値を書く（無ければ作る）。
pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// `meta` テーブルの値を消す（既定値に戻す）。
pub fn remove_meta(conn: &Connection, key: &str) -> Result<()> {
    conn.execute("DELETE FROM meta WHERE key = ?1", [key])?;
    Ok(())
}

/// #149: 既存の `files.favorite` / `favorite_folder_items` を `favorite_paths`
/// へコピーする（v19 の移行）。
///
/// お気に入りが 0 件でも何もしない（エラーにしない）。同じ実体パスが複数の
/// ルートから見えている場合は 1 行にまとめ、先に見つかったファイル行を残す。
fn backfill_favorite_paths(conn: &Connection) -> Result<()> {
    let rows: Vec<(i64, String, String, Option<i64>)> = {
        let mut stmt = conn.prepare(
            "SELECT f.id, r.real_path, f.rel_path, f.favorite_folder_id
               FROM files f
               JOIN works w ON w.id = f.work_id
               JOIN roots r ON r.id = w.root_id
              WHERE f.favorite = 1
                 OR EXISTS (SELECT 1 FROM favorite_folder_items i WHERE i.file_id = f.id)",
        )?;
        let mapped = stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        mapped.collect::<rusqlite::Result<Vec<_>>>()?
    };
    if rows.is_empty() {
        return Ok(());
    }

    let transaction = conn.unchecked_transaction()?;
    let now = now_ms();
    {
        let mut insert_path = transaction.prepare(
            "INSERT INTO favorite_paths(path, path_key, folder_id, file_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(path_key) DO UPDATE SET
               path = excluded.path,
               file_id = COALESCE(favorite_paths.file_id, excluded.file_id),
               folder_id = COALESCE(favorite_paths.folder_id, excluded.folder_id)",
        )?;
        let mut insert_path_folders = transaction.prepare(
            "INSERT OR IGNORE INTO favorite_path_folders(path, folder_id, created_at)
             SELECT ?1, folder_id, created_at
               FROM favorite_folder_items WHERE file_id = ?2",
        )?;
        let mut insert_primary = transaction.prepare(
            "INSERT OR IGNORE INTO favorite_path_folders(path, folder_id, created_at)
             VALUES (?1, ?2, ?3)",
        )?;
        let mut first_folder = transaction.prepare(
            "SELECT folder_id FROM favorite_folder_items
              WHERE file_id = ?1 ORDER BY created_at, folder_id LIMIT 1",
        )?;

        for (file_id, root_real_path, rel_path, legacy_folder_id) in rows {
            let path = joined_path(Path::new(&root_real_path), &rel_path);
            let path_key = normalize_path_key(&path);
            let primary: Option<i64> = first_folder
                .query_row([file_id], |row| row.get(0))
                .optional()?
                .or(legacy_folder_id);
            insert_path.execute(params![path, path_key, primary, file_id, now])?;
            insert_path_folders.execute(params![path, file_id])?;
            if let Some(folder_id) = primary {
                insert_primary.execute(params![path, folder_id, now])?;
            }
        }
    }
    transaction.commit()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// お気に入りのパス基準（#149）
// ---------------------------------------------------------------------------

/// 索引から見つからないお気に入り（`favorite_paths.file_id IS NULL`）。
#[derive(Debug, Clone, Serialize)]
pub struct MissingFavoritePath {
    /// 正規化した絶対パス（表示用。照合は `path_key`）。
    pub path: String,
    pub folder_id: Option<i64>,
    pub created_at: i64,
}

/// UI に「見つかりません」を出すための一覧（作成順）。
pub fn list_missing_favorite_paths(conn: &Connection) -> Result<Vec<MissingFavoritePath>> {
    let mut stmt = conn.prepare(
        "SELECT path, folder_id, created_at FROM favorite_paths
          WHERE file_id IS NULL ORDER BY created_at, path",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(MissingFavoritePath {
            path: row.get(0)?,
            folder_id: row.get(1)?,
            created_at: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// `files.id` の絶対パスを正規化して返す。
fn file_path_key(conn: &Connection, file_id: i64) -> Result<Option<String>> {
    Ok(file_absolute_path(conn, file_id)?.map(|path| normalize_path(&path)))
}

/// パス基準のお気に入りを書き込む（`file_id` を現在の索引行に結び付ける）。
fn write_favorite_path(
    conn: &Connection,
    path: &str,
    file_id: i64,
    folder_ids: &[i64],
) -> Result<()> {
    let now = now_ms();
    let path_key = normalize_path_key(path);
    conn.execute(
        "INSERT INTO favorite_paths(path, path_key, folder_id, file_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(path_key) DO UPDATE SET
           path = excluded.path,
           folder_id = excluded.folder_id,
           file_id = excluded.file_id",
        params![path, path_key, folder_ids.first().copied(), file_id, now],
    )?;
    conn.execute("DELETE FROM favorite_path_folders WHERE path = ?1", [path])?;
    for folder_id in folder_ids {
        conn.execute(
            "INSERT OR IGNORE INTO favorite_path_folders(path, folder_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![path, folder_id, now],
        )?;
    }
    Ok(())
}

/// パス基準のお気に入りを消す（★解除）。
fn clear_favorite_path(conn: &Connection, path: &str) -> Result<()> {
    let path_key = normalize_path_key(path);
    conn.execute("DELETE FROM favorite_paths WHERE path_key = ?1", [path_key])?;
    Ok(())
}

/// #149: 走査でファイル行を作り直したとき、パスが一致するお気に入りを復元する。
///
/// 見つからないパスは何もしない（記録は残す）。復元できたら `true`。
pub fn restore_favorite_by_path(conn: &Connection, file_id: i64, path: &str) -> Result<bool> {
    let path_key = normalize_path_key(path);
    let primary: Option<Option<i64>> = conn
        .query_row(
            "SELECT folder_id FROM favorite_paths WHERE path_key = ?1",
            [&path_key],
            |row| row.get(0),
        )
        .optional()?;
    let Some(primary) = primary else {
        return Ok(false);
    };

    conn.execute(
        "UPDATE favorite_paths SET path = ?2, file_id = ?3 WHERE path_key = ?1",
        params![path_key, path, file_id],
    )?;
    // #149: 旧列 `favorite_folder_id` も代表フォルダで復元する（v16 以降は
    // 読み取りには使わないが、古いデータをそのまま見る外部ツール向けのミラー）。
    conn.execute(
        "UPDATE files SET favorite = 1, favorite_folder_id = ?2 WHERE id = ?1",
        params![file_id, primary],
    )?;
    conn.execute(
        "DELETE FROM favorite_folder_items WHERE file_id = ?1",
        [file_id],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO favorite_folder_items(folder_id, file_id, created_at)
         SELECT folder_id, ?2, created_at FROM favorite_path_folders WHERE path = ?1",
        params![path, file_id],
    )?;
    if let Some(folder_id) = primary {
        conn.execute(
            "INSERT OR IGNORE INTO favorite_folder_items(folder_id, file_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![folder_id, file_id, now_ms()],
        )?;
    }
    Ok(true)
}

/// #149: 監視のリネームでファイル行のパスが変わったとき、パス基準の記録も移す。
///
/// 移動先に既に記録がある場合は上書きしない（`UPDATE OR IGNORE`）。
pub fn move_favorite_path(
    conn: &Connection,
    old_path: &str,
    new_path: &str,
    file_id: i64,
) -> Result<()> {
    conn.execute(
        "UPDATE OR IGNORE favorite_paths
            SET path = ?2, path_key = ?3, file_id = ?4
          WHERE path_key = ?1",
        params![
            normalize_path_key(old_path),
            new_path,
            normalize_path_key(new_path),
            file_id
        ],
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// モデル
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Root {
    pub id: i64,
    pub path: String,
    pub real_path: String,
    pub label: String,
    pub depth: i64,
    pub enabled: bool,
    pub duplicate_of: Option<i64>,
    pub created_at: i64,
}

/// `list_roots` 用。ルート本体に件数の集計を足したもの。
#[derive(Debug, Clone, Serialize)]
pub struct RootInfo {
    pub root: Root,
    pub works: i64,
    pub files: i64,
    pub total_bytes: i64,
    pub last_scan_at: Option<i64>,
    pub last_scan_status: Option<String>,
    /// #55: パスが実在するか（ドライブ未接続・移動を検出する）。
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkSummary {
    pub id: i64,
    pub root_id: i64,
    pub rel_path: String,
    pub title: String,
    pub kind: String,
    pub cover_file_id: Option<i64>,
    /// カバー画像のサムネイル絶対パス（#3 が生成。未生成なら `None`）。
    pub cover_thumb: Option<String>,
    /// 先頭 4 ファイルのサムネイル絶対パス（#21 のホバープレビュー / モザイク）。
    /// 生成済みのものだけが名前順で入る。
    pub preview_thumbs: Vec<String>,
    pub file_count: i64,
    pub total_bytes: i64,
    pub mtime: i64,
    /// #42: カバーのサムネイル状態（`ready` | `pending` | `failed`）。
    pub cover_thumb_state: String,
    /// #42: 作品内でまだ生成していない件数。
    pub thumb_pending: i64,
    /// #42: 作品内で生成に失敗した件数。
    pub thumb_failed: i64,
    /// #51: この作品のお気に入りファイル数（カードの「★ N」バッジ用）。
    pub favorite_files: i64,
}

/// `find_works` の絞り込み条件。UI のツールバーと 1 対 1 で対応する。
#[derive(Debug, Clone)]
pub struct WorkFilter {
    /// タイトル / 作品パスの部分一致（大文字小文字は ASCII のみ無視）。
    pub search: Option<String>,
    /// `video`（動画あり）/ `image`（画像のみ）。空なら絞り込まない。
    pub kind: Option<String>,
    pub root_id: Option<i64>,
    /// このタグが付いている作品だけ（#6）。
    pub tag_id: Option<i64>,
    /// `marks.rating >= min_rating` の作品だけ（#6）。
    pub min_rating: Option<i64>,
    /// #60: 生成メタデータ（プロンプト・モデル等）の検索語。FTS5 + LIKE。
    pub meta_query: Option<String>,
    /// `mtime` | `title` | `size` | `files` | `last_opened` | `open_count` | `created`。
    pub sort: String,
    /// #59: `asc` なら昇順（省略時はキーごとの既定）。
    pub dir: Option<String>,
    pub limit: i64,
    /// `OFFSET` 方式。`after_id` が指定されたときは無視する（互換のため残す）。
    pub offset: i64,
    /// #50: キーセット・ページングのカーソル。この作品の次から読む。
    /// `None` なら従来どおり `offset` を使う。
    pub after_id: Option<i64>,
}

impl Default for WorkFilter {
    fn default() -> Self {
        Self {
            search: None,
            kind: None,
            root_id: None,
            tag_id: None,
            min_rating: None,
            meta_query: None,
            sort: "mtime".to_string(),
            dir: None,
            limit: 50,
            offset: 0,
            after_id: None,
        }
    }
}

/// 1 ページ分の作品と、条件に一致する総数（仮想スクロールの行数に使う）。
#[derive(Debug, Clone, Serialize)]
pub struct WorkPage {
    pub works: Vec<WorkSummary>,
    pub total: i64,
}

/// ファイルモード（#21）の 1 行。作品名も一緒に返して JOIN を UI 側でやらない。
#[derive(Debug, Clone, Serialize)]
pub struct FileRow {
    pub id: i64,
    pub work_id: i64,
    /// ルートからの相対パス（`files.rel_path`）。
    pub rel_path: String,
    pub name: String,
    pub kind: String,
    pub bytes: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_ms: Option<i64>,
    pub mtime: i64,
    pub thumb_path: Option<String>,
    /// 前回の再生位置（動画のみ。未保存なら `None`）。#5
    pub position_ms: Option<i64>,
    /// 所属作品のタイトル（カード左上に小さく出す）。
    pub work_title: String,
    /// 所属作品の相対パス（プレビューを開くときに使う）。
    pub work_rel_path: String,
    pub root_id: i64,
    /// #60: 生成情報がキャッシュされているか（「meta」バッジ用）。
    pub has_meta: bool,
    /// #42: サムネイルの状態（`ready` | `pending` | `failed`）。
    pub thumb_state: String,
    /// #42: 失敗した理由（短い文字列）。成功・未生成なら `None`。
    pub thumb_error: Option<String>,
    /// #51: このファイルがお気に入りか（★はファイル単位）。
    pub favorite: bool,
}

/// `find_files` の絞り込み条件。UI のファイルモードのツールバーと対応する。
#[derive(Debug, Clone)]
pub struct FileFilter {
    /// ファイル名 / 相対パスの部分一致。
    pub search: Option<String>,
    /// `video` | `image`。空なら絞り込まない。
    pub kind: Option<String>,
    pub root_id: Option<i64>,
    /// 作品 1 件に絞る（#5 の作品詳細ギャラリー）。
    pub work_id: Option<i64>,
    /// #51: このファイルがお気に入りかで絞る（`Some(true)` = お気に入りのみ）。
    pub favorite: Option<bool>,
    /// #59: お気に入りフォルダ 1 件に絞る（管理画面のツリー選択）。#88 で複数所属。
    pub favorite_folder_id: Option<i64>,
    /// #59: 未分類（`favorite = 1` かつ所属行なし）に絞る。
    pub favorite_uncategorized: bool,
    /// #60: 生成メタデータ（プロンプト・モデル等）の検索語。FTS5 + LIKE。
    pub meta_query: Option<String>,
    /// `mtime` | `name` | `size` | `duration`。
    pub sort: String,
    /// #59: `asc` なら昇順（省略時はキーごとの既定）。
    pub dir: Option<String>,
    pub limit: i64,
    /// `OFFSET` 方式。`after_id` が指定されたときは無視する（互換のため残す）。
    pub offset: i64,
    /// #50: キーセット・ページングのカーソル。このファイルの次から読む。
    /// `None` なら従来どおり `offset` を使う。
    pub after_id: Option<i64>,
    /// #46: `segments/` 配下の中間ファイルも含めるか（既定 `false` = 表示しない）。
    /// 設定「中間ファイルも表示する」が ON のときだけ `true` になる。
    pub include_intermediate: bool,
}

impl Default for FileFilter {
    fn default() -> Self {
        Self {
            search: None,
            kind: None,
            root_id: None,
            work_id: None,
            favorite: None,
            favorite_folder_id: None,
            favorite_uncategorized: false,
            meta_query: None,
            sort: "mtime".to_string(),
            dir: None,
            limit: 600,
            offset: 0,
            after_id: None,
            include_intermediate: false,
        }
    }
}

/// 1 ページ分のファイルと、条件に一致する総数。
#[derive(Debug, Clone, Serialize)]
pub struct FilePage {
    pub files: Vec<FileRow>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub id: i64,
    pub work_id: i64,
    pub rel_path: String,
    pub name: String,
    pub kind: String,
    pub bytes: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_ms: Option<i64>,
    pub mtime: i64,
    /// サムネイルのキャッシュパス（未生成なら `None`。#3）。
    pub thumb_path: Option<String>,
    /// 前回の再生位置（動画のみ。未保存なら `None`）。#5
    pub position_ms: Option<i64>,
}

/// #60: 生成メタデータ検索の 1 件。`search_meta` が返す。
#[derive(Debug, Clone, Serialize)]
pub struct FileMetaHit {
    pub file_id: i64,
    pub work_id: i64,
    pub work_title: String,
    pub name: String,
    pub rel_path: String,
    pub kind: String,
    /// ヒット箇所の抜粋（FTS の `snippet`。LIKE フォールバックでは先頭）。
    pub snippet: String,
}

/// #60: 生成メタデータ付与率の 1 ルート分。
#[derive(Debug, Clone, Serialize)]
pub struct MetaRootReport {
    pub root_id: i64,
    pub label: String,
    pub with_meta: i64,
    pub total: i64,
}

/// #60: 生成メタデータ付与率の全体 + ルート別。
#[derive(Debug, Clone, Serialize)]
pub struct MetaReport {
    pub total: i64,
    pub with_meta: i64,
    pub without_meta: i64,
    pub by_root: Vec<MetaRootReport>,
}

/// #60: まだキャッシュしていないファイル 1 件（遅延抽出の入力）。
#[derive(Debug, Clone)]
pub struct PendingMetaFile {
    pub file_id: i64,
    pub path: PathBuf,
    pub mtime: i64,
}

/// #60: 生成メタデータの索引結果。
#[derive(Debug, Clone, Serialize)]
pub struct MetaIndexSummary {
    /// 今回処理した件数。
    pub total: i64,
    /// 生成情報が見つかってキャッシュした件数。
    pub with_meta: i64,
    /// 見つからなかった件数（空文字でキャッシュし、次回は飛ばす）。
    pub without_meta: i64,
    /// 読み取りに失敗した件数（次回に再試行）。
    pub failed: i64,
    /// まだ残っている件数（`limit` で打ち切った場合）。
    pub remaining: i64,
}

/// 動画の再生位置（#5）。`file_positions` テーブルと対応する。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FilePosition {
    pub file_id: i64,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkDetail {
    pub work: WorkSummary,
    pub root_label: String,
    /// ファイルの絶対パスを作るためのルート実体パス。
    pub root_real_path: String,
    pub files: Vec<FileEntry>,
}

/// 作品詳細のヘッダ用（ファイル一覧を含まない軽い版）。#5
#[derive(Debug, Clone, Serialize)]
pub struct WorkInfo {
    pub work: WorkSummary,
    pub root_label: String,
    pub root_real_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryStats {
    pub roots: i64,
    pub works: i64,
    pub files: i64,
    pub total_bytes: i64,
    pub last_scan_at: Option<i64>,
    pub last_scan_status: Option<String>,
}

/// ライブラリ全体で共有するタグ（#6）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Tag {
    pub id: i64,
    pub name: String,
    /// `#rrggbb`（小文字）。
    pub color: String,
    pub created_at: i64,
    /// このタグが付いている作品数（`list_tags` の表示用）。
    pub works: i64,
}

/// 作品 1 件の評価・メモ・開封回数（#6 / #51）。
///
/// お気に入りはファイル単位（`files.favorite`）に移したので、この型は持たない。
/// `marks.favorite` は読まない・書かない（列だけ残す）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkMark {
    pub work_id: i64,
    /// 1〜5。未評価は `None`。
    pub rating: Option<i64>,
    pub note: Option<String>,
    /// 最後に作品詳細を開いた時刻（ms）。未開封は `None`。
    pub last_opened_at: Option<i64>,
    pub open_count: i64,
}

impl WorkMark {
    fn empty(work_id: i64) -> Self {
        Self {
            work_id,
            rating: None,
            note: None,
            last_opened_at: None,
            open_count: 0,
        }
    }
}

/// 保存した絞り込み条件（スマートフォルダ、#69）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SmartFolder {
    pub id: i64,
    pub name: String,
    /// UI が組み立てた条件 JSON（`SmartFolderQuery`）をそのまま返す。
    pub query_json: String,
    /// サイドバーの並び順（小さいほど上）。
    pub sort_order: i64,
    pub created_at: i64,
}

/// スマートフォルダ名の上限（タグ名と揃える）。
pub const SMART_FOLDER_NAME_MAX: usize = 40;

/// お気に入りフォルダ（#57、スキーマ v15）。ブラウザのブックマークと同じ親子構造。
#[derive(Debug, Clone, Serialize)]
pub struct FavoriteFolder {
    pub id: i64,
    /// `NULL` は最上位。
    pub parent_id: Option<i64>,
    pub name: String,
    /// 同じ親の中での並び順（小さいほど上）。
    pub sort_order: i64,
    pub created_at: i64,
    /// このフォルダに直接入っているお気に入りファイル数（子フォルダは含めない）。
    pub count: i64,
}

/// お気に入りフォルダ名の上限。
pub const FAVORITE_FOLDER_NAME_MAX: usize = 60;

// ---------------------------------------------------------------------------
// プロンプト候補（#132）
// ---------------------------------------------------------------------------

/// プロンプト候補の粒度。単語 → 句 → 文 → ブロックの 4 段階。
pub const PROMPT_UNIT_KINDS: &[&str] = &["word", "phrase", "sentence", "block"];

/// 本文の上限（文字数）。1 ブロックを丸ごと入れても収まる長さ。
pub const PROMPT_UNIT_TEXT_MAX: usize = 4000;

/// タグ 1 個の上限（文字数）。
pub const PROMPT_UNIT_TAG_MAX: usize = 32;

/// コレクション名の上限（文字数）。
pub const COLLECTION_NAME_MAX: usize = 80;

/// プロンプト候補 1 件。「単語・句・文・ブロック」を `kind` で区別する。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PromptUnit {
    pub id: i64,
    /// `word` | `phrase` | `sentence` | `block`。
    pub kind: String,
    /// 現在の本文。旧本文は [`PromptUnitVersion`] に残る。
    pub text: String,
    /// `ja` | `en` など。未設定は空文字。
    pub lang: String,
    /// `hair` | `face` | `outfit` など。未設定は空文字。
    pub role: String,
    pub tags: Vec<String>,
    pub favorite: bool,
    /// 生成に使った回数（「未使用」フィルタは `0` で判定する）。
    pub usage_count: i64,
    pub created_at: i64,
    /// 論理削除の時刻。`None` なら生きている。
    pub deleted_at: Option<i64>,
}

/// 本文の版（追記のみ）。作成時と、本文を変えた更新時に 1 行増える。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PromptUnitVersion {
    pub id: i64,
    pub unit_id: i64,
    pub text: String,
    pub created_at: i64,
}

/// 作成時の入力。
#[derive(Debug, Clone)]
pub struct PromptUnitInput {
    pub kind: String,
    pub text: String,
    pub lang: Option<String>,
    pub role: Option<String>,
    pub tags: Option<Vec<String>>,
    pub favorite: Option<bool>,
}

/// #193: 一括インポート 1 行分。検証済みの値をそのまま入れる。
///
/// `usage_count` を持つのは取り込みだけ（画面から 1 件ずつ作るときは 0 から）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportedPromptUnit {
    pub kind: String,
    pub text: String,
    pub lang: String,
    pub role: String,
    pub tags: Vec<String>,
    pub favorite: bool,
    pub usage_count: i64,
}

/// 更新時の入力。指定した項目だけ変える。本文を変えたときだけ版を追記する。
#[derive(Debug, Clone, Default)]
pub struct PromptUnitPatch {
    pub kind: Option<String>,
    pub text: Option<String>,
    pub lang: Option<String>,
    pub role: Option<String>,
    pub tags: Option<Vec<String>>,
    pub favorite: Option<bool>,
}

/// 一覧 / 検索の絞り込み条件。
#[derive(Debug, Clone)]
pub struct PromptUnitFilter {
    /// 本文の部分一致（3 文字以上は FTS5 trigram、2 文字以下は LIKE）。
    pub query: Option<String>,
    pub kind: Option<String>,
    pub role: Option<String>,
    pub lang: Option<String>,
    pub favorite: Option<bool>,
    /// `true` なら `usage_count = 0` だけ。
    pub unused: bool,
    /// 論理削除した候補も含める（既定は含めない）。
    pub include_deleted: bool,
    pub limit: i64,
    pub offset: i64,
}

impl Default for PromptUnitFilter {
    fn default() -> Self {
        Self {
            query: None,
            kind: None,
            role: None,
            lang: None,
            favorite: None,
            unused: false,
            include_deleted: false,
            limit: 500,
            offset: 0,
        }
    }
}

/// 1 ページ分のプロンプト候補と、条件に一致する総数。
#[derive(Debug, Clone, Serialize)]
pub struct PromptUnitPage {
    pub units: Vec<PromptUnit>,
    pub total: i64,
}

/// プロンプト候補のコレクション（フォルダ）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub created_at: i64,
    pub deleted_at: Option<i64>,
    /// 生きている候補の件数（論理削除した候補は数えない）。
    pub item_count: i64,
}

// ---------------------------------------------------------------------------
// roots
// ---------------------------------------------------------------------------

fn map_root(row: &Row<'_>) -> rusqlite::Result<Root> {
    Ok(Root {
        id: row.get(0)?,
        path: row.get(1)?,
        real_path: row.get(2)?,
        label: row.get(3)?,
        depth: row.get(4)?,
        enabled: row.get::<_, i64>(5)? != 0,
        duplicate_of: row.get(6)?,
        created_at: row.get(7)?,
    })
}

const ROOT_COLUMNS: &str = "id, path, real_path, label, depth, enabled, duplicate_of, created_at";

/// ルートを登録する（同じパスなら深さなどを更新して既存を返す）。
pub fn add_root(conn: &Connection, path: &str, depth: i64) -> Result<Root> {
    if !(0..=MAX_DEPTH).contains(&depth) {
        return Err(IndexError::InvalidDepth {
            max: MAX_DEPTH,
            got: depth,
        });
    }

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(IndexError::NotADirectory(path.to_string()));
    }

    let given = PathBuf::from(trimmed);
    let meta = fs::metadata(&given).map_err(|source| IndexError::Io {
        path: trimmed.to_string(),
        source,
    })?;
    if !meta.is_dir() {
        return Err(IndexError::NotADirectory(trimmed.to_string()));
    }

    let real = fs::canonicalize(&given).map_err(|source| IndexError::Io {
        path: trimmed.to_string(),
        source,
    })?;
    let real_path = display_path(&real);
    let path = if given.is_absolute() {
        display_path(&given)
    } else {
        real_path.clone()
    };
    let label = given
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| real_path.clone());
    let created_at = now_ms();

    // 同じ表示パスのルートがあれば、深さなどを更新して既存を返す（追加のやり直し）
    let same_path: Option<i64> = conn
        .query_row(
            "SELECT id FROM roots WHERE path = ?1 COLLATE NOCASE ORDER BY id LIMIT 1",
            params![path],
            |row| row.get(0),
        )
        .optional()?;

    if let Some(id) = same_path {
        conn.execute(
            "UPDATE roots SET real_path = ?1, label = ?2, depth = ?3, enabled = 1 WHERE id = ?4",
            params![real_path, label, depth, id],
        )?;
        return get_root(conn, id);
    }

    // 表示パスは違うが実体が同じルート（junction など）。
    // 先に登録された側だけを索引するため、後から追加した側は `duplicate_of` を記録する。
    let duplicate_of: Option<i64> = conn
        .query_row(
            "SELECT id FROM roots WHERE real_path = ?1 COLLATE NOCASE ORDER BY id LIMIT 1",
            params![real_path],
            |row| row.get(0),
        )
        .optional()?;

    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, duplicate_of, created_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
        params![path, real_path, label, depth, duplicate_of, created_at],
    )?;
    let id = conn.last_insert_rowid();

    get_root(conn, id)
}

/// 1 ルートを取得する。
pub fn get_root(conn: &Connection, id: i64) -> Result<Root> {
    let sql = format!("SELECT {ROOT_COLUMNS} FROM roots WHERE id = ?1");
    conn.query_row(&sql, [id], map_root)
        .optional()?
        .ok_or(IndexError::RootNotFound(id))
}

/// 登録済みルートの一覧（件数付き）。
pub fn list_roots(conn: &Connection) -> Result<Vec<RootInfo>> {
    let sql = format!(
    "SELECT {ROOT_COLUMNS},
       (SELECT COUNT(*) FROM works w WHERE w.root_id = r.id),
       (SELECT COUNT(*) FROM files f JOIN works w ON w.id = f.work_id WHERE w.root_id = r.id),
       (SELECT COALESCE(SUM(f.bytes), 0) FROM files f JOIN works w ON w.id = f.work_id WHERE w.root_id = r.id),
       (SELECT MAX(s.finished_at) FROM scan_runs s WHERE s.root_id = r.id AND s.status = 'done'),
       (SELECT s.status FROM scan_runs s WHERE s.root_id = r.id ORDER BY s.id DESC LIMIT 1)
     FROM roots r ORDER BY r.id"
  );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        let root = map_root(row)?;
        // #55: ドライブが抜けている・移動されたルートを UI で示す
        let exists = std::path::Path::new(&root.path).exists();
        Ok(RootInfo {
            root,
            works: row.get(8)?,
            files: row.get(9)?,
            total_bytes: row.get(10)?,
            last_scan_at: row.get(11)?,
            last_scan_status: row.get(12)?,
            exists,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// ルートを無効化する（索引は残す）。
pub fn set_root_enabled(conn: &Connection, id: i64, enabled: bool) -> Result<()> {
    conn.execute(
        "UPDATE roots SET enabled = ?1 WHERE id = ?2",
        params![if enabled { 1_i64 } else { 0_i64 }, id],
    )?;
    Ok(())
}

/// ルートの深さ・有効 / 無効・表示名を更新する（指定した項目だけ。#8）。
///
/// 深さを変えた場合は索引を作り直すまで `works` の分割は古いままなので、
/// UI は「次回の走査から反映」と案内する。
pub fn update_root(
    conn: &Connection,
    id: i64,
    depth: Option<i64>,
    enabled: Option<bool>,
    label: Option<&str>,
) -> Result<Root> {
    if let Some(depth) = depth {
        if !(0..=MAX_DEPTH).contains(&depth) {
            return Err(IndexError::InvalidDepth {
                max: MAX_DEPTH,
                got: depth,
            });
        }
    }
    let current = get_root(conn, id)?;
    let next_label = match label.map(str::trim) {
        Some(value) if !value.is_empty() => value.to_string(),
        _ => current.label,
    };
    conn.execute(
        "UPDATE roots SET depth = COALESCE(?2, depth),
            enabled = COALESCE(?3, enabled), label = ?4
         WHERE id = ?1",
        params![
            id,
            depth,
            enabled.map(|value| if value { 1_i64 } else { 0_i64 }),
            next_label
        ],
    )?;
    get_root(conn, id)
}

/// ルートを削除する（作品・ファイル・走査履歴も `ON DELETE CASCADE` で消える）。
///
/// このルートを `duplicate_of` に持つ別ルートは、参照を外してから消す。
pub fn delete_root(conn: &Connection, id: i64) -> Result<()> {
    get_root(conn, id)?;
    conn.execute(
        "UPDATE roots SET duplicate_of = NULL WHERE duplicate_of = ?1",
        [id],
    )?;
    conn.execute("DELETE FROM roots WHERE id = ?1", [id])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// scan_runs
// ---------------------------------------------------------------------------

/// 走査開始を記録し、`scan_runs.id` を返す。
pub fn start_scan_run(conn: &Connection, root_id: i64) -> Result<i64> {
    conn.execute(
        "INSERT INTO scan_runs(root_id, started_at, status) VALUES (?1, ?2, 'running')",
        params![root_id, now_ms()],
    )?;
    Ok(conn.last_insert_rowid())
}

/// 走査結果を `scan_runs` に書き戻す。
pub struct ScanRunResult<'a> {
    pub status: &'a str,
    pub added: u64,
    pub updated: u64,
    pub removed: u64,
    pub duplicates: u64,
    pub files: u64,
    pub works: u64,
    pub total_bytes: i64,
    /// #54: 実体が無いために索引から外した件数。
    pub missing_removed: u64,
}

pub fn finish_scan_run(conn: &Connection, run_id: i64, result: &ScanRunResult<'_>) -> Result<()> {
    conn.execute(
        "UPDATE scan_runs SET finished_at = ?1, status = ?2, added = ?3, updated = ?4,
       removed = ?5, duplicates = ?6, files = ?7, works = ?8, total_bytes = ?9,
       missing_removed = ?10
     WHERE id = ?11",
        params![
            now_ms(),
            result.status,
            result.added as i64,
            result.updated as i64,
            result.removed as i64,
            result.duplicates as i64,
            result.files as i64,
            result.works as i64,
            result.total_bytes,
            result.missing_removed as i64,
            run_id
        ],
    )?;
    Ok(())
}

/// 走査が例外で落ちたときの後始末。
pub fn fail_scan_run(conn: &Connection, run_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE scan_runs SET finished_at = ?1, status = 'failed' WHERE id = ?2",
        params![now_ms(), run_id],
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// works / files
// ---------------------------------------------------------------------------

/// #42: サムネイルの表示状態（`ready` | `pending` | `failed`）を SQL で算出する。
///
/// - `failed` … `thumb_error` あり（プレースホルダを表示中）
/// - `pending` … パスが無い、または元ファイルの mtime / size と一致しない
/// - `ready` … それ以外（既存の 957 件はここに入り、再生成されない）
///
/// 生成の可否（表示 ON のときだけ）はこの式では変えない。表示のためだけの値。
pub fn thumb_state_sql(alias: &str) -> String {
    format!(
        "CASE
       WHEN {alias}.thumb_error IS NOT NULL THEN 'failed'
       WHEN {} THEN 'pending'
       ELSE 'ready'
     END",
        thumb_pending_sql(alias)
    )
}

/// #42: 「まだ生成していない（または元ファイルが変わった）」条件。
pub fn thumb_pending_sql(alias: &str) -> String {
    format!(
        "{alias}.thumb_path IS NULL
       OR {alias}.thumb_mtime IS NULL OR {alias}.thumb_mtime <> {alias}.mtime
       OR {alias}.thumb_bytes IS NULL OR {alias}.thumb_bytes <> {alias}.bytes"
    )
}

fn map_work(row: &Row<'_>) -> rusqlite::Result<WorkSummary> {
    let preview_raw: Option<String> = row.get(10)?;
    Ok(WorkSummary {
        id: row.get(0)?,
        root_id: row.get(1)?,
        rel_path: row.get(2)?,
        title: row.get(3)?,
        kind: row.get(4)?,
        cover_file_id: row.get(5)?,
        cover_thumb: row.get(9)?,
        preview_thumbs: preview_raw
            .and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
            .unwrap_or_default(),
        file_count: row.get(6)?,
        total_bytes: row.get(7)?,
        mtime: row.get(8)?,
        cover_thumb_state: row.get(11)?,
        thumb_pending: row.get(12)?,
        thumb_failed: row.get(13)?,
        favorite_files: row.get(14)?,
    })
}

const WORK_COLUMNS: &str =
    "id, root_id, rel_path, title, kind, cover_file_id, file_count, total_bytes, mtime";

/// 一覧用の SELECT 列（カバーとホバープレビュー用の先頭 4 枚）。
fn work_select() -> String {
    let cover_state = thumb_state_sql("cf");
    let pending = format!(
        "SELECT COUNT(*) FROM files f3
       WHERE f3.work_id = w.id AND f3.thumb_error IS NULL AND ({})",
        thumb_pending_sql("f3")
    );
    format!(
        "{}, cf.thumb_path AS cover_thumb,
     (SELECT json_group_array(t.thumb_path) FROM (
        SELECT f2.thumb_path FROM files f2
        WHERE f2.work_id = w.id AND f2.thumb_path IS NOT NULL
          AND f2.is_intermediate = 0
        ORDER BY f2.name COLLATE NOCASE, f2.id LIMIT 4
      ) t) AS preview_thumbs,
     CASE WHEN cf.id IS NULL THEN 'pending' ELSE {cover_state} END AS cover_thumb_state,
     ({pending}) AS thumb_pending,
     (SELECT COUNT(*) FROM files f3
       WHERE f3.work_id = w.id AND f3.thumb_error IS NOT NULL) AS thumb_failed,
     (SELECT COUNT(*) FROM files f4
       WHERE f4.work_id = w.id AND f4.favorite = 1
         AND f4.is_intermediate = 0) AS favorite_files",
        WORK_COLUMNS
            .split(", ")
            .map(|column| format!("w.{column}"))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

/// 並び順の SQL。未知の値はエラーにする。
fn order_clause(sort: &str, dir: Option<&str>) -> Result<String> {
    let asc = match dir {
        Some("asc") => true,
        Some("desc") => false,
        // 未指定は従来どおり（名前だけ昇順）
        _ => matches!(sort, "title"),
    };
    let dir = if asc { "ASC" } else { "DESC" };
    Ok(match sort {
        "mtime" | "" => format!("w.mtime {dir}, w.id {dir}"),
        // #59: 「新しく追加した順」は created_at で見る（更新日とは別）
        "created" => format!("w.created_at {dir}, w.id {dir}"),
        "title" => format!("w.title COLLATE NOCASE {dir}, w.id {dir}"),
        "size" => format!("w.total_bytes {dir}, w.id {dir}"),
        "files" => format!("w.file_count {dir}, w.id {dir}"),
        // #6: 「最近見た」は未開封を末尾へ、「よく見る」は開封回数の多い順
        "last_opened" => {
            format!("m.last_opened_at IS NULL ASC, m.last_opened_at {dir}, w.id {dir}")
        }
        "open_count" => format!("m.open_count IS NULL ASC, m.open_count {dir}, w.id {dir}"),
        other => return Err(IndexError::InvalidSort(other.to_string())),
    })
}

/// 作品をページングで取得する（絞り込みなし・#2 の既存 API）。
pub fn list_works(
    conn: &Connection,
    limit: i64,
    offset: i64,
    sort: &str,
) -> Result<Vec<WorkSummary>> {
    let filter = WorkFilter {
        limit,
        offset,
        sort: sort.to_string(),
        ..Default::default()
    };
    Ok(find_works(conn, &filter)?.works)
}

/// `LIKE` 用のパターンを作る。`%` / `_` / `\` はエスケープする。
fn search_pattern(search: Option<&str>) -> Option<String> {
    let trimmed = search?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let escaped = trimmed
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    Some(format!("%{escaped}%"))
}

/// #60: 生成メタデータ検索の FTS5 クエリを組み立てる。
///
/// ユーザー入力には FTS の演算子（`"` `*` `:` `(` `)` `^` `-`）が混ざり得るため、
/// 英数字・日本語・`_` だけを残した語を引用符で囲み、`AND` でつなぐ。
/// これで構文エラーにならず、空になったら `None`（フィルタ無し）にする。
fn fts_match_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .filter_map(|token| {
            let cleaned: String = token
                .chars()
                .filter(|ch| ch.is_alphanumeric() || *ch == '_')
                .collect();
            if cleaned.is_empty() {
                None
            } else {
                Some(format!("\"{cleaned}\""))
            }
        })
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" AND "))
    }
}

/// #60: 生成メタデータの検索条件。FTS5 のヒットと、生 JSON への `LIKE`
/// （シード値など FTS に載せていない項目・部分一致）のどちらでも拾う。
///
/// `scope` は相関条件（例: `mf.work_id = w.id` / `mf.id = f.id`）。
fn meta_filter_clause(raw: Option<&str>, scope: &str) -> Option<(String, Vec<Value>)> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut values = Vec::new();
    let mut clauses = Vec::new();

    if let Some(match_query) = fts_match_query(trimmed) {
        clauses.push(format!(
            "EXISTS (SELECT 1 FROM files_meta_fts
               JOIN files mf ON mf.id = files_meta_fts.file_id
              WHERE {scope} AND files_meta_fts MATCH ?)"
        ));
        values.push(Value::Text(match_query));
    }
    if let Some(pattern) = search_pattern(Some(trimmed)) {
        clauses.push(format!(
            "EXISTS (SELECT 1 FROM files mf
              WHERE {scope} AND mf.meta_json LIKE ? ESCAPE '\\')"
        ));
        values.push(Value::Text(pattern));
    }

    if clauses.is_empty() {
        None
    } else {
        Some((format!("({})", clauses.join(" OR ")), values))
    }
}

/// 絞り込み条件を `WHERE` 句とプレースホルダの値に変換する。
fn filter_clause(filter: &WorkFilter) -> (String, Vec<Value>) {
    // #8: 無効化したルートはライブラリから即座に消す。
    let mut clauses = vec![
        "w.file_count > 0".to_string(),
        "w.root_id IN (SELECT id FROM roots WHERE enabled = 1)".to_string(),
    ];
    let mut values: Vec<Value> = Vec::new();

    if let Some(root_id) = filter.root_id {
        clauses.push("w.root_id = ?".to_string());
        values.push(Value::Integer(root_id));
    }

    match filter.kind.as_deref() {
        None | Some("") => {}
        Some("video") => clauses.push("w.kind IN ('video', 'mixed')".to_string()),
        Some("image") => clauses.push("w.kind = 'image'".to_string()),
        // 未知の種別は `find_works` が事前に弾く
        Some(_) => {}
    }

    // タイトル / パスの検索と生成情報の検索は「どちらかに当たれば」で OR する
    // （UI の「生成情報も検索」は既存の検索を置き換えず、対象を広げる）。
    let search_clause = search_pattern(filter.search.as_deref()).map(|pattern| {
        let clause = "(w.title LIKE ? ESCAPE '\\' OR w.rel_path LIKE ? ESCAPE '\\')".to_string();
        let clause_values = vec![Value::Text(pattern.clone()), Value::Text(pattern)];
        (clause, clause_values)
    });
    let meta = meta_filter_clause(filter.meta_query.as_deref(), "mf.work_id = w.id");
    match (search_clause, meta) {
        (Some((search_sql, search_values)), Some((meta_sql, meta_values))) => {
            clauses.push(format!("({search_sql} OR {meta_sql})"));
            values.extend(search_values);
            values.extend(meta_values);
        }
        (Some((search_sql, search_values)), None) => {
            clauses.push(search_sql);
            values.extend(search_values);
        }
        (None, Some((meta_sql, meta_values))) => {
            clauses.push(meta_sql);
            values.extend(meta_values);
        }
        (None, None) => {}
    }

    if let Some(tag_id) = filter.tag_id {
        clauses.push(
            "EXISTS (SELECT 1 FROM work_tags wt WHERE wt.work_id = w.id AND wt.tag_id = ?)"
                .to_string(),
        );
        values.push(Value::Integer(tag_id));
    }

    if let Some(min_rating) = filter.min_rating {
        clauses.push(
            "EXISTS (SELECT 1 FROM marks mk WHERE mk.work_id = w.id
               AND mk.rating IS NOT NULL AND mk.rating >= ?)"
                .to_string(),
        );
        values.push(Value::Integer(min_rating));
    }

    (clauses.join(" AND "), values)
}

/// キーセット・ページングで使う作品 1 行分のカーソル値。
struct WorkCursor {
    id: i64,
    mtime: i64,
    title: String,
    total_bytes: i64,
    file_count: i64,
    last_opened_at: Option<i64>,
    open_count: Option<i64>,
}

fn load_work_cursor(conn: &Connection, id: i64) -> Result<Option<WorkCursor>> {
    Ok(conn
        .query_row(
            "SELECT w.id, w.mtime, w.title, w.total_bytes, w.file_count,
                    m.last_opened_at, m.open_count
             FROM works w LEFT JOIN marks m ON m.work_id = w.id
             WHERE w.id = ?1",
            [id],
            |row| {
                Ok(WorkCursor {
                    id: row.get(0)?,
                    mtime: row.get(1)?,
                    title: row.get(2)?,
                    total_bytes: row.get(3)?,
                    file_count: row.get(4)?,
                    last_opened_at: row.get(5)?,
                    open_count: row.get(6)?,
                })
            },
        )
        .optional()?)
}

/// `after_id` の次から読むための条件と、ORDER BY を索引で満たすための索引名。
fn work_keyset_clause(sort: &str, cursor: &WorkCursor) -> (&'static str, String, Vec<Value>) {
    // 並び順は `order_clause` と 1 対 1。最後の `w.id` で同値を割る。
    match sort {
        "title" => (
            "idx_works_title",
            "(w.title COLLATE NOCASE > ? OR (w.title COLLATE NOCASE = ? AND w.id > ?))".to_string(),
            vec![
                Value::Text(cursor.title.clone()),
                Value::Text(cursor.title.clone()),
                Value::Integer(cursor.id),
            ],
        ),
        "size" => (
            "idx_works_bytes",
            "(w.total_bytes, w.id) < (?, ?)".to_string(),
            vec![
                Value::Integer(cursor.total_bytes),
                Value::Integer(cursor.id),
            ],
        ),
        "files" => (
            "idx_works_file_count",
            "(w.file_count, w.id) < (?, ?)".to_string(),
            vec![Value::Integer(cursor.file_count), Value::Integer(cursor.id)],
        ),
        // 未開封（NULL）は末尾。NULL 群の中では id の降順が続く。
        "last_opened" => match cursor.last_opened_at {
            None => (
                "",
                "(m.last_opened_at IS NULL AND w.id < ?)".to_string(),
                vec![Value::Integer(cursor.id)],
            ),
            Some(value) => (
                "",
                "(m.last_opened_at IS NULL
                  OR m.last_opened_at < ? OR (m.last_opened_at = ? AND w.id < ?))"
                    .to_string(),
                vec![
                    Value::Integer(value),
                    Value::Integer(value),
                    Value::Integer(cursor.id),
                ],
            ),
        },
        "open_count" => match cursor.open_count {
            None => (
                "",
                "(m.open_count IS NULL AND w.id < ?)".to_string(),
                vec![Value::Integer(cursor.id)],
            ),
            Some(value) => (
                "",
                "(m.open_count IS NULL
                  OR m.open_count < ? OR (m.open_count = ? AND w.id < ?))"
                    .to_string(),
                vec![
                    Value::Integer(value),
                    Value::Integer(value),
                    Value::Integer(cursor.id),
                ],
            ),
        },
        // `mtime` / 空（`order_clause` が未知の並び順を先に弾く）
        _ => (
            "idx_works_mtime",
            "(w.mtime, w.id) < (?, ?)".to_string(),
            vec![Value::Integer(cursor.mtime), Value::Integer(cursor.id)],
        ),
    }
}

/// 1 ページ分の SQL とプレースホルダ値を組み立てる（#50 でキーセット対応）。
fn work_page_query(
    conn: &Connection,
    filter: &WorkFilter,
    where_sql: &str,
    order: &str,
    mut values: Vec<Value>,
) -> Result<(String, Vec<Value>)> {
    let mut page_where = where_sql.to_string();
    let mut index_hint = "";

    if let Some(after_id) = filter.after_id.filter(|id| *id > 0) {
        match load_work_cursor(conn, after_id)? {
            Some(cursor) => {
                let (index, clause, cursor_values) = work_keyset_clause(&filter.sort, &cursor);
                index_hint = index;
                page_where = format!("({page_where}) AND {clause}");
                values.extend(cursor_values);
            }
            // カーソルが消えていたら空ページ（総数だけ返す）
            None => {
                page_where = "0".to_string();
                values.clear();
            }
        }
    }

    let hint = if index_hint.is_empty() {
        String::new()
    } else {
        format!(" INDEXED BY {index_hint}")
    };
    let sql = format!(
        "SELECT {} FROM works w{hint}
     LEFT JOIN files cf ON cf.id = w.cover_file_id
     LEFT JOIN marks m ON m.work_id = w.id
     WHERE {page_where} ORDER BY {order} LIMIT ? OFFSET ?",
        work_select()
    );
    Ok((sql, values))
}

/// 条件に一致する作品を 1 ページ分と総数で返す（ライブラリ画面用）。
///
/// #50: `after_id` を指定するとキーセット・ページングになる（`offset` は無視）。
/// 深いページでも先頭から読み飛ばさないため、件数によらず一定の時間で返る。
pub fn find_works(conn: &Connection, filter: &WorkFilter) -> Result<WorkPage> {
    if let Some(kind) = filter.kind.as_deref() {
        if !kind.is_empty() && kind != "video" && kind != "image" {
            return Err(IndexError::InvalidKind(kind.to_string()));
        }
    }
    let order = order_clause(&filter.sort, filter.dir.as_deref())?;
    let (where_sql, values) = filter_clause(filter);

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM works w WHERE {where_sql}"),
        params_from_iter(values.iter()),
        |row| row.get(0),
    )?;

    let (sql, mut page_values) = work_page_query(conn, filter, &where_sql, &order, values)?;
    page_values.push(Value::Integer(filter.limit.clamp(0, 1000)));
    page_values.push(Value::Integer(if filter.after_id.is_some() {
        0
    } else {
        filter.offset.max(0)
    }));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(page_values.iter()), map_work)?;
    let works = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(WorkPage { works, total })
}

/// ファイルモードの並び順の向き。`name` だけ昇順、ほかは降順が既定（#59）。
fn file_sort_is_asc(sort: &str, dir: Option<&str>) -> bool {
    match dir {
        Some("asc") => true,
        Some("desc") => false,
        _ => matches!(sort, "name"),
    }
}

/// ファイルモードの並び順。未知の値はエラーにする。
///
/// `duration` は動画だけ値がある。#95 で「長さ」のときは画像を対象外にしたため、
/// NULL は尺が未計測の動画だけになり実質ほぼ入らない。
/// それでも SQLite は `ASC` で NULL を先頭、`DESC` で末尾に並べるので、向きによって
/// NULL の位置は変わる。`IS NULL` の式を挟まず、索引の順序をそのまま満たせる
/// （#50: キーセットで全件ソートさせない）。
fn file_order_clause(sort: &str, dir: Option<&str>) -> Result<String> {
    let asc = file_sort_is_asc(sort, dir);
    let dir = if asc { "ASC" } else { "DESC" };
    Ok(match sort {
        "mtime" | "" => format!("f.mtime {dir}, f.id {dir}"),
        "name" => format!("f.name COLLATE NOCASE {dir}, f.id {dir}"),
        "size" => format!("f.bytes {dir}, f.id {dir}"),
        "duration" => format!("f.duration_ms {dir}, f.id {dir}"),
        other => return Err(IndexError::InvalidSort(other.to_string())),
    })
}

fn map_file(row: &Row<'_>) -> rusqlite::Result<FileRow> {
    Ok(FileRow {
        id: row.get(0)?,
        work_id: row.get(1)?,
        rel_path: row.get(2)?,
        name: row.get(3)?,
        kind: row.get(4)?,
        bytes: row.get(5)?,
        width: row.get(6)?,
        height: row.get(7)?,
        duration_ms: row.get(8)?,
        mtime: row.get(9)?,
        thumb_path: row.get(10)?,
        work_title: row.get(11)?,
        work_rel_path: row.get(12)?,
        root_id: row.get(13)?,
        position_ms: row.get(14)?,
        has_meta: row.get(15)?,
        thumb_state: row.get(16)?,
        thumb_error: row.get(17)?,
        favorite: row.get::<_, i64>(18)? != 0,
    })
}

/// ファイルモードの `WHERE` 句とプレースホルダ値を組み立てる（#43 で `find_files` から分離）。
fn file_filter_clause(filter: &FileFilter) -> (String, Vec<Value>) {
    // #8: 無効化したルートはファイルモードからも消す。
    let mut clauses: Vec<String> =
        vec!["w.root_id IN (SELECT id FROM roots WHERE enabled = 1)".to_string()];
    let mut values: Vec<Value> = Vec::new();

    // #46: `segments/` 配下（中間ファイル）は既定で出さない。
    if !filter.include_intermediate {
        clauses.push("f.is_intermediate = 0".to_string());
    }

    match filter.kind.as_deref() {
        Some("video") => clauses.push("f.kind = 'video'".to_string()),
        Some("image") => clauses.push("f.kind = 'image'".to_string()),
        _ => {}
    }
    // #95: 「長さ」で並べるときは、長さを持つファイルだけを見せる。
    // 画像は duration_ms が NULL なので対象外にする（件数・ページング・キーセットも
    // この `WHERE` を共有する）。
    if filter.sort == "duration" {
        clauses.push("f.kind = 'video'".to_string());
    }
    if let Some(root_id) = filter.root_id {
        clauses.push("w.root_id = ?".to_string());
        values.push(Value::Integer(root_id));
    }
    if let Some(work_id) = filter.work_id {
        clauses.push("w.id = ?".to_string());
        values.push(Value::Integer(work_id));
    }
    // #51: ファイル一覧の「お気に入り」は files.favorite で絞る（作品単位ではない）。
    match filter.favorite {
        Some(true) => clauses.push("f.favorite = 1".to_string()),
        Some(false) => clauses.push("f.favorite = 0".to_string()),
        None => {}
    }
    // #59 / #88: 管理画面のフォルダツリー。所属は `favorite_folder_items` だけが正。
    if let Some(folder_id) = filter.favorite_folder_id {
        clauses.push(
            "f.favorite = 1 AND EXISTS (
                SELECT 1 FROM favorite_folder_items i
                 WHERE i.file_id = f.id AND i.folder_id = ?)"
                .to_string(),
        );
        values.push(Value::Integer(folder_id));
    } else if filter.favorite_uncategorized {
        clauses.push(
            "f.favorite = 1 AND NOT EXISTS (
                SELECT 1 FROM favorite_folder_items i WHERE i.file_id = f.id)"
                .to_string(),
        );
    }
    // ファイル名検索と生成情報検索はどちらかに当たれば採用（UI の「生成情報も検索」用）
    let search_clause = search_pattern(filter.search.as_deref()).map(|pattern| {
        let clause = "(f.name LIKE ? ESCAPE '\\' OR f.rel_path LIKE ? ESCAPE '\\')".to_string();
        let clause_values = vec![Value::Text(pattern.clone()), Value::Text(pattern)];
        (clause, clause_values)
    });
    let meta = meta_filter_clause(filter.meta_query.as_deref(), "mf.id = f.id");
    match (search_clause, meta) {
        (Some((search_sql, search_values)), Some((meta_sql, meta_values))) => {
            clauses.push(format!("({search_sql} OR {meta_sql})"));
            values.extend(search_values);
            values.extend(meta_values);
        }
        (Some((search_sql, search_values)), None) => {
            clauses.push(search_sql);
            values.extend(search_values);
        }
        (None, Some((meta_sql, meta_values))) => {
            clauses.push(meta_sql);
            values.extend(meta_values);
        }
        (None, None) => {}
    }

    let where_sql = if clauses.is_empty() {
        "1 = 1".to_string()
    } else {
        clauses.join(" AND ")
    };
    (where_sql, values)
}

/// キーセット・ページングで使うファイル 1 行分のカーソル値。
struct FileCursor {
    id: i64,
    mtime: i64,
    name: String,
    bytes: i64,
    duration_ms: Option<i64>,
}

fn load_file_cursor(conn: &Connection, id: i64) -> Result<Option<FileCursor>> {
    Ok(conn
        .query_row(
            "SELECT id, mtime, name, bytes, duration_ms FROM files WHERE id = ?1",
            [id],
            |row| {
                Ok(FileCursor {
                    id: row.get(0)?,
                    mtime: row.get(1)?,
                    name: row.get(2)?,
                    bytes: row.get(3)?,
                    duration_ms: row.get(4)?,
                })
            },
        )
        .optional()?)
}

/// `after_id` の次から読むための条件と、ORDER BY を索引で満たすための索引名。
///
/// #96: 比較の向き（`>` / `<`）と `f.id` の同値割りの向きは `dir` に合わせる。
/// `dir` 未指定時の既定は `file_order_clause` と同じ（`name` は昇順、ほかは降順）。
fn file_keyset_clause(
    sort: &str,
    dir: Option<&str>,
    cursor: &FileCursor,
) -> (&'static str, String, Vec<Value>) {
    // 並び順は `file_order_clause` と 1 対 1。最後の `f.id` で同値を割る。
    let asc = file_sort_is_asc(sort, dir);
    let cmp = if asc { ">" } else { "<" };
    match sort {
        "name" => (
            "idx_files_name",
            format!(
                "(f.name COLLATE NOCASE {cmp} ? OR (f.name COLLATE NOCASE = ? AND f.id {cmp} ?))"
            ),
            vec![
                Value::Text(cursor.name.clone()),
                Value::Text(cursor.name.clone()),
                Value::Integer(cursor.id),
            ],
        ),
        "size" => (
            "idx_files_bytes",
            format!("(f.bytes, f.id) {cmp} (?, ?)"),
            vec![Value::Integer(cursor.bytes), Value::Integer(cursor.id)],
        ),
        // 尺の NULL は `ASC` で先頭、`DESC` で末尾（SQLite の仕様）。#95 により
        // `sort=duration` は画像を含まないので、NULL は「尺が未計測の動画」だけ。
        "duration" => match (asc, cursor.duration_ms) {
            // 昇順: NULL 群（先頭）を抜けたら、残りはすべて後続。
            (true, None) => (
                "idx_files_duration",
                "((f.duration_ms IS NULL AND f.id > ?) OR f.duration_ms IS NOT NULL)".to_string(),
                vec![Value::Integer(cursor.id)],
            ),
            (true, Some(value)) => (
                "idx_files_duration",
                "(f.duration_ms > ? OR (f.duration_ms = ? AND f.id > ?))".to_string(),
                vec![
                    Value::Integer(value),
                    Value::Integer(value),
                    Value::Integer(cursor.id),
                ],
            ),
            // 降順: NULL 群は末尾。NULL 群の中では id の降順が続く。
            (false, None) => (
                "idx_files_duration",
                "(f.duration_ms IS NULL AND f.id < ?)".to_string(),
                vec![Value::Integer(cursor.id)],
            ),
            (false, Some(value)) => (
                "idx_files_duration",
                "(f.duration_ms IS NULL
                  OR f.duration_ms < ? OR (f.duration_ms = ? AND f.id < ?))"
                    .to_string(),
                vec![
                    Value::Integer(value),
                    Value::Integer(value),
                    Value::Integer(cursor.id),
                ],
            ),
        },
        // `mtime` / 空（`file_order_clause` が未知の並び順を先に弾く）
        _ => (
            "idx_files_mtime",
            format!("(f.mtime, f.id) {cmp} (?, ?)"),
            vec![Value::Integer(cursor.mtime), Value::Integer(cursor.id)],
        ),
    }
}

/// ファイルモードの 1 ページ分の SQL（`LIMIT ? OFFSET ?` を含む）。
///
/// `index` はキーセット・ページングのときに ORDER BY を索引で満たすための指定。
/// これを付けないと SQLite は `works` 側から引いて全件ソートする（#50 で実測）。
fn file_page_sql(where_sql: &str, order: &str, index: Option<&str>) -> String {
    let hint = index
        .map(|name| format!(" INDEXED BY {name}"))
        .unwrap_or_default();
    format!(
        "SELECT f.id, f.work_id, f.rel_path, f.name, f.kind, f.bytes, f.width, f.height,
            f.duration_ms, f.mtime, f.thumb_path, w.title, w.rel_path, w.root_id,
            fp.position_ms, (f.meta_json IS NOT NULL AND f.meta_json <> '') AS has_meta,
            {} AS thumb_state, f.thumb_error, f.favorite
     FROM files f{hint} JOIN works w ON w.id = f.work_id
     LEFT JOIN file_positions fp ON fp.file_id = f.id
     WHERE {where_sql} ORDER BY {order} LIMIT ? OFFSET ?",
        thumb_state_sql("f")
    )
}

/// 1 ページ分の SQL とプレースホルダ値を組み立てる（#50 でキーセット対応）。
fn file_page_query(
    conn: &Connection,
    filter: &FileFilter,
    where_sql: &str,
    order: &str,
    mut values: Vec<Value>,
) -> Result<(String, Vec<Value>)> {
    let mut page_where = where_sql.to_string();
    let mut index: Option<&str> = None;

    if let Some(after_id) = filter.after_id.filter(|id| *id > 0) {
        match load_file_cursor(conn, after_id)? {
            Some(cursor) => {
                let (hint, clause, cursor_values) =
                    file_keyset_clause(&filter.sort, filter.dir.as_deref(), &cursor);
                index = Some(hint);
                page_where = format!("({page_where}) AND {clause}");
                values.extend(cursor_values);
            }
            // カーソルが消えていたら空ページ（総数だけ返す）
            None => {
                page_where = "0".to_string();
                values.clear();
            }
        }
    }

    let sql = file_page_sql(&page_where, order, index);
    values.push(Value::Integer(filter.limit.clamp(0, 1000)));
    values.push(Value::Integer(if filter.after_id.is_some() {
        0
    } else {
        filter.offset.max(0)
    }));
    Ok((sql, values))
}

/// テスト用: `find_files` が実際に使う SQL の `EXPLAIN QUERY PLAN`（#43）。
///
/// 計測テストだけでは「速いが `SCAN` している」状態を見逃すため、
/// クエリプランに `SCAN` が無いことをテストで確認する。
#[cfg(test)]
pub fn explain_find_files(conn: &Connection, filter: &FileFilter) -> Result<Vec<String>> {
    let order = file_order_clause(&filter.sort, filter.dir.as_deref())?;
    let (where_sql, values) = file_filter_clause(filter);
    let (sql, values) = file_page_query(conn, filter, &where_sql, &order, values)?;
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
    let rows = stmt.query_map(params_from_iter(values.iter()), |row| {
        row.get::<_, String>(3)
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// `files` を作品をまたいで直接ページングする（#21 のファイルモード）。
///
/// `limit` / `offset` で 600 件ずつ読み、`total` で仮想スクロールの行数を決める。
/// 65,000 件でも初回表示 300ms 以内に収まるよう、並び順の列には索引を張ってある。
///
/// #50: `after_id` を指定するとキーセット・ページングになる（`offset` は無視）。
/// 深いページでも先頭から読み飛ばさないため、件数によらず一定の時間で返る。
pub fn find_files(conn: &Connection, filter: &FileFilter) -> Result<FilePage> {
    match filter.kind.as_deref() {
        None | Some("") | Some("video") | Some("image") => {}
        Some(other) => return Err(IndexError::InvalidKind(other.to_string())),
    }
    let order = file_order_clause(&filter.sort, filter.dir.as_deref())?;

    let (where_sql, values) = file_filter_clause(filter);

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM files f JOIN works w ON w.id = f.work_id WHERE {where_sql}"),
        params_from_iter(values.iter()),
        |row| row.get(0),
    )?;

    let (sql, values) = file_page_query(conn, filter, &where_sql, &order, values)?;

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values.iter()), map_file)?;
    let files = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(FilePage { files, total })
}

/// 作品 1 件のヘッダ情報（ファイル一覧を含まない）。#5 の作品詳細で使う。
pub fn get_work_info(conn: &Connection, work_id: i64) -> Result<Option<WorkInfo>> {
    let sql = format!(
        "SELECT {} FROM works w
         LEFT JOIN files cf ON cf.id = w.cover_file_id
         LEFT JOIN marks m ON m.work_id = w.id
         WHERE w.id = ?1",
        work_select()
    );
    let mut stmt = conn.prepare(&sql)?;
    let work = stmt.query_row([work_id], map_work).optional()?;
    let Some(work) = work else {
        return Ok(None);
    };

    let (root_label, root_real_path): (String, String) = conn.query_row(
        "SELECT label, real_path FROM roots WHERE id = ?1",
        [work.root_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    Ok(Some(WorkInfo {
        work,
        root_label,
        root_real_path,
    }))
}

/// 作品 1 件とファイル一覧。
///
/// #46: 既定では中間ファイル（`segments/`）を含めない。設定「中間ファイルも
/// 表示する」が ON のときは [`get_work_with`] を使う。
pub fn get_work(conn: &Connection, work_id: i64) -> Result<Option<WorkDetail>> {
    get_work_with(conn, work_id, false)
}

/// 作品 1 件とファイル一覧（`include_intermediate` で中間ファイルの扱いを選ぶ）。
pub fn get_work_with(
    conn: &Connection,
    work_id: i64,
    include_intermediate: bool,
) -> Result<Option<WorkDetail>> {
    let Some(info) = get_work_info(conn, work_id)? else {
        return Ok(None);
    };

    let intermediate = if include_intermediate {
        ""
    } else {
        " AND f.is_intermediate = 0"
    };
    let sql = format!(
        "SELECT f.id, f.work_id, f.rel_path, f.name, f.kind, f.bytes, f.width, f.height,
            f.duration_ms, f.mtime, f.thumb_path, fp.position_ms
     FROM files f LEFT JOIN file_positions fp ON fp.file_id = f.id
     WHERE f.work_id = ?1{intermediate} ORDER BY f.name COLLATE NOCASE"
    );
    let mut file_stmt = conn.prepare(&sql)?;
    let files = file_stmt
        .query_map([work_id], |row| {
            Ok(FileEntry {
                id: row.get(0)?,
                work_id: row.get(1)?,
                rel_path: row.get(2)?,
                name: row.get(3)?,
                kind: row.get(4)?,
                bytes: row.get(5)?,
                width: row.get(6)?,
                height: row.get(7)?,
                duration_ms: row.get(8)?,
                mtime: row.get(9)?,
                thumb_path: row.get(10)?,
                position_ms: row.get(11)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(Some(WorkDetail {
        work: info.work,
        root_label: info.root_label,
        root_real_path: info.root_real_path,
        files,
    }))
}

/// ルートの実体パスと相対パスから絶対パスを組み立てる。
pub fn join_root(root_real_path: &str, rel_path: &str) -> PathBuf {
    join_root_path(Path::new(root_real_path), rel_path)
}

/// `files.id` から実ファイルの絶対パスを引く（#5 のメディア配信・エクスプローラ用）。
///
/// UI からはパスを渡さず ID だけを受け取るための入口。登録ルート外のパスは
/// 索引に存在しないので、ここで返るパスは走査済みのものだけになる。
pub fn file_absolute_path(conn: &Connection, file_id: i64) -> Result<Option<PathBuf>> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT r.real_path, f.rel_path
             FROM files f
             JOIN works w ON w.id = f.work_id
             JOIN roots r ON r.id = w.root_id
             WHERE f.id = ?1",
            [file_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(root, rel)| join_root(&root, &rel)))
}

/// `files.id` から UI に渡すフルパス文字列を引く（#24）。
///
/// 解決方法は [`file_absolute_path`] と同じ（ルートの実パス + 相対パス）。
/// コピー用に `String` で返すだけで、UI 側ではパスを組み立てない。
pub fn file_absolute_path_text(conn: &Connection, file_id: i64) -> Result<Option<String>> {
    Ok(file_absolute_path(conn, file_id)?.map(|path| path.to_string_lossy().into_owned()))
}

/// `works.id` から作品フォルダの絶対パスを引く。
pub fn work_absolute_path(conn: &Connection, work_id: i64) -> Result<Option<PathBuf>> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT r.real_path, w.rel_path
             FROM works w JOIN roots r ON r.id = w.root_id
             WHERE w.id = ?1",
            [work_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(root, rel)| join_root(&root, &rel)))
}

// ---------------------------------------------------------------------------
// 削除（#15）
// ---------------------------------------------------------------------------

/// 削除対象 1 件のスナップショット。
///
/// 実ファイルを消す前に読む。削除成功後に `files` / `works` から行を消し、
/// Undo（ゴミ箱から復元）で同じ行を戻せるようにするための控え。
#[derive(Debug, Clone)]
pub struct FileSnapshot {
    pub id: i64,
    pub work_id: i64,
    pub root_id: i64,
    /// ルートの実体パス（`roots.real_path`）。パス検証とサムネイルキャッシュのキーに使う。
    pub root_real_path: String,
    pub work_rel_path: String,
    pub work_title: String,
    pub work_kind: String,
    pub rel_path: String,
    pub name: String,
    pub kind: String,
    pub bytes: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_ms: Option<i64>,
    pub mtime: i64,
    pub volume_serial: Option<i64>,
    pub file_index: Option<i64>,
    pub thumb_path: Option<String>,
    /// #46: `segments/` 配下の中間ファイルか（Undo で同じ状態に戻す）。
    pub is_intermediate: bool,
    /// #51: ファイルのお気に入りか（Undo で★を失わないよう控える）。
    pub favorite: bool,
}

/// `remove_file_rows` の結果。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RemovedRows {
    pub files: u64,
    pub works: u64,
}

fn placeholders(count: usize) -> String {
    (1..=count)
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// id の重複を落とす（UI の選択で同じ id が 2 回来ても 1 回だけ消す）。
pub fn unique_ids(ids: &[i64]) -> Vec<i64> {
    let mut seen = std::collections::HashSet::new();
    ids.iter().copied().filter(|id| seen.insert(*id)).collect()
}

/// `files.id` の一覧から削除用のスナップショットを引く（入力順・不明 id は含めない）。
pub fn file_snapshots(conn: &Connection, ids: &[i64]) -> Result<Vec<FileSnapshot>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "SELECT f.id, f.work_id, w.root_id, r.real_path, w.rel_path, w.title, w.kind,
            f.rel_path, f.name, f.kind, f.bytes, f.width, f.height, f.duration_ms,
            f.mtime, f.volume_serial, f.file_index, f.thumb_path, f.is_intermediate,
            f.favorite
     FROM files f
     JOIN works w ON w.id = f.work_id
     JOIN roots r ON r.id = w.root_id
     WHERE f.id IN ({})",
        placeholders(ids.len())
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(ids.iter()), |row| {
        Ok(FileSnapshot {
            id: row.get(0)?,
            work_id: row.get(1)?,
            root_id: row.get(2)?,
            root_real_path: row.get(3)?,
            work_rel_path: row.get(4)?,
            work_title: row.get(5)?,
            work_kind: row.get(6)?,
            rel_path: row.get(7)?,
            name: row.get(8)?,
            kind: row.get(9)?,
            bytes: row.get(10)?,
            width: row.get(11)?,
            height: row.get(12)?,
            duration_ms: row.get(13)?,
            mtime: row.get(14)?,
            volume_serial: row.get(15)?,
            file_index: row.get(16)?,
            thumb_path: row.get(17)?,
            is_intermediate: row.get::<_, i64>(18)? != 0,
            favorite: row.get::<_, i64>(19)? != 0,
        })
    })?;
    let by_id: std::collections::HashMap<i64, FileSnapshot> = rows
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|snapshot| (snapshot.id, snapshot))
        .collect();
    Ok(ids.iter().filter_map(|id| by_id.get(id).cloned()).collect())
}

/// 作品 1 件に属する全ファイル id（UI は作品 id だけを渡す）。
///
/// #46: 既定では中間ファイルを含めない（見えていない素材をまとめて消さない）。
pub fn work_file_ids(conn: &Connection, work_ids: &[i64]) -> Result<Vec<i64>> {
    work_file_ids_with(conn, work_ids, false)
}

/// 作品 1 件に属するファイル id（`include_intermediate` で中間ファイルを選ぶ）。
pub fn work_file_ids_with(
    conn: &Connection,
    work_ids: &[i64],
    include_intermediate: bool,
) -> Result<Vec<i64>> {
    if work_ids.is_empty() {
        return Ok(Vec::new());
    }
    let intermediate = if include_intermediate {
        ""
    } else {
        " AND is_intermediate = 0"
    };
    let sql = format!(
        "SELECT id FROM files WHERE work_id IN ({}){intermediate}
         ORDER BY work_id, name COLLATE NOCASE, id",
        placeholders(work_ids.len())
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(work_ids.iter()), |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

// ---------------------------------------------------------------------------
// 移動（#57）
// ---------------------------------------------------------------------------

/// 作品フォルダの移動に必要な、移動元の情報。
///
/// UI からは `work_id` と移動先の `root_id` だけを受け取り、パスは必ずここから引く
/// （#15 の削除と同じ「任意パスを渡せない」方針）。
#[derive(Debug, Clone)]
pub struct WorkMoveSource {
    pub work_id: i64,
    pub root_id: i64,
    pub root_label: String,
    pub root_real_path: String,
    pub rel_path: String,
    pub title: String,
    pub file_count: i64,
    pub total_bytes: i64,
}

/// 移動元の作品 1 件を引く（見つからなければ `None`）。
pub fn work_move_source(conn: &Connection, work_id: i64) -> Result<Option<WorkMoveSource>> {
    Ok(conn
        .query_row(
            "SELECT w.id, w.root_id, r.label, r.real_path, w.rel_path, w.title,
                w.file_count, w.total_bytes
         FROM works w
         JOIN roots r ON r.id = w.root_id
         WHERE w.id = ?1",
            [work_id],
            |row| {
                Ok(WorkMoveSource {
                    work_id: row.get(0)?,
                    root_id: row.get(1)?,
                    root_label: row.get(2)?,
                    root_real_path: row.get(3)?,
                    rel_path: row.get(4)?,
                    title: row.get(5)?,
                    file_count: row.get(6)?,
                    total_bytes: row.get(7)?,
                })
            },
        )
        .optional()?)
}

/// 移動先ルートに同じ相対パスの作品が既にあるか（大文字小文字は無視）。
pub fn work_rel_exists(conn: &Connection, root_id: i64, rel_path: &str) -> Result<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM works WHERE root_id = ?1 AND rel_path = ?2 COLLATE NOCASE",
        params![root_id, rel_path],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

/// 実ファイルの移動後に `works` / `files` の索引を移動先へ付け替える。
///
/// - `works.root_id` / `works.rel_path` / `works.title` を更新
/// - `files.rel_path` は移動前の作品パス接頭辞を落として、新しい接頭辞を付ける
///   （例: `旧作品\001.png` → `新作品\001.png`）
///
/// `rel_path` は Windows の区切り文字（`\`）で保存されているため、
/// 文字数で接頭辞を落とす（SQLite の `substr` は文字単位）。
pub fn apply_work_move(
    conn: &mut Connection,
    work_id: i64,
    target_root_id: i64,
    old_rel_path: &str,
    new_rel_path: &str,
    new_title: &str,
) -> Result<u64> {
    let transaction = conn.transaction()?;
    transaction.execute(
        "UPDATE works SET root_id = ?1, rel_path = ?2, title = ?3, updated_at = ?4
         WHERE id = ?5",
        params![target_root_id, new_rel_path, new_title, now_ms(), work_id],
    )?;

    let prefix_chars = old_rel_path.chars().count() as i64;
    let files = transaction.execute(
        "UPDATE files SET rel_path = ?1 || substr(rel_path, ?2)
         WHERE work_id = ?3",
        params![new_rel_path, prefix_chars + 1, work_id],
    )?;

    transaction.commit()?;
    Ok(files as u64)
}

/// 残ったファイルから作品の集計列を取り直す（#2 の走査と同じ計算）。
fn recompute_works(conn: &Connection, work_ids: &[i64]) -> Result<()> {
    if work_ids.is_empty() {
        return Ok(());
    }
    // ?1 = updated_at、?2.. = work id
    let ids = (0..work_ids.len())
        .map(|index| format!("?{}", index + 2))
        .collect::<Vec<_>>()
        .join(", ");
    let mut values = vec![Value::Integer(now_ms())];
    values.extend(work_ids.iter().map(|id| Value::Integer(*id)));

    conn.execute(
        &format!(
            "UPDATE works SET
           file_count = COALESCE(
             NULLIF((SELECT COUNT(*) FROM files
                      WHERE files.work_id = works.id AND files.is_intermediate = 0), 0),
             (SELECT COUNT(*) FROM files WHERE files.work_id = works.id)),
           total_bytes = COALESCE(
             NULLIF((SELECT SUM(bytes) FROM files
                      WHERE files.work_id = works.id AND files.is_intermediate = 0), 0),
             (SELECT COALESCE(SUM(bytes), 0) FROM files WHERE files.work_id = works.id)),
           mtime = (SELECT COALESCE(MAX(mtime), works.mtime) FROM files WHERE files.work_id = works.id),
           kind = CASE
             WHEN EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id
                           AND files.is_intermediate = 0 AND files.kind = 'image')
              AND EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id
                           AND files.is_intermediate = 0 AND files.kind = 'video') THEN 'mixed'
             WHEN EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id
                           AND files.is_intermediate = 0 AND files.kind = 'video') THEN 'video'
             WHEN EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id
                           AND files.is_intermediate = 0) THEN 'image'
             WHEN EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id
                           AND files.kind = 'video') THEN 'video'
             ELSE 'image'
           END,
           updated_at = ?1
         WHERE id IN ({ids})"
        ),
        params_from_iter(values.iter()),
    )?;

    refresh_covers(conn)?;
    Ok(())
}

/// 削除が成功したファイル行を消し、空になった作品も消す。
///
/// 残ったファイルがある作品は `file_count` / `total_bytes` / `mtime` / `kind` /
/// カバーを計算し直す。実ファイルの削除に成功した id だけを渡すこと。
pub fn remove_file_rows(conn: &mut Connection, ids: &[i64]) -> Result<RemovedRows> {
    let ids = unique_ids(ids);
    if ids.is_empty() {
        return Ok(RemovedRows::default());
    }
    let transaction = conn.transaction()?;
    let list = placeholders(ids.len());

    let work_ids: Vec<i64> = {
        let sql = format!("SELECT DISTINCT work_id FROM files WHERE id IN ({list})");
        let mut stmt = transaction.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(ids.iter()), |row| row.get(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let files = transaction.execute(
        &format!("DELETE FROM files WHERE id IN ({list})"),
        params_from_iter(ids.iter()),
    )? as u64;

    let mut works = 0u64;
    if !work_ids.is_empty() {
        let work_list = placeholders(work_ids.len());
        works = transaction.execute(
            &format!(
                "DELETE FROM works WHERE id IN ({work_list})
             AND NOT EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id)"
            ),
            params_from_iter(work_ids.iter()),
        )? as u64;
        recompute_works(&transaction, &work_ids)?;
    }

    transaction.commit()?;
    Ok(RemovedRows { files, works })
}

// ---------------------------------------------------------------------------
// 索引と実体の突き合わせ（#54）
// ---------------------------------------------------------------------------

/// 起動時に全件を突き合わせる上限（これ以下なら毎回、超えたら間引く）。
///
/// 1,500 件で 1 秒以内に収まることを前提に、数百万件の索引で起動のたびに
/// 全ファイルを stat しないためのしきい値。
pub const RECONCILE_FULL_CHECK_LIMIT: u64 = 20_000;

/// 上限を超えた索引で、前回の突き合わせからこの時間が経つまで再実行しない。
pub const RECONCILE_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

/// 前回の突き合わせ完了時刻（ms）を `meta` に保存するキー。
pub const RECONCILE_META_KEY: &str = "missing_checked_at";

/// 1 回の DELETE で扱う id 数（SQLite のパラメータ上限に余裕を持たせる）。
const RECONCILE_CHUNK: usize = 500;

/// 実体なしで除去した 1 ルート分の件数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MissingRemovalCount {
    pub root_id: i64,
    pub removed: u64,
}

/// [`reconcile_missing`] の結果。
#[derive(Debug, Clone, Default, Serialize)]
pub struct ReconcileReport {
    /// 実体を確認したファイル数（ルートが見つからない分は含めない）。
    pub checked: u64,
    /// 索引から外したファイル数。
    pub removed: u64,
    /// ルートごとの除去件数。
    pub roots: Vec<MissingRemovalCount>,
    /// 件数が多いため今回は間引いた（何もしなかった）。
    pub skipped: bool,
    pub duration_ms: u64,
}

/// 索引と実体を突き合わせ、存在しないファイルの行を索引から外す（#54）。
///
/// - ルートの実パス自体が無い（ドライブ未接続・移動）場合は、そのルートを**触らない**。
///   読み取り不能なだけで索引を消さないため。
/// - 除去した作品は [`remove_file_rows`] が `file_count` / `total_bytes` / `kind` と
///   カバーを再計算し、空になった作品を削除する。
/// - `force = false` のとき、索引が [`RECONCILE_FULL_CHECK_LIMIT`] を超えていて
///   前回から [`RECONCILE_INTERVAL_MS`] 未満なら `skipped = true` を返す。
///
/// `scan_runs` への記録は呼び出し側が [`record_missing_removed`] で行う
/// （走査中は現在の走査結果にまとめて書くため）。
pub fn reconcile_missing(conn: &mut Connection, force: bool) -> Result<ReconcileReport> {
    let started = Instant::now();
    let total: i64 = conn.query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))?;
    let total = total.max(0) as u64;

    if !force && total > RECONCILE_FULL_CHECK_LIMIT {
        let last = get_meta(conn, RECONCILE_META_KEY)?.and_then(|value| value.parse::<i64>().ok());
        if last.is_some_and(|last| now_ms().saturating_sub(last) < RECONCILE_INTERVAL_MS) {
            return Ok(ReconcileReport {
                skipped: true,
                duration_ms: started.elapsed().as_millis() as u64,
                ..ReconcileReport::default()
            });
        }
    }

    let mut missing: Vec<(i64, i64)> = Vec::new();
    let mut checked = 0u64;
    let mut root_presence: HashMap<i64, (bool, String)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT f.id, w.root_id, r.real_path, f.rel_path
               FROM files f
               JOIN works w ON w.id = f.work_id
               JOIN roots r ON r.id = w.root_id
              ORDER BY f.id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let file_id: i64 = row.get(0)?;
            let root_id: i64 = row.get(1)?;
            let root_real: String = row.get(2)?;
            let rel_path: String = row.get(3)?;

            let (root_exists, root_path) = root_presence
                .entry(root_id)
                .or_insert_with(|| (Path::new(&root_real).is_dir(), root_real.clone()));
            if !*root_exists {
                // ドライブ未接続など。実体が無いのではなく「読めない」ので残す。
                continue;
            }

            checked += 1;
            if !join_root(root_path, &rel_path).is_file() {
                missing.push((file_id, root_id));
            }
        }
    }

    let mut counts: HashMap<i64, u64> = HashMap::new();
    let mut removed = 0u64;
    for chunk in missing.chunks(RECONCILE_CHUNK) {
        let ids: Vec<i64> = chunk.iter().map(|(id, _)| *id).collect();
        let result = remove_file_rows(conn, &ids)?;
        removed += result.files;
        if result.files > 0 {
            for (_, root_id) in chunk {
                *counts.entry(*root_id).or_default() += 1;
            }
        }
    }

    set_meta(conn, RECONCILE_META_KEY, &now_ms().to_string())?;
    let mut roots: Vec<MissingRemovalCount> = counts
        .into_iter()
        .map(|(root_id, removed)| MissingRemovalCount { root_id, removed })
        .collect();
    roots.sort_by_key(|entry| entry.root_id);

    Ok(ReconcileReport {
        checked,
        removed,
        roots,
        skipped: false,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// 実体が無ければ 1 件だけ索引から外す（ファイルを開いたとき用・#54）。
///
/// 実体がある / ルートが読めない（未接続）なら何もせず `false`。
/// 除去したときは最新の `scan_runs` に件数を足す。
pub fn remove_missing_file(conn: &mut Connection, file_id: i64) -> Result<bool> {
    let row: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT w.root_id, r.real_path, f.rel_path
               FROM files f
               JOIN works w ON w.id = f.work_id
               JOIN roots r ON r.id = w.root_id
              WHERE f.id = ?1",
            [file_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((root_id, root_real, rel_path)) = row else {
        return Ok(false);
    };
    if !Path::new(&root_real).is_dir() {
        return Ok(false);
    }
    if join_root(&root_real, &rel_path).is_file() {
        return Ok(false);
    }

    let result = remove_file_rows(conn, &[file_id])?;
    if result.files > 0 {
        record_missing_removed(
            conn,
            &[MissingRemovalCount {
                root_id,
                removed: result.files,
            }],
        )?;
        return Ok(true);
    }
    Ok(false)
}

/// ルートごとの「実体なしで除去した件数」を、そのルートの最新の `scan_runs` に足す。
///
/// 起動時の突き合わせやオープン時の除去には走査中の `run_id` が無いため、
/// 直近の走査結果へ記録する（新しい走査行は作らない = 「最終走査」を汚さない）。
pub fn record_missing_removed(conn: &Connection, counts: &[MissingRemovalCount]) -> Result<()> {
    for count in counts {
        if count.removed == 0 {
            continue;
        }
        conn.execute(
            "UPDATE scan_runs SET missing_removed = missing_removed + ?1
              WHERE id = (SELECT id FROM scan_runs
                           WHERE root_id = ?2 ORDER BY id DESC LIMIT 1)",
            params![count.removed as i64, count.root_id],
        )?;
    }
    Ok(())
}

/// Undo 用: 削除前のスナップショットから `works` / `files` の行を戻す。
///
/// 実ファイルが既に戻っている前提。既存の行（同じ作品・相対パス）は触らない。
/// 返り値は挿入できたファイル行数。
pub fn restore_file_snapshots(conn: &mut Connection, snapshots: &[FileSnapshot]) -> Result<u64> {
    if snapshots.is_empty() {
        return Ok(0);
    }
    let transaction = conn.transaction()?;
    let mut work_ids: Vec<i64> = Vec::new();
    let mut inserted = 0u64;

    for snapshot in snapshots {
        transaction.execute(
            "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, 0, ?5, ?5, ?5)
             ON CONFLICT(root_id, rel_path) DO NOTHING",
            params![
                snapshot.root_id,
                snapshot.work_rel_path,
                snapshot.work_title,
                snapshot.work_kind,
                snapshot.mtime,
            ],
        )?;
        let work_id: i64 = transaction.query_row(
            "SELECT id FROM works WHERE root_id = ?1 AND rel_path = ?2",
            params![snapshot.root_id, snapshot.work_rel_path],
            |row| row.get(0),
        )?;
        if !work_ids.contains(&work_id) {
            work_ids.push(work_id);
        }

        inserted += transaction.execute(
            "INSERT INTO files(work_id, rel_path, name, kind, bytes, width, height, duration_ms,
                mtime, volume_serial, file_index, thumb_path, is_intermediate, favorite)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(work_id, rel_path) DO NOTHING",
            params![
                work_id,
                snapshot.rel_path,
                snapshot.name,
                snapshot.kind,
                snapshot.bytes,
                snapshot.width,
                snapshot.height,
                snapshot.duration_ms,
                snapshot.mtime,
                snapshot.volume_serial,
                snapshot.file_index,
                // Undo 時はキャッシュを消しているので、次の生成で作り直す。
                Option::<String>::None,
                snapshot.is_intermediate as i64,
                snapshot.favorite as i64,
            ],
        )? as u64;
    }

    recompute_works(&transaction, &work_ids)?;
    transaction.commit()?;
    Ok(inserted)
}

/// 動画の再生位置を保存する（#5）。`position_ms <= 0` なら削除して「最初から」に戻す。
pub fn save_file_position(
    conn: &Connection,
    file_id: i64,
    position_ms: i64,
    duration_ms: Option<i64>,
) -> Result<()> {
    if position_ms <= 0 {
        return clear_file_position(conn, file_id);
    }
    conn.execute(
        "INSERT INTO file_positions(file_id, position_ms, duration_ms, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(file_id) DO UPDATE SET
           position_ms = excluded.position_ms,
           duration_ms = excluded.duration_ms,
           updated_at = excluded.updated_at",
        params![file_id, position_ms, duration_ms, now_ms()],
    )?;
    Ok(())
}

/// 動画の再生位置を読む（#5）。未保存なら `None`。
pub fn get_file_position(conn: &Connection, file_id: i64) -> Result<Option<FilePosition>> {
    let position = conn
        .query_row(
            "SELECT file_id, position_ms, duration_ms, updated_at
             FROM file_positions WHERE file_id = ?1",
            [file_id],
            |row| {
                Ok(FilePosition {
                    file_id: row.get(0)?,
                    position_ms: row.get(1)?,
                    duration_ms: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            },
        )
        .optional()?;
    Ok(position)
}

/// 再生位置を消す（「最初から再生」）。
pub fn clear_file_position(conn: &Connection, file_id: i64) -> Result<()> {
    conn.execute("DELETE FROM file_positions WHERE file_id = ?1", [file_id])?;
    Ok(())
}

/// ライブラリ全体の集計（UI の「作品数・ファイル数・最終走査」）。
pub fn library_stats(conn: &Connection) -> Result<LibraryStats> {
    // #8: 無効化したルートは集計からも外す（ライブラリの見た目と一致させる）。
    let (roots, works, files, total_bytes) = conn.query_row(
        "SELECT
       (SELECT COUNT(*) FROM roots WHERE enabled = 1),
       (SELECT COUNT(*) FROM works w JOIN roots r ON r.id = w.root_id WHERE r.enabled = 1),
       (SELECT COUNT(*) FROM files f
          JOIN works w ON w.id = f.work_id
          JOIN roots r ON r.id = w.root_id
         WHERE r.enabled = 1),
       (SELECT COALESCE(SUM(f.bytes), 0) FROM files f
          JOIN works w ON w.id = f.work_id
          JOIN roots r ON r.id = w.root_id
         WHERE r.enabled = 1)",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )?;

    let (last_scan_at, last_scan_status): (Option<i64>, Option<String>) = conn.query_row(
        "SELECT MAX(s.finished_at),
            (SELECT s2.status FROM scan_runs s2
               JOIN roots r ON r.id = s2.root_id
              WHERE r.enabled = 1
              ORDER BY s2.id DESC LIMIT 1)
     FROM scan_runs s
     JOIN roots r ON r.id = s.root_id
     WHERE r.enabled = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    Ok(LibraryStats {
        roots,
        works,
        files,
        total_bytes,
        last_scan_at,
        last_scan_status,
    })
}

/// 作品をまたいだファイル名検索（FTS5）。#4 以降の検索画面で使う。
///
/// #46: 既定では中間ファイル（`segments/`）を検索結果に出さない。
pub fn search_files(conn: &Connection, query: &str, limit: i64) -> Result<Vec<FileEntry>> {
    search_files_with(conn, query, limit, false)
}

/// 作品をまたいだファイル名検索（中間ファイルの扱いを選べる版・#46）。
pub fn search_files_with(
    conn: &Connection,
    query: &str,
    limit: i64,
    include_intermediate: bool,
) -> Result<Vec<FileEntry>> {
    let intermediate = if include_intermediate {
        ""
    } else {
        " AND f.is_intermediate = 0"
    };
    let sql = format!(
        "SELECT f.id, f.work_id, f.rel_path, f.name, f.kind, f.bytes,
            f.width, f.height, f.duration_ms, f.mtime, f.thumb_path, fp.position_ms
     FROM files_fts
     JOIN files f ON f.id = files_fts.rowid
     JOIN works w ON w.id = f.work_id
     JOIN roots r ON r.id = w.root_id
     LEFT JOIN file_positions fp ON fp.file_id = f.id
     WHERE files_fts MATCH ?1 AND r.enabled = 1{intermediate}
     ORDER BY rank LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![query, limit.max(0)], |row| {
        Ok(FileEntry {
            id: row.get(0)?,
            work_id: row.get(1)?,
            rel_path: row.get(2)?,
            name: row.get(3)?,
            kind: row.get(4)?,
            bytes: row.get(5)?,
            width: row.get(6)?,
            height: row.get(7)?,
            duration_ms: row.get(8)?,
            mtime: row.get(9)?,
            thumb_path: row.get(10)?,
            position_ms: row.get(11)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

// ---------------------------------------------------------------------------
// 生成メタデータ（#60）
// ---------------------------------------------------------------------------

/// 抽出済みの生成情報をキャッシュし、FTS を入れ替える。
///
/// `meta` が `None` のときは空文字を保存する（「抽出したが無かった」）。
/// これで毎回の索引で同じファイルを読み直さない。
pub fn save_file_meta(
    conn: &Connection,
    file_id: i64,
    mtime: i64,
    meta: Option<&crate::meta::GenerationMeta>,
) -> Result<()> {
    let json = meta
        .and_then(|meta| serde_json::to_string(meta).ok())
        .unwrap_or_default();
    conn.execute(
        "UPDATE files SET meta_json = ?2, meta_mtime = ?3 WHERE id = ?1",
        params![file_id, json, mtime],
    )?;
    conn.execute("DELETE FROM files_meta_fts WHERE file_id = ?1", [file_id])?;
    if let Some(meta) = meta {
        conn.execute(
            "INSERT INTO files_meta_fts(file_id, prompt, negative_prompt, model, loras)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                file_id,
                meta.prompt.as_deref().unwrap_or(""),
                meta.negative_prompt.as_deref().unwrap_or(""),
                meta.model.as_deref().unwrap_or(""),
                meta.loras.join("\n"),
            ],
        )?;
    }
    Ok(())
}

/// キャッシュ済みの生成情報（`meta_json` / `meta_mtime` / 現在の `mtime`）。
pub type CachedFileMeta = (Option<String>, Option<i64>, i64);

/// キャッシュ済みの生成情報。
pub fn cached_file_meta(conn: &Connection, file_id: i64) -> Result<Option<CachedFileMeta>> {
    Ok(conn
        .query_row(
            "SELECT meta_json, meta_mtime, mtime FROM files WHERE id = ?1",
            [file_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?)
}

/// まだ抽出していない（またはファイルが更新された）ファイルを返す。
///
/// #60 の遅延抽出。`limit` 件ずつ読み、`index_meta` が実ファイルから読む。
pub fn pending_meta_files(conn: &Connection, limit: i64) -> Result<Vec<PendingMetaFile>> {
    let mut stmt = conn.prepare(
        "SELECT f.id, r.real_path, f.rel_path, f.mtime
           FROM files f
           JOIN works w ON w.id = f.work_id
           JOIN roots r ON r.id = w.root_id
          WHERE r.enabled = 1
            AND (f.meta_mtime IS NULL OR f.meta_mtime <> f.mtime)
          ORDER BY f.id
          LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit.max(0)], |row| {
        let real_path: String = row.get(1)?;
        let rel_path: String = row.get(2)?;
        Ok(PendingMetaFile {
            file_id: row.get(0)?,
            path: join_root(&real_path, &rel_path),
            mtime: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// まだ抽出していないファイルの件数。
pub fn pending_meta_count(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM files f
           JOIN works w ON w.id = f.work_id
           JOIN roots r ON r.id = w.root_id
          WHERE r.enabled = 1
            AND (f.meta_mtime IS NULL OR f.meta_mtime <> f.mtime)",
        [],
        |row| row.get(0),
    )?)
}

fn map_meta_hit(row: &Row<'_>) -> rusqlite::Result<FileMetaHit> {
    Ok(FileMetaHit {
        file_id: row.get(0)?,
        work_id: row.get(1)?,
        work_title: row.get(2)?,
        name: row.get(3)?,
        rel_path: row.get(4)?,
        kind: row.get(5)?,
        snippet: row.get(6)?,
    })
}

/// 生成メタデータを検索する（#60）。
///
/// FTS5 を先に引き、ヒットが無ければ生 JSON への `LIKE` に落とす。
/// どちらも無効化ルートは除外する。壊れた JSON は `LIKE` の対象になるだけで、
/// JSON としてパースしないため落ちない。
///
/// #46: 既定では中間ファイル（`segments/`）を検索結果に出さない。
pub fn search_meta(conn: &Connection, query: &str, limit: i64) -> Result<Vec<FileMetaHit>> {
    search_meta_with(conn, query, limit, false)
}

/// 生成メタデータの検索（中間ファイルの扱いを選べる版・#46）。
pub fn search_meta_with(
    conn: &Connection,
    query: &str,
    limit: i64,
    include_intermediate: bool,
) -> Result<Vec<FileMetaHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(0, 1000);
    let intermediate = if include_intermediate {
        ""
    } else {
        " AND f.is_intermediate = 0"
    };

    if let Some(match_query) = fts_match_query(trimmed) {
        let sql = format!(
            "SELECT f.id, f.work_id, w.title, f.name, f.rel_path, f.kind,
                snippet(files_meta_fts, -1, '[', ']', '…', 16) AS snip
           FROM files_meta_fts
           JOIN files f ON f.id = files_meta_fts.file_id
           JOIN works w ON w.id = f.work_id
           JOIN roots r ON r.id = w.root_id
          WHERE files_meta_fts MATCH ?1 AND r.enabled = 1{intermediate}
          ORDER BY rank, f.id
          LIMIT ?2"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![match_query, limit], map_meta_hit)?;
        let hits = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        if !hits.is_empty() {
            return Ok(hits);
        }
    }

    let Some(pattern) = search_pattern(Some(trimmed)) else {
        return Ok(Vec::new());
    };
    let sql = format!(
        "SELECT f.id, f.work_id, w.title, f.name, f.rel_path, f.kind,
            substr(f.meta_json, 1, 160) AS snip
       FROM files f
       JOIN works w ON w.id = f.work_id
       JOIN roots r ON r.id = w.root_id
      WHERE r.enabled = 1{intermediate}
        AND f.meta_json IS NOT NULL AND f.meta_json <> ''
        AND f.meta_json LIKE ?1 ESCAPE '\\'
      ORDER BY f.mtime DESC, f.id DESC
      LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![pattern, limit], map_meta_hit)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 生成メタデータの付与率（#60）。`meta_report` の実体。
pub fn meta_report(conn: &Connection) -> Result<MetaReport> {
    let (total, with_meta): (i64, i64) = conn.query_row(
        "SELECT COUNT(*),
            COALESCE(SUM(CASE WHEN f.meta_json IS NOT NULL AND f.meta_json <> '' THEN 1 ELSE 0 END), 0)
       FROM files f
       JOIN works w ON w.id = f.work_id
       JOIN roots r ON r.id = w.root_id
      WHERE r.enabled = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let mut stmt = conn.prepare(
        "SELECT r.id, r.label, COUNT(f.id),
            COALESCE(SUM(CASE WHEN f.meta_json IS NOT NULL AND f.meta_json <> '' THEN 1 ELSE 0 END), 0)
       FROM roots r
       LEFT JOIN works w ON w.root_id = r.id
       LEFT JOIN files f ON f.work_id = w.id
      WHERE r.enabled = 1
      GROUP BY r.id
      ORDER BY r.label COLLATE NOCASE, r.id",
    )?;
    let by_root = stmt
        .query_map([], |row| {
            Ok(MetaRootReport {
                root_id: row.get(0)?,
                label: row.get(1)?,
                total: row.get(2)?,
                with_meta: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(MetaReport {
        total,
        with_meta,
        without_meta: total - with_meta,
        by_root,
    })
}

/// 作品カバーを「完成品（`final_long` など）→ 最初の動画 → 最初の画像 →
/// 先頭ファイル」の順で選び直す。走査後（`scan.rs`）とマイグレーションで使う。
///
/// #46: 中間ファイル（`segments/`）は既定で一覧に出ないので、カバーにも使わない。
/// 1 セグメントのシーンでは `seg00` と `final_long` がほぼ同じ映像になるため、
/// 名前が `final` で始まる完成品を最優先にする。
pub fn refresh_covers(conn: &Connection) -> Result<u64> {
    conn.execute(
        "UPDATE works SET cover_file_id = COALESCE(
       (SELECT id FROM files
         WHERE files.work_id = works.id AND files.is_intermediate = 0
           AND name LIKE 'final_long%'
         ORDER BY name COLLATE NOCASE LIMIT 1),
       (SELECT id FROM files
         WHERE files.work_id = works.id AND files.is_intermediate = 0
           AND name LIKE 'final%'
         ORDER BY name COLLATE NOCASE LIMIT 1),
       (SELECT id FROM files
         WHERE files.work_id = works.id AND files.is_intermediate = 0 AND kind = 'video'
         ORDER BY name COLLATE NOCASE LIMIT 1),
       (SELECT id FROM files
         WHERE files.work_id = works.id AND files.is_intermediate = 0 AND kind = 'image'
         ORDER BY name COLLATE NOCASE LIMIT 1),
       (SELECT id FROM files
         WHERE files.work_id = works.id AND files.is_intermediate = 0
         ORDER BY name COLLATE NOCASE LIMIT 1),
       -- 中間ファイルしか無い作品でもカバーは付ける（空のカードにしない）
       (SELECT id FROM files WHERE files.work_id = works.id
         ORDER BY name COLLATE NOCASE LIMIT 1)
     )
     WHERE EXISTS (SELECT 1 FROM files WHERE files.work_id = works.id)",
        [],
    )?;
    Ok(conn.changes())
}

// ---------------------------------------------------------------------------
// tags / marks（#6）
// ---------------------------------------------------------------------------

fn map_tag(row: &Row<'_>) -> rusqlite::Result<Tag> {
    Ok(Tag {
        id: row.get(0)?,
        name: row.get(1)?,
        color: row.get(2)?,
        created_at: row.get(3)?,
        works: row.get(4)?,
    })
}

/// `#rrggbb` / `#rgb` 以外は既定色に丸める。空文字は既定色。
pub fn normalize_tag_color(color: Option<&str>) -> String {
    let raw = color.unwrap_or("").trim().to_ascii_lowercase();
    let hex = raw.strip_prefix('#').unwrap_or(&raw);
    let valid = matches!(hex.len(), 3 | 6) && hex.chars().all(|ch| ch.is_ascii_hexdigit());
    if !valid {
        return "#22d3ee".to_string();
    }
    if hex.len() == 3 {
        let expanded: String = hex.chars().flat_map(|ch| [ch, ch]).collect();
        return format!("#{expanded}");
    }
    format!("#{hex}")
}

fn work_exists(conn: &Connection, work_id: i64) -> Result<()> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM works WHERE id = ?1",
        [work_id],
        |row| row.get(0),
    )?;
    if found == 0 {
        return Err(IndexError::WorkNotFound(work_id));
    }
    Ok(())
}

fn get_tag(conn: &Connection, tag_id: i64) -> Result<Tag> {
    conn.query_row(
        "SELECT t.id, t.name, t.color, t.created_at,
           (SELECT COUNT(*) FROM work_tags wt WHERE wt.tag_id = t.id)
         FROM tags t WHERE t.id = ?1",
        [tag_id],
        map_tag,
    )
    .optional()?
    .ok_or(IndexError::TagNotFound(tag_id))
}

/// タグの一覧（名前順・作品数付き）。
pub fn list_tags(conn: &Connection) -> Result<Vec<Tag>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, t.color, t.created_at,
           (SELECT COUNT(*) FROM work_tags wt WHERE wt.tag_id = t.id)
         FROM tags t ORDER BY t.name COLLATE NOCASE, t.id",
    )?;
    let rows = stmt.query_map([], map_tag)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// タグを作る。同じ名前（大文字小文字を無視）があれば色だけ更新して既存を返す。
pub fn create_tag(conn: &Connection, name: &str, color: Option<&str>) -> Result<Tag> {
    let name = name.trim();
    if name.is_empty() {
        return Err(IndexError::InvalidTag(
            "タグ名を入力してください".to_string(),
        ));
    }
    if name.chars().count() > 40 {
        return Err(IndexError::InvalidTag(
            "タグ名は 40 文字までです".to_string(),
        ));
    }
    let color = normalize_tag_color(color);
    conn.execute(
        "INSERT INTO tags(name, color, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(name) DO UPDATE SET color = excluded.color",
        params![name, color, now_ms()],
    )?;
    let tag_id: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1", [name], |row| {
        row.get(0)
    })?;
    get_tag(conn, tag_id)
}

/// タグを消す（付与も `ON DELETE CASCADE` で消える）。
pub fn delete_tag(conn: &Connection, tag_id: i64) -> Result<()> {
    let changed = conn.execute("DELETE FROM tags WHERE id = ?1", [tag_id])?;
    if changed == 0 {
        return Err(IndexError::TagNotFound(tag_id));
    }
    Ok(())
}

/// 作品に付いているタグ（名前順）。
pub fn get_work_tags(conn: &Connection, work_id: i64) -> Result<Vec<Tag>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, t.color, t.created_at,
           (SELECT COUNT(*) FROM work_tags wt2 WHERE wt2.tag_id = t.id)
         FROM tags t JOIN work_tags wt ON wt.tag_id = t.id
         WHERE wt.work_id = ?1 ORDER BY t.name COLLATE NOCASE, t.id",
    )?;
    let rows = stmt.query_map([work_id], map_tag)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 生成情報の頻出語からタグ候補を返す（#79）。
///
/// `files.meta_json`（#60 のキャッシュ）だけを読み、実ファイルは開かない。
/// 1 リクエストでこの作品の全ファイルを集計するので、UI から全作品を走査しない。
///
/// - 既にこの作品に付いているタグ（候補と同じ正規化で比較）は候補から外す
/// - 生成情報が無い作品は空配列
pub fn tag_suggestions(
    conn: &Connection,
    work_id: i64,
    limit: i64,
) -> Result<Vec<crate::tagsuggest::TagSuggestion>> {
    work_exists(conn, work_id)?;

    let mut stmt = conn.prepare(
        "SELECT meta_json FROM files
          WHERE work_id = ?1 AND meta_json IS NOT NULL AND meta_json <> ''
          ORDER BY id",
    )?;
    let rows = stmt.query_map([work_id], |row| row.get::<_, String>(0))?;
    // 壊れたキャッシュ（古い形式など）は読み飛ばす
    let metas: Vec<crate::meta::GenerationMeta> = rows
        .filter_map(|row| row.ok())
        .filter_map(|json| serde_json::from_str(&json).ok())
        .collect();

    let existing: std::collections::HashSet<String> = get_work_tags(conn, work_id)?
        .into_iter()
        .map(|tag| crate::tagsuggest::tag_key(&tag.name))
        .collect();
    let counts = crate::tagsuggest::count_terms(metas.iter());
    Ok(crate::tagsuggest::rank(
        &counts,
        &existing,
        limit.clamp(1, 50) as usize,
    ))
}

/// 作品のタグを丸ごと差し替える。存在しないタグ ID は無視する。
pub fn set_work_tags(conn: &Connection, work_id: i64, tag_ids: &[i64]) -> Result<Vec<Tag>> {
    work_exists(conn, work_id)?;
    let transaction = conn.unchecked_transaction()?;
    transaction.execute("DELETE FROM work_tags WHERE work_id = ?1", [work_id])?;
    let now = now_ms();
    let mut unique = Vec::new();
    for tag_id in tag_ids {
        if !unique.contains(tag_id) {
            unique.push(*tag_id);
        }
    }
    for tag_id in unique {
        transaction.execute(
            "INSERT INTO work_tags(work_id, tag_id, created_at)
             SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM tags WHERE id = ?2)",
            params![work_id, tag_id, now],
        )?;
    }
    transaction.commit()?;
    get_work_tags(conn, work_id)
}

fn map_mark(row: &Row<'_>) -> rusqlite::Result<WorkMark> {
    Ok(WorkMark {
        work_id: row.get(0)?,
        rating: row.get(1)?,
        note: row.get(2)?,
        last_opened_at: row.get(3)?,
        open_count: row.get(4)?,
    })
}

fn read_mark(conn: &Connection, work_id: i64) -> Result<Option<WorkMark>> {
    let mark = conn
        .query_row(
            "SELECT work_id, rating, note, last_opened_at, open_count
             FROM marks WHERE work_id = ?1",
            [work_id],
            map_mark,
        )
        .optional()?;
    Ok(mark)
}

/// 作品の評価・メモ・開封回数。未設定なら既定値（未評価 / 0 回）を返す。
pub fn get_work_mark(conn: &Connection, work_id: i64) -> Result<WorkMark> {
    work_exists(conn, work_id)?;
    Ok(read_mark(conn, work_id)?.unwrap_or_else(|| WorkMark::empty(work_id)))
}

/// 評価・メモを保存する。開封回数と最終閲覧、`marks.favorite` は保持する。
///
/// #51: `marks.favorite` は読まない・書かない（お気に入りはファイル単位）。
pub fn set_work_mark(
    conn: &Connection,
    work_id: i64,
    rating: Option<i64>,
    note: Option<String>,
) -> Result<WorkMark> {
    work_exists(conn, work_id)?;
    if let Some(value) = rating {
        if !(1..=5).contains(&value) {
            return Err(IndexError::InvalidRating(value));
        }
    }
    let note = note.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });
    conn.execute(
        "INSERT INTO marks(work_id, rating, note, last_opened_at, open_count)
         VALUES (?1, ?2, ?3, NULL, 0)
         ON CONFLICT(work_id) DO UPDATE SET
           rating = excluded.rating,
           note = excluded.note",
        params![work_id, rating, note],
    )?;
    get_work_mark(conn, work_id)
}

/// #51 / #57 / #88: ファイルのお気に入りを切り替える（`marks` とは別）。
///
/// `folder_id` は `favorite = true` のときだけ使う。`None` は未分類。
/// 存在しないフォルダは [`IndexError::FavoriteFolderNotFound`]（Tauri コマンド側で
/// 未分類に倒す）。
///
/// #88: 所属は `favorite_folder_items` だけに書く。オンにすると `folder_id` の
/// 1 件だけを所属にし（`None` なら所属なし = 未分類）、オフにすると全所属を外す。
/// これは **1 クリックの★（追加 / 解除）** の互換動作で、複数選択は
/// [`set_file_folders`] などを使う。
pub fn set_file_favorite(
    conn: &Connection,
    file_id: i64,
    favorite: bool,
    folder_id: Option<i64>,
) -> Result<bool> {
    favorite_file_exists(conn, file_id)?;
    let folder_id = if favorite { folder_id } else { None };
    if let Some(id) = folder_id {
        if !favorite_folder_exists(conn, id)? {
            return Err(IndexError::FavoriteFolderNotFound(id));
        }
    }
    let path = file_path_key(conn, file_id)?;
    let transaction = conn.unchecked_transaction()?;
    transaction.execute(
        "DELETE FROM favorite_folder_items WHERE file_id = ?1",
        [file_id],
    )?;
    if let Some(id) = folder_id {
        transaction.execute(
            "INSERT OR IGNORE INTO favorite_folder_items(folder_id, file_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![id, file_id, now_ms()],
        )?;
    }
    if let Some(path) = &path {
        if favorite {
            let folder_ids: Vec<i64> = folder_id.into_iter().collect();
            write_favorite_path(&transaction, path, file_id, &folder_ids)?;
        } else {
            clear_favorite_path(&transaction, path)?;
        }
    }
    transaction.execute(
        "UPDATE files SET favorite = ?2, favorite_folder_id = ?3 WHERE id = ?1",
        params![file_id, if favorite { 1_i64 } else { 0_i64 }, folder_id],
    )?;
    transaction.commit()?;
    Ok(favorite)
}

/// #88: ファイルが索引にあることを確かめる（所属の読み書きの入口）。
fn favorite_file_exists(conn: &Connection, file_id: i64) -> Result<()> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM files WHERE id = ?1",
        [file_id],
        |row| row.get(0),
    )?;
    if found == 0 {
        return Err(IndexError::FileNotFound(file_id));
    }
    Ok(())
}

/// #88: フォルダ id の重複を落とし、存在することを確かめる。
fn normalize_favorite_folder_ids(conn: &Connection, folder_ids: &[i64]) -> Result<Vec<i64>> {
    let mut unique = Vec::new();
    for id in folder_ids {
        if unique.contains(id) {
            continue;
        }
        if !favorite_folder_exists(conn, *id)? {
            return Err(IndexError::FavoriteFolderNotFound(*id));
        }
        unique.push(*id);
    }
    Ok(unique)
}

/// #88: ファイルの所属フォルダ（id の昇順）。★ポップオーバーの初期チェックに使う。
pub fn list_file_folders(conn: &Connection, file_id: i64) -> Result<Vec<i64>> {
    favorite_file_exists(conn, file_id)?;
    let mut stmt = conn.prepare(
        "SELECT folder_id FROM favorite_folder_items
          WHERE file_id = ?1 ORDER BY folder_id",
    )?;
    let rows = stmt.query_map([file_id], |row| row.get::<_, i64>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// #88: ファイルの所属フォルダをまとめて置き換える（空配列 = 未分類）。
///
/// `files.favorite` は常に 1 にする（未分類もお気に入りのうち）。
pub fn set_file_folders(conn: &Connection, file_id: i64, folder_ids: &[i64]) -> Result<Vec<i64>> {
    favorite_file_exists(conn, file_id)?;
    let folder_ids = normalize_favorite_folder_ids(conn, folder_ids)?;
    let path = file_path_key(conn, file_id)?;
    let transaction = conn.unchecked_transaction()?;
    transaction.execute(
        "DELETE FROM favorite_folder_items WHERE file_id = ?1",
        [file_id],
    )?;
    let now = now_ms();
    for folder_id in &folder_ids {
        transaction.execute(
            "INSERT OR IGNORE INTO favorite_folder_items(folder_id, file_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![folder_id, file_id, now],
        )?;
    }
    if let Some(path) = &path {
        write_favorite_path(&transaction, path, file_id, &folder_ids)?;
    }
    transaction.execute(
        "UPDATE files SET favorite = 1, favorite_folder_id = ?2 WHERE id = ?1",
        params![file_id, folder_ids.first().copied()],
    )?;
    transaction.commit()?;
    list_file_folders(conn, file_id)
}

/// #88: ファイルをフォルダへ追加する（既にある所属はそのまま）。
pub fn add_file_to_folders(
    conn: &Connection,
    file_id: i64,
    folder_ids: &[i64],
) -> Result<Vec<i64>> {
    favorite_file_exists(conn, file_id)?;
    let folder_ids = normalize_favorite_folder_ids(conn, folder_ids)?;
    let path = file_path_key(conn, file_id)?;
    let mut merged = list_file_folders(conn, file_id)?;
    for folder_id in &folder_ids {
        if !merged.contains(folder_id) {
            merged.push(*folder_id);
        }
    }
    let transaction = conn.unchecked_transaction()?;
    let now = now_ms();
    for folder_id in &folder_ids {
        transaction.execute(
            "INSERT OR IGNORE INTO favorite_folder_items(folder_id, file_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![folder_id, file_id, now],
        )?;
    }
    if !folder_ids.is_empty() {
        if let Some(path) = &path {
            write_favorite_path(&transaction, path, file_id, &merged)?;
        }
        transaction.execute(
            "UPDATE files SET favorite = 1,
                 favorite_folder_id = COALESCE(favorite_folder_id, ?2)
               WHERE id = ?1",
            params![file_id, folder_ids.first().copied()],
        )?;
    }
    transaction.commit()?;
    list_file_folders(conn, file_id)
}

/// #88: ファイルを指定フォルダから外す（他の所属は残す）。
///
/// 最後の所属を外すと**未分類**になる（`files.favorite` は 1 のまま）。
/// 存在しないフォルダ id は無視する（移動元が消えていても移動を止めない）。
pub fn remove_file_from_folders(
    conn: &Connection,
    file_id: i64,
    folder_ids: &[i64],
) -> Result<Vec<i64>> {
    favorite_file_exists(conn, file_id)?;
    let mut unique = Vec::new();
    for id in folder_ids {
        if !unique.contains(id) {
            unique.push(*id);
        }
    }
    // 指定されたフォルダの行だけ消す（無い id は何も消さない）。
    let path = file_path_key(conn, file_id)?;
    let favorite: i64 = conn.query_row(
        "SELECT favorite FROM files WHERE id = ?1",
        [file_id],
        |row| row.get(0),
    )?;
    let transaction = conn.unchecked_transaction()?;
    for folder_id in &unique {
        transaction.execute(
            "DELETE FROM favorite_folder_items WHERE file_id = ?1 AND folder_id = ?2",
            params![file_id, folder_id],
        )?;
    }
    let remaining: Vec<i64> = {
        let mut stmt = transaction.prepare(
            "SELECT folder_id FROM favorite_folder_items
              WHERE file_id = ?1 ORDER BY folder_id",
        )?;
        let rows = stmt.query_map([file_id], |row| row.get::<_, i64>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    if favorite != 0 {
        if let Some(path) = &path {
            write_favorite_path(&transaction, path, file_id, &remaining)?;
        }
        transaction.execute(
            "UPDATE files SET favorite_folder_id = ?2 WHERE id = ?1",
            params![file_id, remaining.first().copied()],
        )?;
    }
    transaction.commit()?;
    list_file_folders(conn, file_id)
}

/// 作品詳細を開いたことを記録する（`open_count += 1` / `last_opened_at` 更新）。
///
/// OS はファイルの開封回数を残さないため、アプリ側で数える。
pub fn record_open(conn: &Connection, work_id: i64) -> Result<WorkMark> {
    work_exists(conn, work_id)?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO marks(work_id, rating, note, last_opened_at, open_count)
         VALUES (?1, NULL, NULL, ?2, 1)
         ON CONFLICT(work_id) DO UPDATE SET
           last_opened_at = excluded.last_opened_at,
           open_count = marks.open_count + 1",
        params![work_id, now],
    )?;
    Ok(read_mark(conn, work_id)?.unwrap_or_else(|| WorkMark::empty(work_id)))
}

// ---------------------------------------------------------------------------
// スマートフォルダ（保存検索、#69）
// ---------------------------------------------------------------------------

fn map_smart_folder(row: &Row<'_>) -> rusqlite::Result<SmartFolder> {
    Ok(SmartFolder {
        id: row.get(0)?,
        name: row.get(1)?,
        query_json: row.get(2)?,
        sort_order: row.get(3)?,
        created_at: row.get(4)?,
    })
}

fn get_smart_folder(conn: &Connection, id: i64) -> Result<SmartFolder> {
    conn.query_row(
        "SELECT id, name, query_json, sort_order, created_at
         FROM smart_folders WHERE id = ?1",
        [id],
        map_smart_folder,
    )
    .optional()?
    .ok_or(IndexError::SmartFolderNotFound(id))
}

fn normalize_smart_folder_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(IndexError::InvalidSmartFolder(
            "名前を入力してください".to_string(),
        ));
    }
    if name.chars().count() > SMART_FOLDER_NAME_MAX {
        return Err(IndexError::InvalidSmartFolder(format!(
            "名前は {SMART_FOLDER_NAME_MAX} 文字までです"
        )));
    }
    Ok(name.to_string())
}

/// 条件 JSON を検証する（オブジェクト以外は受け付けない）。
///
/// 列を増やさずに条件を足せるよう、中身のキーは UI に任せる。壊れた JSON を
/// 保存すると一覧の適用で毎回失敗するため、ここで弾いておく。並び順を保つため
/// 中身は詰め直さず、検証だけして元の文字列を保存する。
fn normalize_smart_folder_query(query_json: &str) -> Result<String> {
    let value: serde_json::Value = serde_json::from_str(query_json)
        .map_err(|_| IndexError::InvalidSmartFolder("条件の JSON を読み取れません".to_string()))?;
    if !value.is_object() {
        return Err(IndexError::InvalidSmartFolder(
            "条件は JSON オブジェクトで指定してください".to_string(),
        ));
    }
    Ok(query_json.trim().to_string())
}

/// 保存したスマートフォルダの一覧（並び順 → id 順）。
pub fn list_smart_folders(conn: &Connection) -> Result<Vec<SmartFolder>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, query_json, sort_order, created_at
         FROM smart_folders ORDER BY sort_order, id",
    )?;
    let rows = stmt.query_map([], map_smart_folder)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 名前付きで条件を保存する。同じ名前（大文字小文字を無視）があれば条件だけ更新する。
///
/// 新規は末尾（`MAX(sort_order) + 1`）に置き、既存の並び順と作成日時は保つ。
pub fn save_smart_folder(conn: &Connection, name: &str, query_json: &str) -> Result<SmartFolder> {
    let name = normalize_smart_folder_name(name)?;
    let query_json = normalize_smart_folder_query(query_json)?;

    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM smart_folders WHERE name = ?1",
            [&name],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        conn.execute(
            "UPDATE smart_folders SET query_json = ?1 WHERE id = ?2",
            params![query_json, id],
        )?;
        return get_smart_folder(conn, id);
    }

    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM smart_folders",
        [],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO smart_folders(name, query_json, sort_order, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![name, query_json, sort_order, now_ms()],
    )?;
    get_smart_folder(conn, conn.last_insert_rowid())
}

/// 名前を変える。他のスマートフォルダと同じ名前にはできない。
pub fn rename_smart_folder(conn: &Connection, id: i64, name: &str) -> Result<SmartFolder> {
    let name = normalize_smart_folder_name(name)?;
    get_smart_folder(conn, id)?;
    let conflict: Option<i64> = conn
        .query_row(
            "SELECT id FROM smart_folders WHERE name = ?1 AND id <> ?2",
            params![name, id],
            |row| row.get(0),
        )
        .optional()?;
    if conflict.is_some() {
        return Err(IndexError::InvalidSmartFolder(format!(
            "「{name}」は既にあります"
        )));
    }
    conn.execute(
        "UPDATE smart_folders SET name = ?1 WHERE id = ?2",
        params![name, id],
    )?;
    get_smart_folder(conn, id)
}

/// スマートフォルダを消す（保存した条件だけ。作品には触れない）。
pub fn delete_smart_folder(conn: &Connection, id: i64) -> Result<()> {
    let changed = conn.execute("DELETE FROM smart_folders WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(IndexError::SmartFolderNotFound(id));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// お気に入りフォルダ（#57）
// ---------------------------------------------------------------------------

fn map_favorite_folder(row: &Row<'_>) -> rusqlite::Result<FavoriteFolder> {
    Ok(FavoriteFolder {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        name: row.get(2)?,
        sort_order: row.get(3)?,
        created_at: row.get(4)?,
        count: row.get(5)?,
    })
}

/// フォルダが存在するか（`set_file_favorite` の検証と Tauri コマンドで使う）。
pub fn favorite_folder_exists(conn: &Connection, id: i64) -> Result<bool> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM favorite_folders WHERE id = ?1",
        [id],
        |row| row.get(0),
    )?;
    Ok(found > 0)
}

fn get_favorite_folder(conn: &Connection, id: i64) -> Result<FavoriteFolder> {
    conn.query_row(
        "SELECT fo.id, fo.parent_id, fo.name, fo.sort_order, fo.created_at,
           (SELECT COUNT(*) FROM favorite_folder_items i
              JOIN files f ON f.id = i.file_id
             WHERE i.folder_id = fo.id AND f.favorite = 1)
         FROM favorite_folders fo WHERE fo.id = ?1",
        [id],
        map_favorite_folder,
    )
    .optional()?
    .ok_or(IndexError::FavoriteFolderNotFound(id))
}

fn normalize_favorite_folder_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(IndexError::InvalidFavoriteFolder(
            "名前を入力してください".to_string(),
        ));
    }
    if name.chars().count() > FAVORITE_FOLDER_NAME_MAX {
        return Err(IndexError::InvalidFavoriteFolder(format!(
            "名前は {FAVORITE_FOLDER_NAME_MAX} 文字までです"
        )));
    }
    Ok(name.to_string())
}

/// 同じ親に同じ名前（大文字小文字を無視）があるか。`exclude` は名前変更用。
fn favorite_folder_conflict(
    conn: &Connection,
    parent_id: Option<i64>,
    name: &str,
    exclude: Option<i64>,
) -> Result<bool> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM favorite_folders
         WHERE parent_id IS ?1 AND name = ?2 COLLATE NOCASE
           AND (?3 IS NULL OR id <> ?3)",
        params![parent_id, name, exclude],
        |row| row.get(0),
    )?;
    Ok(found > 0)
}

/// お気に入りフォルダの一覧（ツリー順: 親 → 子、兄弟は並び順 → id）。
/// `count` は直下のファイル数（子フォルダの分は含めない）。
pub fn list_favorite_folders(conn: &Connection) -> Result<Vec<FavoriteFolder>> {
    let mut stmt = conn.prepare(
        "WITH RECURSIVE ordered(id, parent_id, name, sort_order, created_at, path) AS (
           SELECT id, parent_id, name, sort_order, created_at,
             printf('%08d/%08d', sort_order, id)
           FROM favorite_folders WHERE parent_id IS NULL
           UNION ALL
           SELECT fo.id, fo.parent_id, fo.name, fo.sort_order, fo.created_at,
             ordered.path || '/' || printf('%08d/%08d', fo.sort_order, fo.id)
           FROM favorite_folders fo JOIN ordered ON fo.parent_id = ordered.id
         )
         SELECT o.id, o.parent_id, o.name, o.sort_order, o.created_at,
           (SELECT COUNT(*) FROM favorite_folder_items i
              JOIN files f ON f.id = i.file_id
             WHERE i.folder_id = o.id AND f.favorite = 1)
         FROM ordered o ORDER BY o.path",
    )?;
    let rows = stmt.query_map([], map_favorite_folder)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// フォルダを作る。同じ親に同名（大文字小文字を無視）があればエラー。
pub fn create_favorite_folder(
    conn: &Connection,
    parent_id: Option<i64>,
    name: &str,
) -> Result<FavoriteFolder> {
    let name = normalize_favorite_folder_name(name)?;
    if let Some(id) = parent_id {
        if !favorite_folder_exists(conn, id)? {
            return Err(IndexError::FavoriteFolderNotFound(id));
        }
    }
    if favorite_folder_conflict(conn, parent_id, &name, None)? {
        return Err(IndexError::InvalidFavoriteFolder(format!(
            "「{name}」は同じ階層に既にあります"
        )));
    }
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM favorite_folders WHERE parent_id IS ?1",
        params![parent_id],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO favorite_folders(parent_id, name, sort_order, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![parent_id, name, sort_order, now_ms()],
    )?;
    get_favorite_folder(conn, conn.last_insert_rowid())
}

/// 名前を変える。同じ親に同名があればエラー（並び順・所属は変えない）。
pub fn rename_favorite_folder(conn: &Connection, id: i64, name: &str) -> Result<FavoriteFolder> {
    let name = normalize_favorite_folder_name(name)?;
    let folder = get_favorite_folder(conn, id)?;
    if favorite_folder_conflict(conn, folder.parent_id, &name, Some(id))? {
        return Err(IndexError::InvalidFavoriteFolder(format!(
            "「{name}」は同じ階層に既にあります"
        )));
    }
    conn.execute(
        "UPDATE favorite_folders SET name = ?1 WHERE id = ?2",
        params![name, id],
    )?;
    get_favorite_folder(conn, id)
}

/// フォルダと子孫フォルダの id（CTE）。削除前に集める。
fn favorite_folder_subtree_ids(conn: &Connection, id: i64) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "WITH RECURSIVE subtree(id) AS (
           SELECT ?1
           UNION ALL
           SELECT fo.id FROM favorite_folders fo JOIN subtree s ON fo.parent_id = s.id
         )
         SELECT id FROM subtree",
    )?;
    let rows = stmt.query_map([id], |row| row.get::<_, i64>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// フォルダを消す。**中身（ファイル）は未分類へ移し、ファイル自体は消さない。**
///
/// 子孫フォルダも一緒に消える（親を消したら子も消えるブラウザと同じ）。消した
/// フォルダ id を返し、呼び出し側が `config.json` の最後のフォルダを直せるようにする。
///
/// #88: 消すのは**所属行だけ**。他のフォルダに所属していればそこに残り、
/// どのフォルダにも入っていなければ未分類になる（`files.favorite` は 1 のまま）。
pub fn delete_favorite_folder(conn: &Connection, id: i64) -> Result<Vec<i64>> {
    get_favorite_folder(conn, id)?;
    let ids = favorite_folder_subtree_ids(conn, id)?;
    let transaction = conn.unchecked_transaction()?;
    let placeholders = placeholders(ids.len());
    // `favorite_folders` の削除でも CASCADE で消えるが、外部キーに頼らず明示する。
    transaction.execute(
        &format!("DELETE FROM favorite_folder_items WHERE folder_id IN ({placeholders})"),
        params_from_iter(ids.iter()),
    )?;
    // #149: パス基準の所属も同じように外す（お気に入り自体は未分類で残す）。
    transaction.execute(
        &format!("DELETE FROM favorite_path_folders WHERE folder_id IN ({placeholders})"),
        params_from_iter(ids.iter()),
    )?;
    transaction.execute(
        &format!("UPDATE favorite_paths SET folder_id = NULL WHERE folder_id IN ({placeholders})"),
        params_from_iter(ids.iter()),
    )?;
    transaction.execute(
        &format!("DELETE FROM favorite_folders WHERE id IN ({placeholders})"),
        params_from_iter(ids.iter()),
    )?;
    transaction.commit()?;
    Ok(ids)
}

/// #59: 管理画面の「すべて」「未分類」に出す件数。
#[derive(Debug, Clone, Serialize)]
pub struct FavoriteCounts {
    /// お気に入りファイルの総数。
    pub all: i64,
    /// どのフォルダにも入っていないお気に入り。
    pub uncategorized: i64,
}

/// #59 / #88: お気に入り全体と未分類の件数（フォルダ別は [`list_favorite_folders`] の `count`）。
///
/// 未分類は「`favorite = 1` かつ所属行なし」。フォルダを複数持つファイルは
/// 各フォルダの `count` に 1 回ずつ入るが、`all` は 1 回だけ数える。
pub fn favorite_file_counts(conn: &Connection) -> Result<FavoriteCounts> {
    let all = conn.query_row("SELECT COUNT(*) FROM files WHERE favorite = 1", [], |row| {
        row.get(0)
    })?;
    let uncategorized = conn.query_row(
        "SELECT COUNT(*) FROM files f
          WHERE f.favorite = 1
            AND NOT EXISTS (
              SELECT 1 FROM favorite_folder_items i WHERE i.file_id = f.id)",
        [],
        |row| row.get(0),
    )?;
    Ok(FavoriteCounts { all, uncategorized })
}

/// `candidate_id` が `ancestor_id` 自身またはその子孫か（#59 の循環防止）。
fn favorite_folder_in_subtree(
    conn: &Connection,
    ancestor_id: i64,
    candidate_id: i64,
) -> Result<bool> {
    let mut current = Some(candidate_id);
    let mut seen = HashSet::new();
    while let Some(id) = current {
        if id == ancestor_id {
            return Ok(true);
        }
        if !seen.insert(id) {
            break;
        }
        current = conn
            .query_row(
                "SELECT parent_id FROM favorite_folders WHERE id = ?1",
                [id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(false)
}

/// #59: フォルダを別の親へ移す（D&D）。`index` は移動先の兄弟の中での位置。
///
/// - 自分自身・自分の子孫を親にはできない（循環防止）
/// - 移動先に同名（大文字小文字を無視）があるとエラー
/// - 移動後は兄弟の `sort_order` を 0 から振り直す
pub fn move_favorite_folder(
    conn: &Connection,
    id: i64,
    parent_id: Option<i64>,
    index: Option<i64>,
) -> Result<FavoriteFolder> {
    let folder = get_favorite_folder(conn, id)?;
    if let Some(target) = parent_id {
        if !favorite_folder_exists(conn, target)? {
            return Err(IndexError::FavoriteFolderNotFound(target));
        }
        if favorite_folder_in_subtree(conn, id, target)? {
            return Err(IndexError::InvalidFavoriteFolder(
                "自分自身の子フォルダへは移動できません".to_string(),
            ));
        }
    }
    if parent_id != folder.parent_id
        && favorite_folder_conflict(conn, parent_id, &folder.name, Some(id))?
    {
        return Err(IndexError::InvalidFavoriteFolder(format!(
            "「{}」は移動先の階層に既にあります",
            folder.name
        )));
    }

    let mut siblings: Vec<i64> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM favorite_folders
             WHERE parent_id IS ?1 AND id <> ?2
             ORDER BY sort_order, id",
        )?;
        let rows = stmt.query_map(params![parent_id, id], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let position = index
        .unwrap_or(siblings.len() as i64)
        .clamp(0, siblings.len() as i64) as usize;
    siblings.insert(position, id);

    let transaction = conn.unchecked_transaction()?;
    transaction.execute(
        "UPDATE favorite_folders SET parent_id = ?2 WHERE id = ?1",
        params![id, parent_id],
    )?;
    for (order, sibling) in siblings.iter().enumerate() {
        transaction.execute(
            "UPDATE favorite_folders SET sort_order = ?2 WHERE id = ?1",
            params![sibling, order as i64],
        )?;
    }
    transaction.commit()?;
    get_favorite_folder(conn, id)
}

// ---------------------------------------------------------------------------
// プロンプト候補（#132）
// ---------------------------------------------------------------------------

const PROMPT_UNIT_COLUMNS: &str =
    "u.id, u.kind, u.text, u.lang, u.role, u.tags, u.favorite, u.usage_count, u.created_at, u.deleted_at";

fn map_prompt_unit(row: &Row<'_>) -> rusqlite::Result<PromptUnit> {
    let tags_raw: String = row.get(5)?;
    Ok(PromptUnit {
        id: row.get(0)?,
        kind: row.get(1)?,
        text: row.get(2)?,
        lang: row.get(3)?,
        role: row.get(4)?,
        tags: serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default(),
        favorite: row.get::<_, i64>(6)? != 0,
        usage_count: row.get(7)?,
        created_at: row.get(8)?,
        deleted_at: row.get(9)?,
    })
}

pub(crate) fn normalize_kind(raw: &str) -> Result<String> {
    let kind = raw.trim().to_ascii_lowercase();
    if PROMPT_UNIT_KINDS.contains(&kind.as_str()) {
        Ok(kind)
    } else {
        Err(IndexError::InvalidPromptUnit(format!(
            "kind は {} のいずれかを指定してください（指定値: {raw}）",
            PROMPT_UNIT_KINDS.join(" / ")
        )))
    }
}

pub(crate) fn normalize_text(raw: &str) -> Result<String> {
    let text = raw.trim().to_string();
    if text.is_empty() {
        return Err(IndexError::InvalidPromptUnit("本文が空です".to_string()));
    }
    if text.chars().count() > PROMPT_UNIT_TEXT_MAX {
        return Err(IndexError::InvalidPromptUnit(format!(
            "本文は {PROMPT_UNIT_TEXT_MAX} 文字以内にしてください"
        )));
    }
    Ok(text)
}

fn normalize_optional(raw: Option<&str>) -> String {
    raw.map(str::trim).unwrap_or_default().to_string()
}

pub(crate) fn normalize_tags(raw: Option<&[String]>) -> Result<Vec<String>> {
    let mut tags: Vec<String> = Vec::new();
    for tag in raw.unwrap_or_default() {
        let tag = tag.trim();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > PROMPT_UNIT_TAG_MAX {
            return Err(IndexError::InvalidPromptUnit(format!(
                "タグは {PROMPT_UNIT_TAG_MAX} 文字以内にしてください（指定値: {tag}）"
            )));
        }
        if !tags.iter().any(|existing| existing == tag) {
            tags.push(tag.to_string());
        }
    }
    Ok(tags)
}

fn tags_json(tags: &[String]) -> Result<String> {
    serde_json::to_string(tags)
        .map_err(|error| IndexError::InvalidPromptUnit(format!("タグを保存できません: {error}")))
}

fn prompt_unit_by_id(conn: &Connection, id: i64) -> Result<PromptUnit> {
    let sql = format!("SELECT {PROMPT_UNIT_COLUMNS} FROM prompt_units u WHERE u.id = ?1");
    conn.query_row(&sql, [id], map_prompt_unit)
        .optional()?
        .ok_or(IndexError::PromptUnitNotFound(id))
}

/// 1 件取得する（論理削除済みでも返す）。
pub fn get_prompt_unit(conn: &Connection, id: i64) -> Result<PromptUnit> {
    prompt_unit_by_id(conn, id)
}

/// 候補を作る。本文の初版を `prompt_unit_versions` に同時に残す。
pub fn create_prompt_unit(conn: &Connection, input: &PromptUnitInput) -> Result<PromptUnit> {
    let kind = normalize_kind(&input.kind)?;
    let text = normalize_text(&input.text)?;
    let lang = normalize_optional(input.lang.as_deref());
    let role = normalize_optional(input.role.as_deref());
    let tags = normalize_tags(input.tags.as_deref())?;
    let tags = tags_json(&tags)?;
    let favorite = i64::from(input.favorite.unwrap_or(false));
    let created_at = now_ms();

    let transaction = conn.unchecked_transaction()?;
    transaction.execute(
        "INSERT INTO prompt_units(kind, text, lang, role, tags, favorite, usage_count, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
        params![kind, text, lang, role, tags, favorite, created_at],
    )?;
    let id = transaction.last_insert_rowid();
    transaction.execute(
        "INSERT INTO prompt_unit_versions(unit_id, text, created_at) VALUES (?1, ?2, ?3)",
        params![id, text, created_at],
    )?;
    transaction.commit()?;

    prompt_unit_by_id(conn, id)
}

/// #193: 重複判定のために、**論理削除済みも含めた**全候補の本文を返す。
///
/// 削除済みを除いて照合すると、取り込みで同じ本文が復活してしまう。
pub fn prompt_unit_texts(conn: &Connection) -> Result<Vec<String>> {
    let mut statement = conn.prepare("SELECT text FROM prompt_units")?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    let mut texts = Vec::new();
    for text in rows {
        texts.push(text?);
    }
    Ok(texts)
}

/// #193: 一括インポート用に、検証済みの行をまとめて 1 トランザクションで入れる。
///
/// 1 行ごとに `prompt_unit_versions` へ初版も追記する。既存行には触れない。
/// 途中で失敗したら全部戻す（中途半端に増やさない）。
pub fn insert_imported_prompt_units(
    conn: &Connection,
    units: &[ImportedPromptUnit],
) -> Result<usize> {
    if units.is_empty() {
        return Ok(0);
    }

    let transaction = conn.unchecked_transaction()?;
    // 取り込みは 1 回の操作なので、同じ時刻でそろえる（一覧は id 順で安定する）。
    let created_at = now_ms();
    {
        let mut insert_unit = transaction.prepare(
            "INSERT INTO prompt_units(kind, text, lang, role, tags, favorite, usage_count, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        let mut insert_version = transaction.prepare(
            "INSERT INTO prompt_unit_versions(unit_id, text, created_at) VALUES (?1, ?2, ?3)",
        )?;
        for unit in units {
            let tags = tags_json(&unit.tags)?;
            insert_unit.execute(params![
                unit.kind,
                unit.text,
                unit.lang,
                unit.role,
                tags,
                i64::from(unit.favorite),
                unit.usage_count,
                created_at,
            ])?;
            let id = transaction.last_insert_rowid();
            insert_version.execute(params![id, unit.text, created_at])?;
        }
    }
    transaction.commit()?;
    Ok(units.len())
}

/// 候補を更新する。**本文が変わったときだけ**新しい版を追記する。
///
/// お気に入りやタグだけの変更で版が増えると履歴が読みにくくなるため、
/// 版は本文の変更履歴に限定している。
pub fn update_prompt_unit(
    conn: &Connection,
    id: i64,
    patch: &PromptUnitPatch,
) -> Result<PromptUnit> {
    let current = prompt_unit_by_id(conn, id)?;

    let kind = match patch.kind.as_deref() {
        Some(raw) => normalize_kind(raw)?,
        None => current.kind.clone(),
    };
    let text = match patch.text.as_deref() {
        Some(raw) => normalize_text(raw)?,
        None => current.text.clone(),
    };
    let lang = patch
        .lang
        .as_deref()
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| current.lang.clone());
    let role = patch
        .role
        .as_deref()
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| current.role.clone());
    let tags = match patch.tags.as_deref() {
        Some(raw) => normalize_tags(Some(raw))?,
        None => current.tags.clone(),
    };
    let tags = tags_json(&tags)?;
    let favorite = i64::from(patch.favorite.unwrap_or(current.favorite));
    let text_changed = text != current.text;

    let transaction = conn.unchecked_transaction()?;
    transaction.execute(
        "UPDATE prompt_units
            SET kind = ?2, text = ?3, lang = ?4, role = ?5, tags = ?6, favorite = ?7
          WHERE id = ?1",
        params![id, kind, text, lang, role, tags, favorite],
    )?;
    if text_changed {
        transaction.execute(
            "INSERT INTO prompt_unit_versions(unit_id, text, created_at) VALUES (?1, ?2, ?3)",
            params![id, text, now_ms()],
        )?;
    }
    transaction.commit()?;

    prompt_unit_by_id(conn, id)
}

/// 論理削除する（`deleted_at` を立てるだけ。本文と版は残す）。
pub fn delete_prompt_unit(conn: &Connection, id: i64) -> Result<PromptUnit> {
    prompt_unit_by_id(conn, id)?;
    conn.execute(
        "UPDATE prompt_units SET deleted_at = COALESCE(deleted_at, ?2) WHERE id = ?1",
        params![id, now_ms()],
    )?;
    prompt_unit_by_id(conn, id)
}

/// 論理削除を戻す。
pub fn restore_prompt_unit(conn: &Connection, id: i64) -> Result<PromptUnit> {
    prompt_unit_by_id(conn, id)?;
    conn.execute(
        "UPDATE prompt_units SET deleted_at = NULL WHERE id = ?1",
        [id],
    )?;
    prompt_unit_by_id(conn, id)
}

/// 生成に使ったことを記録する（`usage_count` を 1 増やす）。
pub fn record_prompt_unit_use(conn: &Connection, id: i64) -> Result<PromptUnit> {
    prompt_unit_by_id(conn, id)?;
    conn.execute(
        "UPDATE prompt_units SET usage_count = usage_count + 1 WHERE id = ?1",
        [id],
    )?;
    prompt_unit_by_id(conn, id)
}

/// 本文の版を古い順に返す（現在の本文も最後の版として入っている）。
pub fn list_prompt_unit_versions(
    conn: &Connection,
    unit_id: i64,
) -> Result<Vec<PromptUnitVersion>> {
    prompt_unit_by_id(conn, unit_id)?;
    let mut stmt = conn.prepare(
        "SELECT id, unit_id, text, created_at FROM prompt_unit_versions
          WHERE unit_id = ?1 ORDER BY id",
    )?;
    let rows = stmt.query_map([unit_id], |row| {
        Ok(PromptUnitVersion {
            id: row.get(0)?,
            unit_id: row.get(1)?,
            text: row.get(2)?,
            created_at: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// FTS5 trigram 用の検索語（3 文字以上の語だけ）。
///
/// 空白区切りの語を `AND` でつなぐ（「neon wet」は両方を含む行だけ）。
/// 2 文字以下は trigram に載らないので、呼び出し側が `LIKE` で補う。
fn prompt_fts_terms(raw: &str) -> Vec<String> {
    raw.split_whitespace()
        .filter(|term| term.chars().count() >= 3)
        .map(|term| {
            // FTS の構文を壊す `"` は二重化して 1 つのフレーズとして扱う。
            let mut cleaned = String::with_capacity(term.len());
            for ch in term.chars() {
                if ch.is_control() {
                    continue;
                }
                if ch == '"' {
                    cleaned.push('"');
                }
                cleaned.push(ch);
            }
            format!("\"{cleaned}\"")
        })
        .collect()
}

fn prompt_unit_where(filter: &PromptUnitFilter) -> Result<(String, Vec<Value>)> {
    let mut clauses: Vec<String> = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if !filter.include_deleted {
        clauses.push("u.deleted_at IS NULL".to_string());
    }
    if let Some(kind) = filter
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        clauses.push("u.kind = ?".to_string());
        values.push(Value::Text(normalize_kind(kind)?));
    }
    for (column, value) in [
        ("u.role = ?", filter.role.as_deref()),
        ("u.lang = ?", filter.lang.as_deref()),
    ] {
        if let Some(value) = value.map(str::trim).filter(|v| !v.is_empty()) {
            clauses.push(column.to_string());
            values.push(Value::Text(value.to_string()));
        }
    }
    if let Some(favorite) = filter.favorite {
        clauses.push("u.favorite = ?".to_string());
        values.push(Value::Integer(i64::from(favorite)));
    }
    if filter.unused {
        clauses.push("u.usage_count = 0".to_string());
    }
    if let Some(query) = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        // 3 文字以上は FTS5 trigram（語ごとに AND）。2 文字以下は LIKE で拾う。
        let fts_terms = prompt_fts_terms(query);
        if !fts_terms.is_empty() {
            clauses.push(
                "u.id IN (SELECT rowid FROM prompt_units_fts
                           WHERE prompt_units_fts MATCH ?)"
                    .to_string(),
            );
            values.push(Value::Text(fts_terms.join(" AND ")));
        }
        for term in query
            .split_whitespace()
            .filter(|term| term.chars().count() < 3)
        {
            if let Some(pattern) = search_pattern(Some(term)) {
                clauses.push("u.text LIKE ? ESCAPE '\\'".to_string());
                values.push(Value::Text(pattern));
            }
        }
    }

    let sql = if clauses.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", clauses.join(" AND "))
    };
    Ok((sql, values))
}

/// 一覧（`query` があれば検索も兼ねる）。論理削除した候補は既定で除く。
pub fn list_prompt_units(conn: &Connection, filter: &PromptUnitFilter) -> Result<PromptUnitPage> {
    let (where_sql, values) = prompt_unit_where(filter)?;
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM prompt_units u{where_sql}"),
        params_from_iter(values.iter()),
        |row| row.get(0),
    )?;

    let limit = filter.limit.clamp(1, 1000);
    let offset = filter.offset.max(0);
    let sql = format!(
        "SELECT {PROMPT_UNIT_COLUMNS} FROM prompt_units u{where_sql}
          ORDER BY u.favorite DESC, u.created_at DESC, u.id DESC
          LIMIT ? OFFSET ?"
    );
    let mut paged = values;
    paged.push(Value::Integer(limit));
    paged.push(Value::Integer(offset));

    let mut stmt = conn.prepare(&sql)?;
    let units = stmt
        .query_map(params_from_iter(paged.iter()), map_prompt_unit)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(PromptUnitPage { units, total })
}

/// 本文の部分一致検索。`filter.query` を上書きして一覧と同じ並びで返す。
pub fn search_prompt_units(
    conn: &Connection,
    query: &str,
    filter: &PromptUnitFilter,
) -> Result<PromptUnitPage> {
    let mut filter = filter.clone();
    filter.query = Some(query.to_string());
    list_prompt_units(conn, &filter)
}

// ---------------------------------------------------------------------------
// コレクション（#132）
// ---------------------------------------------------------------------------

fn collection_item_count_sql(alias: &str) -> String {
    format!(
        "(SELECT COUNT(*) FROM collection_items ci
            JOIN prompt_units u ON u.id = ci.unit_id
           WHERE ci.collection_id = {alias}.id AND u.deleted_at IS NULL)"
    )
}

fn map_collection(row: &Row<'_>) -> rusqlite::Result<Collection> {
    Ok(Collection {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        deleted_at: row.get(3)?,
        item_count: row.get(4)?,
    })
}

fn collection_by_id(conn: &Connection, id: i64) -> Result<Collection> {
    let sql = format!(
        "SELECT c.id, c.name, c.created_at, c.deleted_at, {}
           FROM collections c WHERE c.id = ?1",
        collection_item_count_sql("c")
    );
    conn.query_row(&sql, [id], map_collection)
        .optional()?
        .ok_or(IndexError::CollectionNotFound(id))
}

fn normalize_collection_name(raw: &str) -> Result<String> {
    let name = raw.trim().to_string();
    if name.is_empty() {
        return Err(IndexError::InvalidCollection(
            "コレクション名が空です".to_string(),
        ));
    }
    if name.chars().count() > COLLECTION_NAME_MAX {
        return Err(IndexError::InvalidCollection(format!(
            "コレクション名は {COLLECTION_NAME_MAX} 文字以内にしてください"
        )));
    }
    Ok(name)
}

/// コレクションの一覧（新しく作った順）。`include_deleted` で論理削除も含める。
pub fn list_collections(conn: &Connection, include_deleted: bool) -> Result<Vec<Collection>> {
    let where_sql = if include_deleted {
        ""
    } else {
        " WHERE c.deleted_at IS NULL"
    };
    let sql = format!(
        "SELECT c.id, c.name, c.created_at, c.deleted_at, {}
           FROM collections c{where_sql}
          ORDER BY c.created_at DESC, c.id DESC",
        collection_item_count_sql("c")
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], map_collection)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn create_collection(conn: &Connection, name: &str) -> Result<Collection> {
    let name = normalize_collection_name(name)?;
    conn.execute(
        "INSERT INTO collections(name, created_at) VALUES (?1, ?2)",
        params![name, now_ms()],
    )?;
    collection_by_id(conn, conn.last_insert_rowid())
}

pub fn rename_collection(conn: &Connection, id: i64, name: &str) -> Result<Collection> {
    collection_by_id(conn, id)?;
    let name = normalize_collection_name(name)?;
    conn.execute(
        "UPDATE collections SET name = ?2 WHERE id = ?1",
        params![id, name],
    )?;
    collection_by_id(conn, id)
}

/// 論理削除する。所属行は残すので、復元すれば元どおりになる。
pub fn delete_collection(conn: &Connection, id: i64) -> Result<Collection> {
    collection_by_id(conn, id)?;
    conn.execute(
        "UPDATE collections SET deleted_at = COALESCE(deleted_at, ?2) WHERE id = ?1",
        params![id, now_ms()],
    )?;
    collection_by_id(conn, id)
}

pub fn restore_collection(conn: &Connection, id: i64) -> Result<Collection> {
    collection_by_id(conn, id)?;
    conn.execute(
        "UPDATE collections SET deleted_at = NULL WHERE id = ?1",
        [id],
    )?;
    collection_by_id(conn, id)
}

/// コレクションの中身を `position` 順に返す。論理削除した候補は既定で除く。
pub fn list_collection_units(
    conn: &Connection,
    collection_id: i64,
    include_deleted: bool,
) -> Result<Vec<PromptUnit>> {
    collection_by_id(conn, collection_id)?;
    let live = if include_deleted {
        ""
    } else {
        " AND u.deleted_at IS NULL"
    };
    let sql = format!(
        "SELECT {PROMPT_UNIT_COLUMNS}
           FROM collection_items ci
           JOIN prompt_units u ON u.id = ci.unit_id
          WHERE ci.collection_id = ?1{live}
          ORDER BY ci.position, ci.unit_id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([collection_id], map_prompt_unit)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 末尾に追加する。既に入っていれば何もしない。
pub fn add_collection_item(conn: &Connection, collection_id: i64, unit_id: i64) -> Result<()> {
    let collection = collection_by_id(conn, collection_id)?;
    if collection.deleted_at.is_some() {
        return Err(IndexError::CollectionNotFound(collection_id));
    }
    let unit = prompt_unit_by_id(conn, unit_id)?;
    if unit.deleted_at.is_some() {
        return Err(IndexError::InvalidPromptUnit(
            "論理削除した候補はコレクションに追加できません".to_string(),
        ));
    }

    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collection_items WHERE collection_id = ?1 AND unit_id = ?2",
        params![collection_id, unit_id],
        |row| row.get(0),
    )?;
    if exists > 0 {
        return Ok(());
    }
    let position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM collection_items WHERE collection_id = ?1",
        [collection_id],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO collection_items(collection_id, unit_id, position) VALUES (?1, ?2, ?3)",
        params![collection_id, unit_id, position],
    )?;
    Ok(())
}

/// コレクションから外す（所属行だけを消し、候補そのものは残す）。
pub fn remove_collection_item(conn: &Connection, collection_id: i64, unit_id: i64) -> Result<()> {
    collection_by_id(conn, collection_id)?;
    conn.execute(
        "DELETE FROM collection_items WHERE collection_id = ?1 AND unit_id = ?2",
        params![collection_id, unit_id],
    )?;
    Ok(())
}

/// 渡された順に `position` を振り直す。含まれていない候補は末尾のまま残す。
pub fn reorder_collection_items(
    conn: &Connection,
    collection_id: i64,
    unit_ids: &[i64],
) -> Result<()> {
    collection_by_id(conn, collection_id)?;
    let transaction = conn.unchecked_transaction()?;
    for unit_id in unit_ids {
        let exists: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM collection_items WHERE collection_id = ?1 AND unit_id = ?2",
            params![collection_id, unit_id],
            |row| row.get(0),
        )?;
        if exists == 0 {
            return Err(IndexError::InvalidCollection(format!(
                "候補 {unit_id} はコレクションに入っていません"
            )));
        }
    }
    for (position, unit_id) in unit_ids.iter().enumerate() {
        transaction.execute(
            "UPDATE collection_items SET position = ?3
              WHERE collection_id = ?1 AND unit_id = ?2",
            params![collection_id, unit_id, position as i64],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod migration_tests {
    use super::*;

    /// バージョン 1 の DB を開くと、サムネイル列が足されてカバーが動画優先になる（#3）。
    #[test]
    fn v1_database_is_migrated_to_v2() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(SCHEMA_V1).unwrap();
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '1')", [])
            .unwrap();

        conn.execute_batch(
            "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
       VALUES ('r', 'r', 'r', 1, 1, 0);
       INSERT INTO works(root_id, rel_path, title, kind, cover_file_id, file_count, total_bytes, mtime, created_at, updated_at)
       VALUES (1, 'w', 'w', 'mixed', NULL, 2, 0, 0, 0, 0);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
       VALUES (1, 'w/a.png', 'a.png', 'image', 1, 0);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
       VALUES (1, 'w/b.mp4', 'b.mp4', 'video', 1, 0);",
        )
        .unwrap();

        migrate(&conn).unwrap();

        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

        let mut stmt = conn.prepare("PRAGMA table_info(files)").unwrap();
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(columns.iter().any(|column| column == "thumb_mtime"));
        assert!(columns.iter().any(|column| column == "thumb_bytes"));

        // #21 のファイルモード用索引（スキーマ v3）
        let index_names: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        for expected in [
            "idx_files_mtime",
            "idx_files_name",
            "idx_files_bytes",
            "idx_files_duration",
        ] {
            assert!(
                index_names.iter().any(|name| name == expected),
                "{expected} がありません: {index_names:?}"
            );
        }

        // #5 の再生位置テーブル（スキーマ v4）
        let positions: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'file_positions'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(positions, 1, "file_positions が作られていません");

        let cover: String = conn
            .query_row(
                "SELECT f.name FROM works w JOIN files f ON f.id = w.cover_file_id",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cover, "b.mp4", "video should be the cover after migration");

        // #6 のタグ・評価・開封回数（スキーマ v5）
        for table in ["tags", "work_tags", "marks"] {
            let found: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(found, 1, "{table} が作られていません");
        }
        for index in [
            "idx_work_tags_tag",
            "idx_marks_favorite",
            "idx_marks_last_opened",
            "idx_marks_open_count",
            // #43: roots.enabled の絞り込みを索引で引く（スキーマ v6）
            "idx_roots_enabled",
            // #69: スマートフォルダの並び順（スキーマ v10）
            "idx_smart_folders_sort",
        ] {
            assert!(
                index_names.iter().any(|name| name == index),
                "{index} がありません: {index_names:?}"
            );
        }

        // #69: スマートフォルダ（スキーマ v10）
        let smart: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'smart_folders'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(smart, 1, "smart_folders が作られていません");
    }

    /// #46: v11 の DB を再走査なしで v12 に上げると、`segments/` 配下が中間ファイルに
    /// なり、作品カードの本数・サイズ・カバーが完成品だけを見るようになる。
    #[test]
    fn v11_database_backfills_intermediate_files() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '11')", [])
            .unwrap();

        conn.execute_batch(
            "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
       VALUES ('r', 'r', 'r', 1, 1, 0);
       INSERT INTO works(root_id, rel_path, title, kind, cover_file_id, file_count, total_bytes, mtime, created_at, updated_at)
       VALUES (1, '03_generated', '03_generated', 'video', NULL, 3, 300, 0, 0, 0);
       -- 1 セグメントのシーン: seg00 が先に並び、final_long が完成品
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
       VALUES (1, '03_generated\\segments\\seg00_00002_.mp4', 'seg00_00002_.mp4', 'video', 100, 0);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
       VALUES (1, '03_generated\\final_long.mp4', 'final_long.mp4', 'video', 100, 0);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
       VALUES (1, '03_generated\\all15s\\01_bed\\segments\\seg01.mp4', 'seg01.mp4', 'video', 100, 0);",
        )
        .unwrap();

        migrate(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

        let flags: Vec<(String, i64)> = conn
            .prepare("SELECT name, is_intermediate FROM files ORDER BY name")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            flags,
            vec![
                ("final_long.mp4".to_string(), 0),
                ("seg00_00002_.mp4".to_string(), 1),
                ("seg01.mp4".to_string(), 1),
            ],
            "`segments/` 配下だけが中間ファイルになる"
        );

        let (count, bytes, cover): (i64, i64, String) = conn
            .query_row(
                "SELECT w.file_count, w.total_bytes, f.name
                   FROM works w JOIN files f ON f.id = w.cover_file_id",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(count, 1, "中間ファイルを除いた本数");
        assert_eq!(bytes, 100, "中間ファイルを除いたサイズ");
        assert_eq!(cover, "final_long.mp4", "カバーは完成品を優先する");
    }

    /// #57: v14 の DB を v15 に上げると、お気に入りフォルダのテーブルと
    /// `files.favorite_folder_id` が足される。既存の `favorite = 1` は
    /// そのまま未分類（`favorite_folder_id IS NULL`）として扱える。
    #[test]
    fn v14_database_gains_favorite_folders_without_touching_existing_favorites() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '14')", [])
            .unwrap();
        conn.execute_batch(
            "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
       VALUES ('r', 'r', 'r', 1, 1, 0);
       INSERT INTO works(root_id, rel_path, title, kind, cover_file_id, file_count, total_bytes, mtime, created_at, updated_at)
       VALUES (1, 'w', 'w', 'image', NULL, 2, 2, 0, 0, 0);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite)
       VALUES (1, 'w/a.png', 'a.png', 'image', 1, 0, 1);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite)
       VALUES (1, 'w/b.png', 'b.png', 'image', 1, 0, 0);",
        )
        .unwrap();

        migrate(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

        let table: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'favorite_folders'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table, 1, "favorite_folders が作られていません");

        let mut stmt = conn.prepare("PRAGMA table_info(files)").unwrap();
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(
            columns.iter().any(|column| column == "favorite_folder_id"),
            "files.favorite_folder_id がありません"
        );

        let (favorite, folder): (i64, Option<i64>) = conn
            .query_row(
                "SELECT favorite, favorite_folder_id FROM files WHERE name = 'a.png'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(favorite, 1, "既存のお気に入りは残る");
        assert_eq!(folder, None, "既存のお気に入りは未分類");

        // 子孫を辿る索引と外部キー（親を消すと子も消える）が効く
        let index_names: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        for expected in ["idx_favorite_folders_parent", "idx_files_favorite_folder"] {
            assert!(
                index_names.iter().any(|name| name == expected),
                "{expected} がありません: {index_names:?}"
            );
        }
    }

    /// #88: v15 の単一フォルダ所属を v16 の多対多テーブルへ移す。
    #[test]
    fn v15_database_moves_single_folder_membership_into_items() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '15')", [])
            .unwrap();
        conn.execute_batch(
            "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
       VALUES ('r', 'r', 'r', 1, 1, 0);
       INSERT INTO works(root_id, rel_path, title, kind, cover_file_id, file_count, total_bytes, mtime, created_at, updated_at)
       VALUES (1, 'w', 'w', 'image', NULL, 3, 3, 0, 0, 0);
       INSERT INTO favorite_folders(parent_id, name, sort_order, created_at)
       VALUES (NULL, '参考', 0, 0);
       -- フォルダ所属のお気に入り（移行対象）
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite, favorite_folder_id)
       VALUES (1, 'w/a.png', 'a.png', 'image', 1, 0, 1, 1);
       -- 未分類のお気に入り（所属行を作らない）
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite)
       VALUES (1, 'w/b.png', 'b.png', 'image', 1, 0, 1);
       -- お気に入りでない（v15 の不変条件では NULL だが、移さないことを確認）
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite, favorite_folder_id)
       VALUES (1, 'w/c.png', 'c.png', 'image', 1, 0, 0, 1);",
        )
        .unwrap();

        migrate(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

        let table: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                  WHERE type = 'table' AND name = 'favorite_folder_items'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table, 1, "favorite_folder_items が作られていません");

        let index: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                  WHERE type = 'index' AND name = 'idx_favorite_folder_items_file'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(index, 1);

        let mut stmt = conn
            .prepare("SELECT file_id, folder_id FROM favorite_folder_items ORDER BY file_id")
            .unwrap();
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(rows, vec![(1, 1)], "favorite = 1 の単一所属だけを移す");

        // 移行後も未分類の定義（favorite = 1 かつ所属行なし）が成り立つ
        let uncategorized: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM files f
                  WHERE f.favorite = 1
                    AND NOT EXISTS (
                      SELECT 1 FROM favorite_folder_items i WHERE i.file_id = f.id)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(uncategorized, 1);

        let counts = favorite_file_counts(&conn).unwrap();
        assert_eq!(counts.all, 2);
        assert_eq!(counts.uncategorized, 1);
    }

    /// #118: 新規 DB は最新版で作られ、工房の表が揃う。
    #[test]
    fn new_database_is_created_at_latest_version() {
        let conn = open_in_memory().unwrap();

        assert_eq!(SCHEMA_VERSION, 20);
        assert_eq!(schema_version(&conn).unwrap(), 20);

        for table in [
            "pl_batches",
            "pl_items",
            "pl_chunks",
            "pl_bookmarks",
            "pl_jobs",
            "pl_generation_history",
        ] {
            let found: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(found, 1, "{table} が作られていません");
        }
    }

    /// #118: v16 の DB を開くと、既存の表に触らず工房の表だけが足される。
    #[test]
    fn v16_database_gains_prompt_lab_tables() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
            SCHEMA_V16,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '16')", [])
            .unwrap();

        migrate(&conn).unwrap();

        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

        for table in [
            "pl_batches",
            "pl_items",
            "pl_chunks",
            "pl_bookmarks",
            "pl_jobs",
        ] {
            let found: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(found, 1, "{table} が作られていません");
        }

        // 工房の子テーブルは親を消すと消える（`ON DELETE CASCADE`）。
        for (table, parent) in [
            ("pl_items", "pl_batches"),
            ("pl_chunks", "pl_items"),
            ("pl_bookmarks", "pl_items"),
            ("pl_jobs", "pl_items"),
        ] {
            let cascades: i64 = conn
                .query_row(
                    &format!(
                        "SELECT COUNT(*) FROM pragma_foreign_key_list('{table}') \
                              WHERE \"table\" = ?1 AND on_delete = 'CASCADE'"
                    ),
                    [parent],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(cascades, 1, "{table} -> {parent} が CASCADE ではありません");
        }
    }

    /// #118: v16 → v17 の移行で既存テーブルの行が消えない。
    #[test]
    fn v16_migration_keeps_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
            SCHEMA_V16,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '16')", [])
            .unwrap();
        conn.execute_batch(
            "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
       VALUES ('r', 'r', 'r', 1, 1, 0);
       INSERT INTO works(root_id, rel_path, title, kind, cover_file_id, file_count, total_bytes, mtime, created_at, updated_at)
       VALUES (1, 'w', 'w', 'image', NULL, 1, 1, 0, 0, 0);
       INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite)
       VALUES (1, 'w/a.png', 'a.png', 'image', 1, 0, 1);
       INSERT INTO tags(name, color, created_at) VALUES ('tag', '#000000', 0);",
        )
        .unwrap();

        migrate(&conn).unwrap();

        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        let (roots, works, files, tags): (i64, i64, i64, i64) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM roots),
                        (SELECT COUNT(*) FROM works),
                        (SELECT COUNT(*) FROM files),
                        (SELECT COUNT(*) FROM tags)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!((roots, works, files, tags), (1, 1, 1, 1));

        let (name, favorite): (String, i64) = conn
            .query_row("SELECT name, favorite FROM files", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(name, "a.png");
        assert_eq!(favorite, 1, "既存の列の値は変わらない");
    }

    /// #118: 工房テーブルの基本 CRUD と、親削除に追随する削除。
    #[test]
    fn prompt_lab_tables_support_basic_crud() {
        let conn = open_in_memory().unwrap();

        // 作成: バッチ → 項目 → チャンク・ブックマーク・ジョブ
        conn.execute(
            "INSERT INTO pl_batches(root_path, batch, created_at) VALUES (?1, ?2, ?3)",
            params!["D:/synthetic/root", "batch-a", 1_000_i64],
        )
        .unwrap();
        let batch_id = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO pl_items(
               batch_id, name, prompt, clip_path, thumb_key, ref, face_sim, mtime, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                batch_id,
                "item-1",
                "synthetic prompt",
                "clips/item-1.mp4",
                "thumb/item-1",
                "ref-1",
                0.75_f64,
                1_234_i64,
                1_000_i64
            ],
        )
        .unwrap();
        let item_id = conn.last_insert_rowid();

        for (position, text, role, weight) in [
            (0_i64, "synthetic chunk", "positive", 1.0_f64),
            (1_i64, "synthetic negative", "negative", 0.5_f64),
        ] {
            conn.execute(
                "INSERT INTO pl_chunks(item_id, position, text, role, weight)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![item_id, position, text, role, weight],
            )
            .unwrap();
        }

        conn.execute(
            "INSERT INTO pl_bookmarks(
               name, source_item_id, negative, chunks_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                "bookmark-1",
                item_id,
                0_i64,
                r#"[{"role":"positive","text":"synthetic chunk","weight":1.0}]"#,
                1_000_i64,
                1_000_i64
            ],
        )
        .unwrap();
        let bookmark_id = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO pl_jobs(
               item_id, state, progress, stage, params_json, results_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                item_id,
                "queued",
                0.0_f64,
                "waiting",
                r#"{"steps":4}"#,
                Option::<String>::None,
                1_000_i64
            ],
        )
        .unwrap();
        let job_id = conn.last_insert_rowid();

        // 読み出し
        let (prompt, face_sim): (String, f64) = conn
            .query_row(
                "SELECT prompt, face_sim FROM pl_items WHERE id = ?1",
                [item_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(prompt, "synthetic prompt");
        assert_eq!(face_sim, 0.75);

        let chunks: Vec<(i64, String, f64)> = conn
            .prepare(
                "SELECT position, text, weight FROM pl_chunks WHERE item_id = ?1 ORDER BY position",
            )
            .unwrap()
            .query_map([item_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            chunks,
            vec![
                (0, "synthetic chunk".to_string(), 1.0),
                (1, "synthetic negative".to_string(), 0.5),
            ]
        );

        // 更新
        conn.execute(
            "UPDATE pl_items SET prompt = ?1 WHERE id = ?2",
            params!["updated prompt", item_id],
        )
        .unwrap();
        conn.execute(
            "UPDATE pl_chunks SET weight = ?1 WHERE item_id = ?2 AND position = 0",
            params![2.0_f64, item_id],
        )
        .unwrap();
        conn.execute(
            "UPDATE pl_bookmarks SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params!["bookmark-1-edited", 2_000_i64, bookmark_id],
        )
        .unwrap();
        conn.execute(
            "UPDATE pl_jobs SET state = 'done', progress = 1.0, finished_at = ?1 WHERE id = ?2",
            params![2_000_i64, job_id],
        )
        .unwrap();

        let (prompt, state, progress, finished): (String, String, f64, i64) = conn
            .query_row(
                "SELECT i.prompt, j.state, j.progress, j.finished_at
                   FROM pl_items i JOIN pl_jobs j ON j.item_id = i.id
                  WHERE j.id = ?1",
                [job_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(prompt, "updated prompt");
        assert_eq!(state, "done");
        assert_eq!(progress, 1.0);
        assert_eq!(finished, 2_000);

        // 一意制約（root_path + batch）
        assert!(
            conn.execute(
                "INSERT INTO pl_batches(root_path, batch, created_at) VALUES (?1, ?2, ?3)",
                params!["D:/synthetic/root", "batch-a", 3_000_i64],
            )
            .is_err(),
            "同じ root_path + batch は作れない"
        );

        // 削除: 項目を消すと子の行も消える
        conn.execute("DELETE FROM pl_items WHERE id = ?1", [item_id])
            .unwrap();
        for table in ["pl_chunks", "pl_bookmarks", "pl_jobs"] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0, "{table} は項目の削除に追随する");
        }

        // バッチを消すと項目も消える
        conn.execute(
            "INSERT INTO pl_items(batch_id, name, prompt, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![batch_id, "item-2", "synthetic prompt 2", 4_000_i64],
        )
        .unwrap();
        conn.execute("DELETE FROM pl_batches WHERE id = ?1", [batch_id])
            .unwrap();
        let items: i64 = conn
            .query_row("SELECT COUNT(*) FROM pl_items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(items, 0, "バッチの削除で項目も消える");
    }

    /// #132: v17 の DB を開くと v18 になり、プロンプト候補の表と FTS が足される。
    /// 既存の工房テーブル（`pl_*`）の行は消えない。
    #[test]
    fn v17_database_gains_prompt_unit_tables() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
            SCHEMA_V16, SCHEMA_V17,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '17')", [])
            .unwrap();
        conn.execute_batch(
            "INSERT INTO pl_batches(root_path, batch, created_at)
             VALUES ('synthetic/root', 'batch', 1);
             INSERT INTO pl_items(batch_id, name, prompt, created_at)
             VALUES (1, 'item', 'synthetic prompt', 1);",
        )
        .unwrap();

        migrate(&conn).unwrap();

        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        for table in [
            "prompt_units",
            "prompt_unit_versions",
            "prompt_units_fts",
            "collections",
            "collection_items",
        ] {
            let found: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(found, 1, "{table} が作られていません");
        }
        for trigger in [
            "prompt_units_fts_ai",
            "prompt_units_fts_ad",
            "prompt_units_fts_au",
        ] {
            let found: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = ?1",
                    [trigger],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(found, 1, "{trigger} が作られていません");
        }

        let fts_sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master
                  WHERE type = 'table' AND name = 'prompt_units_fts'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            fts_sql.contains("trigram"),
            "FTS は trigram トークナイザで作る: {fts_sql}"
        );

        let pl_items: i64 = conn
            .query_row("SELECT COUNT(*) FROM pl_items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(pl_items, 1, "既存の工房データは残る");

        // 新規作成した候補が FTS に載り、すぐ検索できる。
        conn.execute(
            "INSERT INTO prompt_units(kind, text, lang, role, tags, favorite, usage_count, created_at)
             VALUES ('phrase', 'ポニーテール、長い黒髪', 'ja', 'hair', '[]', 0, 0, 1)",
            [],
        )
        .unwrap();
        let hit: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM prompt_units_fts WHERE prompt_units_fts MATCH ?1",
                [r#""ポニー""#],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hit, 1, "INSERT 時に FTS へ同期される");
    }

    /// #149: v18 の `files.favorite` とフォルダ所属を `favorite_paths` へ移す。
    /// お気に入りが 0 件でもエラーにならない。
    #[test]
    fn v18_database_backfills_favorite_paths() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
            SCHEMA_V16, SCHEMA_V17, SCHEMA_V18,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '18')", [])
            .unwrap();
        conn.execute_batch(
            r#"INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
               VALUES ('C:\Synthetic\Root', 'C:\Synthetic\Root', 'root', 1, 1, 0);
               INSERT INTO works(root_id, rel_path, title, kind, cover_file_id,
                                 file_count, total_bytes, mtime, created_at, updated_at)
               VALUES (1, 'w', 'w', 'image', NULL, 2, 2, 0, 0, 0);
               INSERT INTO favorite_folders(parent_id, name, sort_order, created_at)
               VALUES (NULL, 'mio', 0, 0);
               INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite)
               VALUES (1, 'w/a.png', 'a.png', 'image', 1, 0, 1);
               INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, favorite)
               VALUES (1, 'w/b.png', 'b.png', 'image', 1, 0, 0);
               INSERT INTO favorite_folder_items(folder_id, file_id, created_at)
               VALUES (1, 1, 0);"#,
        )
        .unwrap();

        migrate(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

        let expected = normalize_path_text(r"C:\Synthetic\Root\w\a.png");
        let (path, path_key, folder_id, file_id): (String, String, Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT path, path_key, folder_id, file_id FROM favorite_paths",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(path, expected, "絶対パスを正規化して保存する");
        assert_eq!(path_key, expected.to_lowercase(), "照合キーは小文字");
        assert_eq!(folder_id, Some(1));
        assert_eq!(file_id, Some(1), "現在の索引行にリンクする");

        let path_folders: Vec<(String, i64)> = conn
            .prepare("SELECT path, folder_id FROM favorite_path_folders")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(path_folders, vec![(expected, 1)]);

        // お気に入り 0 件の DB でも移行は成功する。
        let empty = Connection::open_in_memory().unwrap();
        configure(&empty).unwrap();
        for batch in [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5] {
            empty.execute_batch(batch).unwrap();
        }
        empty
            .execute("INSERT INTO meta(key, value) VALUES ('version', '5')", [])
            .unwrap();
        migrate(&empty).unwrap();
        assert_eq!(schema_version(&empty).unwrap(), SCHEMA_VERSION);
        let count: i64 = empty
            .query_row("SELECT COUNT(*) FROM favorite_paths", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    /// #169: v19 の DB を開くと履歴テーブルだけが足され、既存の行は消えない。
    #[test]
    fn v19_database_gains_generation_history() {
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for batch in [
            SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8,
            SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12, SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
            SCHEMA_V16, SCHEMA_V17, SCHEMA_V18, SCHEMA_V19,
        ] {
            conn.execute_batch(batch).unwrap();
        }
        conn.execute("INSERT INTO meta(key, value) VALUES ('version', '19')", [])
            .unwrap();
        conn.execute_batch(
            r#"INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
               VALUES ('C:\Synthetic\Root', 'C:\Synthetic\Root', 'root', 1, 1, 0);
               INSERT INTO works(root_id, rel_path, title, kind, cover_file_id,
                                 file_count, total_bytes, mtime, created_at, updated_at)
               VALUES (1, 'w', 'w', 'image', NULL, 1, 1, 0, 0, 0);
               INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
               VALUES (1, 'w/a.png', 'a.png', 'image', 1, 0);"#,
        )
        .unwrap();

        migrate(&conn).unwrap();

        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        let files: i64 = conn
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
            .unwrap();
        assert_eq!(files, 1, "既存の索引は消えない");
        let history: i64 = conn
            .query_row("SELECT COUNT(*) FROM pl_generation_history", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(history, 0, "履歴は空で始まる");

        // 履歴は追記のみ（UPDATE / DELETE はトリガで拒否）。
        conn.execute(
            "INSERT INTO pl_generation_history(
               job_id, started_at, finished_at, status, duration_ms, prompt)
             VALUES ('job_1', 1, 2, 'success', 1, 'p')",
            [],
        )
        .unwrap();
        assert!(conn
            .execute("UPDATE pl_generation_history SET status = 'error'", [])
            .is_err());
        assert!(conn
            .execute("DELETE FROM pl_generation_history", [])
            .is_err());
    }
}
