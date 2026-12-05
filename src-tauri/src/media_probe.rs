//! #82: 再生できない動画の理由（コーデック）と H.264 への変換。
//!
//! WebView2（Chromium）は HEVC を標準でデコードできないため、`<video>` の
//! `error` だけでは「なぜ再生できないか」が分からない。ここでは同梱の
//! ffmpeg `-i` の出力（stderr）からコンテナ・映像 / 音声コーデックを読み、
//! ライトボックスに理由を出せるようにする。
//!
//! 変換は常に MP4（H.264 + AAC）で行い、**元ファイルは変更せず**同じ
//! フォルダへ `<name>.h264.mp4` を書き出す。音声はまずコピーを試し、
//! MP4 に入らない音声（DTS / TrueHD など）は AAC へ再エンコードして再試行する。
//! 変換中は `convert://progress` で 0–100 の進捗を流す。
//!
//! #84: 出力は一時ファイルに書いて成功時だけ rename する。既に
//! `<name>.h264.mp4` がある場合は `<name>.h264-2.mp4` のように別名を使い、
//! 既存の変換結果を上書きしない。

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use serde::Serialize;

use crate::thumbs::video;

/// `probe_media` の戻り値（UI の案内に使う）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct MediaProbe {
    /// `mov,mp4,m4a,3gp,3g2,mj2` のようなコンテナ名。
    pub container: Option<String>,
    /// `hevc` / `h264` / `vp9` など。
    pub video_codec: Option<String>,
    /// `aac` / `opus` など。音声なしなら `None`。
    pub audio_codec: Option<String>,
    /// 尺（ミリ秒）。読めなければ `None`。
    pub duration_ms: Option<i64>,
    /// 映像の幅（px）。読めなければ `None`。
    pub width: Option<u32>,
    /// 映像の高さ（px）。読めなければ `None`。
    pub height: Option<u32>,
}

/// `convert://progress` のペイロード。
#[derive(Debug, Clone, Serialize)]
pub struct ConvertProgress {
    pub file_id: i64,
    /// 0–100。尺が読めないときは 0 のまま（UI はスピナーを出す）。
    pub percent: u8,
}

/// `convert_to_h264` の戻り値。
#[derive(Debug, Clone, Serialize)]
pub struct ConvertedMedia {
    /// 変換後のフルパス（表示用）。
    pub path: String,
    /// 変換後のファイル名。
    pub name: String,
    pub bytes: u64,
    pub elapsed_ms: u64,
    /// 既定のプレイヤーで開けたか（開けなくても変換自体は成功）。
    pub opened: bool,
}

/// `ffmpeg -i` の stderr を解析する（DOM / プロセスに依存しない純粋関数）。
pub fn parse_input(stderr: &str) -> MediaProbe {
    let mut probe = MediaProbe::default();
    let mut video_seen = false;

    for line in stderr.lines() {
        if probe.container.is_none() {
            probe.container = parse_container(line);
        }
        if probe.duration_ms.is_none() {
            probe.duration_ms = video::parse_duration_ms(line);
        }
        if !video_seen && line.contains("Video:") && !line.contains("attached pic") {
            if let Some(codec) = parse_codec(line, "Video:") {
                probe.video_codec = Some(codec);
                if let Some((width, height)) = parse_dimensions(line) {
                    probe.width = Some(width);
                    probe.height = Some(height);
                }
                video_seen = true;
            }
        }
        if probe.audio_codec.is_none() {
            probe.audio_codec = parse_codec(line, "Audio:");
        }
    }

    probe
}

/// `Input #0, mov,mp4,..., from 'x.mp4':` からコンテナ部分を取り出す。
fn parse_container(line: &str) -> Option<String> {
    let rest = line.trim().strip_prefix("Input #")?;
    let rest = rest.split_once(',')?.1.trim();
    let value = rest.split(", from").next()?.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

/// `Stream #0:0: Video: hevc (Main) ...` から `hevc` を取り出す。
fn parse_codec(line: &str, label: &str) -> Option<String> {
    let index = line.find(label)?;
    let rest = line[index + label.len()..].trim_start();
    let token = rest
        .split(|value: char| value.is_whitespace() || value == ',' || value == '(')
        .next()?;
    if token.is_empty() || token.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(token.to_ascii_lowercase())
    }
}

/// `Stream ... Video: hevc ..., yuv420p, 1080x1920, 30 fps` から解像度を読む。
///
/// ffmpeg は `1080x1920` の形で出す。`0x10` のような16進や `1:1` は拾わない。
fn parse_dimensions(line: &str) -> Option<(u32, u32)> {
    for token in line.split(|ch: char| ch.is_whitespace() || ch == ',' || ch == '[' || ch == ']') {
        let Some((width, height)) = token.split_once('x') else {
            continue;
        };
        if width.is_empty()
            || height.is_empty()
            || !width.chars().all(|ch| ch.is_ascii_digit())
            || !height.chars().all(|ch| ch.is_ascii_digit())
        {
            continue;
        }
        let (Ok(width), Ok(height)) = (width.parse::<u32>(), height.parse::<u32>()) else {
            continue;
        };
        // 8K より大きい値は解像度として扱わない（誤検出よけ）。
        if width > 0 && height > 0 && width <= 8192 && height <= 8192 {
            return Some((width, height));
        }
    }
    None
}

fn ffmpeg_command(ffmpeg: &Path) -> Command {
    let mut command = Command::new(ffmpeg);
    command.args(["-hide_banner", "-nostdin"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // 子プロセスのコンソールウィンドウを出さない
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// ffmpeg `-i` でコンテナ・コーデック・尺を調べる。
///
/// ffmpeg は出力先を指定しないと終了コード 1 になるが、stderr には情報が出る。
/// そのため終了コードは見ず、解析結果に映像ストリームが 1 つも無いときだけ失敗にする。
pub fn probe(ffmpeg: &Path, input: &Path) -> Result<MediaProbe, String> {
    let output = ffmpeg_command(ffmpeg)
        .args(["-loglevel", "info", "-i"])
        .arg(input)
        .output()
        .map_err(|error| format!("ffmpeg を実行できません: {error}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    let probe = parse_input(&stderr);

    if probe.video_codec.is_none() {
        let reason = stderr
            .lines()
            .map(str::trim)
            .rfind(|line| !line.is_empty())
            .unwrap_or("ffmpeg が映像ストリームを見つけられませんでした");
        return Err(format!("動画の情報を取得できません: {reason}"));
    }

    Ok(probe)
}

/// 変換後の基本パス。元ファイルの拡張子を 1 つ落として `.h264.mp4` を付ける
/// （`clip.mp4` → `clip.h264.mp4`）。元ファイルと同じフォルダに作る。
pub fn h264_output_path(input: &Path) -> PathBuf {
    let mut name = input
        .file_stem()
        .map(|value| value.to_os_string())
        .unwrap_or_else(|| OsString::from("converted"));
    if name.is_empty() {
        name = OsString::from("converted");
    }
    name.push(".h264.mp4");
    input.with_file_name(name)
}

/// #84: 既存ファイルを避けた変換先。`clip.h264.mp4` があれば
/// `clip.h264-2.mp4`、それもあれば `clip.h264-3.mp4` … を返す。
pub fn unique_h264_output_path(input: &Path) -> PathBuf {
    let base = h264_output_path(input);
    if !base.exists() {
        return base;
    }
    let parent = base.parent().map(Path::to_path_buf).unwrap_or_default();
    let stem = base
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "converted.h264".to_string());
    let mut index = 2_u64;
    loop {
        let candidate = parent.join(format!("{stem}-{index}.mp4"));
        if !candidate.exists() {
            return candidate;
        }
        index += 1;
    }
}

/// #84: 変換中に ffmpeg が書く一時ファイル。出力と同じフォルダに置き、
/// 成功時だけ [`std::fs::rename`] で最終名へ移す（別ボリューム間の移動を避ける）。
fn temp_output_path(output: &Path) -> PathBuf {
    let name = output
        .file_name()
        .map(|value| value.to_os_string())
        .unwrap_or_else(|| OsString::from("converted.h264.mp4"));
    let mut temp = OsString::from(".");
    temp.push(name);
    temp.push(format!(".{}.part", std::process::id()));
    output.with_file_name(temp)
}

/// #86: 変換時の音声の扱い。まずコピーを試し、失敗したら AAC へ再エンコードする。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioMode {
    /// `-c:a copy`（MP4 に入る音声なら再エンコードしない）。
    Copy,
    /// `-c:a aac`（DTS / TrueHD など MP4 に入らない音声のフォールバック）。
    Aac,
}

/// #86: 音声の試行順。テストできるよう純粋な定数にしている。
pub const AUDIO_FALLBACK_MODES: [AudioMode; 2] = [AudioMode::Copy, AudioMode::Aac];

/// #84: ffmpeg の引数（`-hide_banner` / `-nostdin` を除く）。テストできるよう
/// 純粋関数にしている。`output` は一時ファイルでも最終ファイルでもよい。
pub fn ffmpeg_args(input: &Path, output: &Path, audio: AudioMode) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["-loglevel", "error", "-y", "-i"]
        .iter()
        .map(OsString::from)
        .collect();
    args.push(input.as_os_str().to_os_string());
    for value in [
        // 映像だけ H.264 へ。音声は呼び出し側が選んだモード（まずコピー）。
        "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
        "-pix_fmt", "yuv420p", "-c:a",
    ] {
        args.push(OsString::from(value));
    }
    match audio {
        AudioMode::Copy => args.push(OsString::from("copy")),
        AudioMode::Aac => {
            args.push(OsString::from("aac"));
            args.push(OsString::from("-b:a"));
            args.push(OsString::from("192k"));
        }
    }
    for value in [
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        "-nostats",
        // #86: 一時ファイルは拡張子が `.part` なので、ffmpeg に MP4 を明示する
        //（拡張子から出力形式を推測させない）。
        "-f",
        "mp4",
    ] {
        args.push(OsString::from(value));
    }
    args.push(output.as_os_str().to_os_string());
    args
}

/// #84: `-progress` の 1 行から進捗（0–99%）を求める。尺が無いときは `None`。
///
/// ffmpeg は `out_time_us` と `out_time_ms` の両方を出すが、どちらも
/// マイクロ秒として扱う（`out_time_ms` は名前と違いミリ秒ではない）。
pub fn parse_progress_line(line: &str, total_us: Option<i64>) -> Option<u8> {
    let value = line
        .strip_prefix("out_time_us=")
        .or_else(|| line.strip_prefix("out_time_ms="))?;
    let micros = value.trim().parse::<i64>().ok()?;
    let total_us = total_us.filter(|total| *total > 0)?;
    Some((micros.saturating_mul(100) / total_us).clamp(0, 99) as u8)
}

/// 実際の ffmpeg で H.264（音声はコピー、失敗時は AAC）へ変換する。
///
/// 元ファイルは読むだけで、書き込みは常に [`h264_output_path`] の別ファイルへ行う。
pub fn transcode_to_h264(
    ffmpeg: &Path,
    input: &Path,
    on_progress: &mut dyn FnMut(u8),
) -> Result<PathBuf, String> {
    let duration_ms = probe(ffmpeg, input).ok().and_then(|info| info.duration_ms);
    transcode_to_h264_with(input, on_progress, |output, progress| {
        run_ffmpeg(ffmpeg, input, output, duration_ms, progress)
    })
}

/// 変換の段取り（出力先の決定・一時ファイル→rename・完了確認）と、実際の実行を
/// 分けたもの。
///
/// テストでは `run` に「出力先へファイルを書くだけの偽 ffmpeg」を渡し、
/// 別ファイルができて元ファイルが変わらないことを確認する。`run` が受け取る
/// パスは一時ファイルで、成功したときだけ最終名へ rename される（#84）。
pub fn transcode_to_h264_with<F>(
    input: &Path,
    on_progress: &mut dyn FnMut(u8),
    run: F,
) -> Result<PathBuf, String>
where
    F: FnOnce(&Path, &mut dyn FnMut(u8)) -> Result<(), String>,
{
    if !input.is_file() {
        return Err("元の動画が見つかりません".to_string());
    }
    let output = unique_h264_output_path(input);
    if output == input {
        return Err("変換先が元ファイルと同じになります".to_string());
    }
    let temp = temp_output_path(&output);
    // 前回の異常終了で残った同じ名前の一時ファイルを消す（最終ファイルには触れない）。
    let _ = std::fs::remove_file(&temp);

    if let Err(error) = run(&temp, on_progress) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }

    let meta = match std::fs::metadata(&temp) {
        Ok(meta) => meta,
        Err(error) => {
            let _ = std::fs::remove_file(&temp);
            return Err(format!(
                "変換後のファイルを確認できません（{}）: {error}",
                temp.display()
            ));
        }
    };
    if !meta.is_file() || meta.len() == 0 {
        let _ = std::fs::remove_file(&temp);
        return Err("変換後のファイルが空でした".to_string());
    }
    // 成功時だけ最終名へ移す。既存ファイルは rename の前に避けているので消さない。
    if let Err(error) = std::fs::rename(&temp, &output) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!(
            "変換後のファイルを保存できません（{}）: {error}",
            output.display()
        ));
    }
    on_progress(100);
    Ok(output)
}

fn run_ffmpeg(
    ffmpeg: &Path,
    input: &Path,
    output: &Path,
    duration_ms: Option<i64>,
    on_progress: &mut dyn FnMut(u8),
) -> Result<(), String> {
    let mut last_error = None;
    // #86: まず音声コピー。DTS / TrueHD など MP4 に入らない音声は失敗するので、
    // AAC へ再エンコードしてもう一度だけ試す。映像が原因の失敗なら同じ理由で終わる。
    for audio in AUDIO_FALLBACK_MODES {
        match run_ffmpeg_once(ffmpeg, input, output, duration_ms, on_progress, audio) {
            Ok(()) => return Ok(()),
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error.unwrap_or_else(|| "H.264 に変換できません".to_string()))
}

fn run_ffmpeg_once(
    ffmpeg: &Path,
    input: &Path,
    output: &Path,
    duration_ms: Option<i64>,
    on_progress: &mut dyn FnMut(u8),
    audio: AudioMode,
) -> Result<(), String> {
    let mut command = ffmpeg_command(ffmpeg);
    command
        .args(ffmpeg_args(input, output, audio))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|error| format!("ffmpeg を起動できません: {error}"))?;

    // stderr は別スレッドで読み切る（パイプが詰まって止まらないように）。
    let stderr_reader = child.stderr.take().map(|mut stderr| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text);
            text
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let total_us = duration_ms.filter(|ms| *ms > 0).map(|ms| ms * 1000);
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(percent) = parse_progress_line(&line, total_us) {
                on_progress(percent);
            }
        }
    }

    let status = child
        .wait()
        .map_err(|error| format!("ffmpeg の終了を待てません: {error}"))?;
    let stderr = stderr_reader
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    if !status.success() {
        // 途中まで書かれた別ファイルは残さない（元ファイルには触れていない）。
        let _ = std::fs::remove_file(output);
        let reason = stderr
            .lines()
            .map(str::trim)
            .rfind(|line| !line.is_empty())
            .unwrap_or("ffmpeg が変換に失敗しました");
        return Err(format!("H.264 に変換できません: {reason}"));
    }

    Ok(())
}

/// 変換にかかった時間を返す小さなラッパー（コマンドから使う）。
pub fn transcode(
    ffmpeg: &Path,
    input: &Path,
    on_progress: &mut dyn FnMut(u8),
) -> Result<(PathBuf, u64), String> {
    let started = Instant::now();
    let output = transcode_to_h264(ffmpeg, input, on_progress)?;
    Ok((output, started.elapsed().as_millis() as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEVC_OUTPUT: &str = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'D:\\tests\\lv_0_20261129215209.mp4.mp4':
  Metadata:
    major_brand     : isom
    minor_version   : 512
  Duration: 00:01:28.86, start: 0.000000, bitrate: 3170 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, bt709, progressive), 480x540, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)
";

    const H264_OUTPUT: &str = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':
  Duration: 00:00:12.34, start: 0.000000, bitrate: 1234 kb/s
  Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)
";

    #[test]
    fn parses_hevc_container_and_codecs() {
        let probe = parse_input(HEVC_OUTPUT);
        assert_eq!(probe.container.as_deref(), Some("mov,mp4,m4a,3gp,3g2,mj2"));
        assert_eq!(probe.video_codec.as_deref(), Some("hevc"));
        assert_eq!(probe.audio_codec.as_deref(), Some("aac"));
        assert_eq!(probe.duration_ms, Some(88_860));
    }

    #[test]
    fn parses_video_dimensions() {
        let probe = parse_input(HEVC_OUTPUT);
        assert_eq!((probe.width, probe.height), (Some(480), Some(540)));

        let probe = parse_input(H264_OUTPUT);
        assert_eq!((probe.width, probe.height), (Some(1920), Some(1080)));

        // `0x31637668` のような16進は解像度として拾わない
        let probe = parse_input(
            "  Stream #0:0(und): Video: h264 (avc1 / 0x31637661), yuv420p, 1080x1920, 30 fps\n",
        );
        assert_eq!((probe.width, probe.height), (Some(1080), Some(1920)));
    }

    #[test]
    fn parses_h264_and_webm_style_output() {
        let probe = parse_input(H264_OUTPUT);
        assert_eq!(probe.video_codec.as_deref(), Some("h264"));
        assert_eq!(probe.audio_codec.as_deref(), Some("aac"));
        assert_eq!(probe.duration_ms, Some(12_340));

        let webm = "\
Input #0, matroska,webm, from 'clip.webm':
  Duration: 00:00:03.00, start: 0.000000, bitrate: 500 kb/s
  Stream #0:0: Video: vp9 (Profile 0), yuv420p(tv), 640x360, 30 fps
  Stream #0:1: Audio: opus, 48000 Hz, stereo, fltp
";
        let probe = parse_input(webm);
        assert_eq!(probe.container.as_deref(), Some("matroska,webm"));
        assert_eq!(probe.video_codec.as_deref(), Some("vp9"));
        assert_eq!(probe.audio_codec.as_deref(), Some("opus"));
    }

    #[test]
    fn skips_attached_pictures_and_reports_unknown_streams() {
        let with_cover = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':
  Duration: 00:00:05.00, start: 0.000000, bitrate: 100 kb/s
  Stream #0:0(und): Video: mjpeg (Baseline) (attached pic), yuvj420p, 600x600
  Stream #0:1(und): Video: hevc (Main), yuv420p, 480x540, 30 fps
";
        let probe = parse_input(with_cover);
        assert_eq!(probe.video_codec.as_deref(), Some("hevc"));

        let unknown = parse_input("Input #0, mov,mp4, from 'x.mp4':\n");
        assert_eq!(unknown.video_codec, None);
        assert_eq!(unknown.container.as_deref(), Some("mov,mp4"));
    }

    #[test]
    fn output_path_stays_next_to_the_source() {
        let input = Path::new("D:\\tests\\clip.mp4");
        assert_eq!(
            h264_output_path(input),
            PathBuf::from("D:\\tests\\clip.h264.mp4")
        );

        // 二重拡張子でも 1 つだけ落として `.h264.mp4` を付ける
        let input = Path::new("D:\\tests\\lv_0_20261129215209.mp4.mp4");
        assert_eq!(
            h264_output_path(input),
            PathBuf::from("D:\\tests\\lv_0_20261129215209.mp4.h264.mp4")
        );

        // 拡張子なしでも同じフォルダに作る
        let input = Path::new("C:\\work\\movie");
        assert_eq!(
            h264_output_path(input),
            PathBuf::from("C:\\work\\movie.h264.mp4")
        );
    }

    #[test]
    fn unique_output_path_avoids_overwriting_existing_results() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("clip.mp4");
        std::fs::write(&input, b"source").unwrap();

        assert_eq!(
            unique_h264_output_path(&input),
            dir.path().join("clip.h264.mp4")
        );

        std::fs::write(dir.path().join("clip.h264.mp4"), b"first").unwrap();
        assert_eq!(
            unique_h264_output_path(&input),
            dir.path().join("clip.h264-2.mp4")
        );

        std::fs::write(dir.path().join("clip.h264-2.mp4"), b"second").unwrap();
        assert_eq!(
            unique_h264_output_path(&input),
            dir.path().join("clip.h264-3.mp4")
        );
    }

    #[test]
    fn builds_ffmpeg_arguments_for_h264_with_audio_copy() {
        let input = Path::new("C:\\work\\clip.mp4");
        let output = Path::new("C:\\work\\.clip.h264.mp4.123.part");
        let args: Vec<String> = ffmpeg_args(input, output, AudioMode::Copy)
            .into_iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();

        assert_eq!(
            args,
            vec![
                "-loglevel",
                "error",
                "-y",
                "-i",
                "C:\\work\\clip.mp4",
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "copy",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-nostats",
                "-f",
                "mp4",
                "C:\\work\\.clip.h264.mp4.123.part",
            ]
        );
    }

    #[test]
    fn builds_aac_fallback_arguments_for_audio_that_mp4_cannot_copy() {
        let input = Path::new("C:\\work\\clip.mkv");
        let output = Path::new("C:\\work\\.clip.h264.mp4.123.part");
        let args: Vec<String> = ffmpeg_args(input, output, AudioMode::Aac)
            .into_iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();

        assert_eq!(
            args,
            vec![
                "-loglevel",
                "error",
                "-y",
                "-i",
                "C:\\work\\clip.mkv",
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-nostats",
                "-f",
                "mp4",
                "C:\\work\\.clip.h264.mp4.123.part",
            ]
        );
    }

    #[test]
    fn tries_audio_copy_first_and_aac_second() {
        assert_eq!(AUDIO_FALLBACK_MODES, [AudioMode::Copy, AudioMode::Aac]);
    }

    #[test]
    fn parses_out_time_progress_in_microseconds() {
        assert_eq!(
            parse_progress_line("out_time_us=500000", Some(1_000_000)),
            Some(50)
        );
        // `out_time_ms` も ffmpeg ではマイクロ秒
        assert_eq!(
            parse_progress_line("out_time_ms=250000", Some(1_000_000)),
            Some(25)
        );
        // 尺を超えても 100% にはしない（完了は変換後の確認で出す）
        assert_eq!(
            parse_progress_line("out_time_us=2000000", Some(1_000_000)),
            Some(99)
        );
        assert_eq!(parse_progress_line("out_time_us=500000", None), None);
        assert_eq!(parse_progress_line("out_time_us=500000", Some(0)), None);
        assert_eq!(
            parse_progress_line("out_time_us=abc", Some(1_000_000)),
            None
        );
        assert_eq!(
            parse_progress_line("progress=continue", Some(1_000_000)),
            None
        );
    }

    #[test]
    fn conversion_writes_another_file_and_keeps_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("clip.mp4");
        let original = b"original bytes".to_vec();
        std::fs::write(&input, &original).unwrap();

        let mut progress = Vec::new();
        let output = transcode_to_h264_with(
            &input,
            &mut |percent| progress.push(percent),
            |output, on_progress| {
                // 偽 ffmpeg: 変換先だけを書く（元ファイルには触れない）
                std::fs::write(output, b"converted bytes").unwrap();
                on_progress(50);
                Ok(())
            },
        )
        .unwrap();

        assert_eq!(output, dir.path().join("clip.h264.mp4"));
        assert_eq!(std::fs::read(&output).unwrap(), b"converted bytes");
        assert_eq!(std::fs::read(&input).unwrap(), original);
        assert_eq!(progress, vec![50, 100]);
    }

    #[test]
    fn conversion_keeps_an_existing_result_and_uses_another_name() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("clip.mp4");
        std::fs::write(&input, b"source bytes").unwrap();
        let existing = dir.path().join("clip.h264.mp4");
        std::fs::write(&existing, b"previous result").unwrap();

        let mut progress = Vec::new();
        let output = transcode_to_h264_with(
            &input,
            &mut |percent| progress.push(percent),
            |output, on_progress| {
                std::fs::write(output, b"second result").unwrap();
                on_progress(40);
                Ok(())
            },
        )
        .unwrap();

        assert_eq!(output, dir.path().join("clip.h264-2.mp4"));
        assert_eq!(std::fs::read(&existing).unwrap(), b"previous result");
        assert_eq!(std::fs::read(&output).unwrap(), b"second result");
        assert_eq!(std::fs::read(&input).unwrap(), b"source bytes");
        assert_eq!(progress, vec![40, 100]);
        // 一時ファイルは残さない
        assert!(std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .all(|entry| !entry.file_name().to_string_lossy().contains(".part")));
    }

    #[test]
    fn failed_conversion_keeps_the_existing_result_and_removes_the_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("clip.mp4");
        std::fs::write(&input, b"source").unwrap();
        let existing = dir.path().join("clip.h264.mp4");
        std::fs::write(&existing, b"previous result").unwrap();

        let error = transcode_to_h264_with(&input, &mut |_| {}, |output, _| {
            // 途中まで書いてから失敗する（既存の clip.h264.mp4 には触れない）
            std::fs::write(output, b"partial").unwrap();
            Err("ffmpeg が止まりました".to_string())
        })
        .unwrap_err();

        assert!(error.contains("止まりました"));
        assert_eq!(std::fs::read(&existing).unwrap(), b"previous result");
        assert_eq!(std::fs::read(&input).unwrap(), b"source");
        assert!(!dir.path().join("clip.h264-2.mp4").exists());
        assert!(std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .all(|entry| !entry.file_name().to_string_lossy().contains(".part")));
    }

    #[test]
    fn failed_conversion_keeps_the_source_and_leaves_no_output() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("clip.mp4");
        std::fs::write(&input, b"original").unwrap();

        let error = transcode_to_h264_with(&input, &mut |_| {}, |_, _| {
            Err("libx264 がありません".to_string())
        })
        .unwrap_err();
        assert!(error.contains("libx264"));
        assert_eq!(std::fs::read(&input).unwrap(), b"original");
        assert!(!dir.path().join("clip.h264.mp4").exists());
    }

    #[test]
    fn missing_ffmpeg_reports_a_reason_without_touching_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("clip.mp4");
        std::fs::write(&input, b"original").unwrap();
        let missing = dir.path().join("no-ffmpeg.exe");

        let error = transcode_to_h264(&missing, &input, &mut |_| {}).unwrap_err();
        assert!(error.contains("ffmpeg"));
        assert_eq!(std::fs::read(&input).unwrap(), b"original");
    }
}
