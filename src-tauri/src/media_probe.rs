//! #82: 再生できない動画の理由（コーデック）と H.264 への変換。
//!
//! WebView2（Chromium）は HEVC を標準でデコードできないため、`<video>` の
//! `error` だけでは「なぜ再生できないか」が分からない。ここでは同梱の
//! ffmpeg `-i` の出力（stderr）からコンテナ・映像 / 音声コーデックを読み、
//! ライトボックスに理由を出せるようにする。
//!
//! 変換は `libx264`（音声はコピー）で行い、**元ファイルは変更せず**同じ
//! フォルダへ `<name>.h264.mp4` を書き出す。変換中は `convert://progress`
//! で 0–100 の進捗を流す。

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

/// 変換後のパス。元ファイルの拡張子を 1 つ落として `.h264.mp4` を付ける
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

/// 実際の ffmpeg で H.264（音声コピー）へ変換する。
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

/// 変換の段取り（出力先の決定・完了確認）と、実際の実行を分けたもの。
///
/// テストでは `run` に「出力先へファイルを書くだけの偽 ffmpeg」を渡し、
/// 別ファイルができて元ファイルが変わらないことを確認する。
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
    let output = h264_output_path(input);
    if output == input {
        return Err("変換先が元ファイルと同じになります".to_string());
    }

    run(&output, on_progress)?;

    let meta = std::fs::metadata(&output).map_err(|error| {
        format!(
            "変換後のファイルを確認できません（{}）: {error}",
            output.display()
        )
    })?;
    if !meta.is_file() || meta.len() == 0 {
        let _ = std::fs::remove_file(&output);
        return Err("変換後のファイルが空でした".to_string());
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
    let mut command = ffmpeg_command(ffmpeg);
    command
        .args(["-loglevel", "error", "-y"])
        .arg("-i")
        .arg(input)
        // 映像だけ H.264 へ。音声はコピー（要件どおり再エンコードしない）。
        .args(["-map", "0:v:0", "-map", "0:a:0?"])
        .args([
            "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
        ])
        .args(["-c:a", "copy", "-movflags", "+faststart"])
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(output)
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
            let value = line
                .strip_prefix("out_time_us=")
                .or_else(|| line.strip_prefix("out_time_ms="));
            let Some(value) = value else {
                continue;
            };
            let Ok(micros) = value.trim().parse::<i64>() else {
                continue;
            };
            if let Some(total_us) = total_us {
                let percent = (micros.saturating_mul(100) / total_us).clamp(0, 99) as u8;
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
