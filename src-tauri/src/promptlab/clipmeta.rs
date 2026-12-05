//! #170: クリップの尺・解像度を、動画ファイルのヘッダーから読む。
//!
//! 工房の一覧を長さ・解像度で絞り込むには、全クリップの値が要る。
//! ffmpeg で調べると 1 本あたり数百 ms かかり（1,000 件で数分）、走査の
//! たびに払うには高すぎる。MP4 / MOV の `moov` は数百 KB 程度なので、
//! ボックスをたどって `mvhd` の尺と `tkhd` の幅・高さだけを読む。
//!
//! 読めない形式・壊れたファイルは「情報なし」として `None` を返す。
//! 一覧は情報なしでもそのまま出す（絞り込みの条件を付けたときだけ外れる）。

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

/// `moov` をメモリに載せる上限。壊れたサイズで巨大な確保をしないための歯止め。
const MAX_MOOV_BYTES: u64 = 64 * 1024 * 1024;

/// トップレベルのボックスをたどる回数の上限（無限ループ防止）。
const MAX_BOXES: usize = 100_000;

/// ヘッダーを読む対象の拡張子（小文字で比較）。
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "m4v", "mov"];

/// パスごとの結果を覚えておく件数の上限（超えたら捨てる）。
const MAX_CACHE_ENTRIES: usize = 20_000;

/// クリップ 1 本のメタ情報。取れなかった項目は `None`。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ClipMeta {
    /// 動画全体の尺（ミリ秒）。
    pub duration_ms: Option<u64>,
    /// 映像トラックの幅（px）。
    pub width: Option<u32>,
    /// 映像トラックの高さ（px）。
    pub height: Option<u32>,
}

impl ClipMeta {
    /// 何も取れなかったか（呼び出し側の分岐用）。
    pub fn is_empty(&self) -> bool {
        self.duration_ms.is_none() && self.width.is_none() && self.height.is_none()
    }
}

/// 動画ファイルのヘッダーから尺・解像度を読む。
///
/// 対象外の拡張子・読めないファイルは空の [`ClipMeta`]。
/// 同じファイル（更新日時とサイズが同じ）は 2 回目以降キャッシュから返す。
pub fn read(path: &Path) -> ClipMeta {
    if !is_supported(path) {
        return ClipMeta::default();
    }
    let Ok(metadata) = std::fs::metadata(path) else {
        return ClipMeta::default();
    };
    let len = metadata.len();
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);

    if let Some(meta) = cached(path, modified, len) {
        return meta;
    }

    let meta = read_uncached(path);
    remember(path, modified, len, meta);
    meta
}

fn read_uncached(path: &Path) -> ClipMeta {
    let Ok(file) = File::open(path) else {
        return ClipMeta::default();
    };
    let mut reader = BufReader::new(file);
    let Some(moov) = read_moov(&mut reader) else {
        return ClipMeta::default();
    };
    parse_moov(&moov)
}

type CacheEntry = (u64, u64, ClipMeta);

fn cache() -> &'static Mutex<HashMap<PathBuf, CacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cached(path: &Path, modified: u64, len: u64) -> Option<ClipMeta> {
    let cache = cache().lock().ok()?;
    let (cached_modified, cached_len, meta) = cache.get(path)?;
    (*cached_modified == modified && *cached_len == len).then_some(*meta)
}

fn remember(path: &Path, modified: u64, len: u64, meta: ClipMeta) {
    let Ok(mut cache) = cache().lock() else {
        return;
    };
    if cache.len() >= MAX_CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(path.to_path_buf(), (modified, len, meta));
}

fn is_supported(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            VIDEO_EXTENSIONS
                .iter()
                .any(|candidate| extension.eq_ignore_ascii_case(candidate))
        })
}

/// トップレベルのボックスを先頭からたどり、`moov` の中身を返す。
fn read_moov<R: Read + Seek>(reader: &mut R) -> Option<Vec<u8>> {
    let total_len = reader.seek(SeekFrom::End(0)).ok()?;
    let mut offset = 0u64;

    for _ in 0..MAX_BOXES {
        if offset.checked_add(8)? > total_len {
            return None;
        }
        reader.seek(SeekFrom::Start(offset)).ok()?;
        let (size, kind, header_len) = read_box_header(reader)?;

        let end = if size == 0 {
            // サイズ 0 は「ファイルの終わりまで」。
            total_len
        } else {
            if size < header_len {
                return None;
            }
            offset.checked_add(size)?
        };
        if end > total_len {
            return None;
        }

        if &kind == b"moov" {
            let payload_len = end.checked_sub(offset.checked_add(header_len)?)?;
            if payload_len > MAX_MOOV_BYTES {
                return None;
            }
            let mut bytes = vec![0u8; payload_len as usize];
            reader.read_exact(&mut bytes).ok()?;
            return Some(bytes);
        }

        if size == 0 || end <= offset {
            return None;
        }
        offset = end;
    }
    None
}

/// ボックスのヘッダーを読む。戻り値は (全体サイズ, 種類, ヘッダー長)。
///
/// `size == 0` は「ファイルの終わりまで」を表す。
fn read_box_header<R: Read>(reader: &mut R) -> Option<(u64, [u8; 4], u64)> {
    let mut header = [0u8; 8];
    reader.read_exact(&mut header).ok()?;
    let size32 = u32::from_be_bytes(header[0..4].try_into().ok()?);
    let mut kind = [0u8; 4];
    kind.copy_from_slice(&header[4..8]);

    match size32 {
        1 => {
            // 64bit の largesize。
            let mut large = [0u8; 8];
            reader.read_exact(&mut large).ok()?;
            Some((u64::from_be_bytes(large), kind, 16))
        }
        value => Some((value as u64, kind, 8)),
    }
}

/// メモリ上の `moov` をたどって尺・解像度を集める。
fn parse_moov(bytes: &[u8]) -> ClipMeta {
    let mut meta = ClipMeta::default();
    let mut movie_duration = None;
    let mut track_duration = None;
    let mut cursor = 0usize;

    while let Some((_size, kind, header_len, end)) = box_at(bytes, cursor) {
        let payload = bytes.get(cursor + header_len..end).unwrap_or(&[]);
        match &kind {
            b"mvhd" => movie_duration = parse_mvhd(payload),
            b"trak" => {
                let track = parse_trak(payload);
                if meta.width.is_none() {
                    if let Some((width, height)) = track.size {
                        meta.width = Some(width);
                        meta.height = Some(height);
                    }
                }
                if track_duration.is_none() {
                    track_duration = track.duration_ms;
                }
            }
            _ => {}
        }
        if end <= cursor {
            break;
        }
        cursor = end;
    }

    meta.duration_ms = movie_duration.or(track_duration);
    meta
}

struct TrackInfo {
    size: Option<(u32, u32)>,
    duration_ms: Option<u64>,
}

/// `trak` の中の `tkhd`（幅・高さ）と `mdhd`（尺）を読む。
fn parse_trak(bytes: &[u8]) -> TrackInfo {
    let mut info = TrackInfo {
        size: None,
        duration_ms: None,
    };
    let mut cursor = 0usize;

    while let Some((_size, kind, header_len, end)) = box_at(bytes, cursor) {
        let payload = bytes.get(cursor + header_len..end).unwrap_or(&[]);
        match &kind {
            b"tkhd" => {
                if info.size.is_none() {
                    info.size = parse_tkhd(payload);
                }
            }
            b"mdia" => {
                if let Some(duration) = parse_mdia(payload) {
                    info.duration_ms = Some(duration);
                }
            }
            _ => {}
        }
        if end <= cursor {
            break;
        }
        cursor = end;
    }
    info
}

/// `mdia` の中の `mdhd`（尺）を読む。
fn parse_mdia(bytes: &[u8]) -> Option<u64> {
    let mut cursor = 0usize;
    while let Some((_size, kind, header_len, end)) = box_at(bytes, cursor) {
        if &kind == b"mdhd" {
            let payload = bytes.get(cursor + header_len..end)?;
            return parse_mdhd(payload);
        }
        if end <= cursor {
            return None;
        }
        cursor = end;
    }
    None
}

fn parse_mvhd(payload: &[u8]) -> Option<u64> {
    match *payload.first()? {
        1 => {
            let timescale = read_u32(payload, 20)? as u64;
            let duration = read_u64(payload, 24)?;
            duration_to_ms(timescale, duration)
        }
        _ => {
            let timescale = read_u32(payload, 12)? as u64;
            let duration = read_u32(payload, 16)? as u64;
            duration_to_ms(timescale, duration)
        }
    }
}

fn parse_mdhd(payload: &[u8]) -> Option<u64> {
    match *payload.first()? {
        1 => {
            let timescale = read_u32(payload, 20)? as u64;
            let duration = read_u64(payload, 24)?;
            duration_to_ms(timescale, duration)
        }
        _ => {
            let timescale = read_u32(payload, 12)? as u64;
            let duration = read_u32(payload, 16)? as u64;
            duration_to_ms(timescale, duration)
        }
    }
}

fn parse_tkhd(payload: &[u8]) -> Option<(u32, u32)> {
    // 幅・高さは 16.16 の固定小数点。version 0 は 76/80、version 1 は 88/92 から。
    let (width_offset, height_offset) = if *payload.first()? == 1 {
        (88, 92)
    } else {
        (76, 80)
    };
    let width = read_u32(payload, width_offset)? >> 16;
    let height = read_u32(payload, height_offset)? >> 16;
    if width == 0 || height == 0 {
        return None;
    }
    Some((width, height))
}

fn duration_to_ms(timescale: u64, duration: u64) -> Option<u64> {
    if timescale == 0 || duration == 0 {
        return None;
    }
    Some(duration.saturating_mul(1000) / timescale)
}

/// メモリ上の 1 ボックス。戻り値は (全体サイズ, 種類, ヘッダー長, 終端)。
fn box_at(bytes: &[u8], offset: usize) -> Option<(usize, [u8; 4], usize, usize)> {
    let header = bytes.get(offset..offset.checked_add(8)?)?;
    let size32 = u32::from_be_bytes(header[0..4].try_into().ok()?);
    let mut kind = [0u8; 4];
    kind.copy_from_slice(&header[4..8]);

    let (size, header_len) = match size32 {
        0 => (bytes.len().checked_sub(offset)?, 8),
        1 => {
            let large = bytes.get(offset.checked_add(8)?..offset.checked_add(16)?)?;
            (
                usize::try_from(u64::from_be_bytes((*large).try_into().ok()?)).ok()?,
                16,
            )
        }
        value => (value as usize, 8),
    };
    if size < header_len {
        return None;
    }
    let end = offset.checked_add(size)?;
    if end > bytes.len() {
        return None;
    }
    Some((size, kind, header_len, end))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_be_bytes(slice.try_into().ok()?))
}

fn read_u64(bytes: &[u8], offset: usize) -> Option<u64> {
    let slice = bytes.get(offset..offset.checked_add(8)?)?;
    Some(u64::from_be_bytes(slice.try_into().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn box_bytes(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(payload.len() + 8);
        out.extend_from_slice(&((payload.len() + 8) as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    /// version 0 の `mvhd`（ヘッダー 8 + 中身 20 バイト）。
    fn mvhd_v0(timescale: u32, duration: u32) -> Vec<u8> {
        let mut payload = vec![0u8; 20];
        payload[12..16].copy_from_slice(&timescale.to_be_bytes());
        payload[16..20].copy_from_slice(&duration.to_be_bytes());
        box_bytes(b"mvhd", &payload)
    }

    /// version 1 の `mvhd`（ヘッダー 8 + 中身 32 バイト）。
    fn mvhd_v1(timescale: u32, duration: u64) -> Vec<u8> {
        let mut payload = vec![0u8; 32];
        payload[0] = 1;
        payload[20..24].copy_from_slice(&timescale.to_be_bytes());
        payload[24..32].copy_from_slice(&duration.to_be_bytes());
        box_bytes(b"mvhd", &payload)
    }

    fn tkhd(width: u32, height: u32) -> Vec<u8> {
        let mut payload = vec![0u8; 84];
        payload[76..80].copy_from_slice(&(width << 16).to_be_bytes());
        payload[80..84].copy_from_slice(&(height << 16).to_be_bytes());
        box_bytes(b"tkhd", &payload)
    }

    fn mdhd_v0(timescale: u32, duration: u32) -> Vec<u8> {
        let mut payload = vec![0u8; 20];
        payload[12..16].copy_from_slice(&timescale.to_be_bytes());
        payload[16..20].copy_from_slice(&duration.to_be_bytes());
        box_bytes(b"mdhd", &payload)
    }

    fn trak(tkhd: Vec<u8>, mdhd: Option<Vec<u8>>) -> Vec<u8> {
        let mut payload = tkhd;
        if let Some(mdhd) = mdhd {
            payload.extend_from_slice(&box_bytes(b"mdia", &mdhd));
        }
        box_bytes(b"trak", &payload)
    }

    fn concat(parts: &[Vec<u8>]) -> Vec<u8> {
        parts.iter().flatten().copied().collect()
    }

    #[test]
    fn reads_duration_and_size_from_moov() {
        let moov = concat(&[
            mvhd_v0(600, 1825),
            trak(tkhd(576, 1024), Some(mdhd_v0(30_000, 91_250))),
        ]);
        let meta = parse_moov(&moov);
        assert_eq!(meta.duration_ms, Some(3041));
        assert_eq!(meta.width, Some(576));
        assert_eq!(meta.height, Some(1024));
    }

    #[test]
    fn reads_version_1_mvhd() {
        let moov = concat(&[mvhd_v1(90_000, 274_000)]);
        let meta = parse_moov(&moov);
        assert_eq!(meta.duration_ms, Some(3044));
        assert_eq!(meta.width, None);
    }

    #[test]
    fn falls_back_to_mdhd_when_mvhd_has_no_duration() {
        let moov = concat(&[
            mvhd_v0(0, 0),
            trak(tkhd(1080, 1920), Some(mdhd_v0(24_000, 48_000))),
        ]);
        let meta = parse_moov(&moov);
        assert_eq!(meta.duration_ms, Some(2000));
        assert_eq!(meta.width, Some(1080));
        assert_eq!(meta.height, Some(1920));
    }

    #[test]
    fn ignores_audio_track_without_size() {
        let zero = tkhd(0, 0);
        let moov = concat(&[
            mvhd_v0(1000, 3000),
            trak(zero, Some(mdhd_v0(44_100, 132_300))),
            trak(tkhd(720, 1280), None),
        ]);
        let meta = parse_moov(&moov);
        assert_eq!(meta.duration_ms, Some(3000));
        assert_eq!(meta.width, Some(720));
        assert_eq!(meta.height, Some(1280));
    }

    #[test]
    fn reads_moov_after_other_boxes_in_file() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("clip.mp4");
        let ftyp = box_bytes(b"ftyp", b"isom");
        let mdat = box_bytes(b"mdat", &[0u8; 64]);
        let moov = concat(&[mvhd_v0(1000, 2500), trak(tkhd(640, 480), None)]);
        let mut file = Vec::new();
        file.extend_from_slice(&ftyp);
        file.extend_from_slice(&mdat);
        file.extend_from_slice(&box_bytes(b"moov", &moov));
        fs::write(&path, file).unwrap();

        let meta = read(&path);
        assert_eq!(meta.width, Some(640));
        assert_eq!(meta.height, Some(480));
        assert_eq!(meta.duration_ms, Some(2500));
        // 2 回目はキャッシュから同じ値を返す。
        assert_eq!(read(&path), meta);

        // サイズが変わったファイルは読み直す（古い値を返さない）。
        let smaller = concat(&[mvhd_v0(1000, 1500), trak(tkhd(320, 240), None)]);
        let mut replaced = Vec::new();
        replaced.extend_from_slice(&ftyp);
        replaced.extend_from_slice(&box_bytes(b"moov", &smaller));
        fs::write(&path, replaced).unwrap();
        let updated = read(&path);
        assert_eq!(updated.width, Some(320));
        assert_eq!(updated.height, Some(240));
        assert_eq!(updated.duration_ms, Some(1500));
    }

    #[test]
    fn unsupported_or_broken_files_are_empty() {
        let dir = TempDir::new().unwrap();
        let jpg = dir.path().join("image.jpg");
        fs::write(&jpg, b"not a video").unwrap();
        assert!(read(&jpg).is_empty());

        let broken = dir.path().join("broken.mp4");
        fs::write(&broken, b"not a box").unwrap();
        assert!(read(&broken).is_empty());
    }
}
