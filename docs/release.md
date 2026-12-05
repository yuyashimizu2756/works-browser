
## リリースノートの必須項目

リリースノートは次の順で書く（**先頭が「更新はアンインストールしない（上書き）」**）。

1. **更新方法（最初に書く）**: 「アンインストール不要。新しい `setup.exe` をそのまま実行して上書きする」と明記する（設定・索引・サムネイル・ピン留めを消さないため）
2. **SmartScreen**: 「詳細情報 → 実行」と SHA-256 の案内を入れる
3. **代替の配布形式（後段）**: ポータブル版は同じ場所の `works-browser.exe` を置き換える、MSI は MSI が必要な場合のみ、と補足する

## バージョン番号の運用

- リリースごとに **3か所** のバージョンを揃えて上げる（忘れるとアプリ内の表示とインストーラ名が同じままになる）
  - `package.json`
  - `src-tauri/tauri.conf.json`
  - `src-tauri/Cargo.toml`
- 派生ファイルは手で書かず、コマンドで追従させる
  - `src-tauri/Cargo.lock` は `cargo check`
  - `package-lock.json` は `npm install --package-lock-only --ignore-scripts`
- タグは `v<version>`（例: `v0.1.1`）。**タグとバージョンを一致させる**
- 最新リリースだけ残す運用（旧タグ・旧リリースは削除）なので、本文末尾の自動生成リンク `compare/<旧タグ>...<新タグ>` は旧タグを消した時点で 404 になる。公開後に `commits/<新タグ>` へ差し替える
  - `gh release view v0.1.6 --json body --jq .body > body.md` → リンクを書き換え → `gh release edit v0.1.6 --notes-file body.md`（PowerShell のリダイレクトは文字化けするので UTF-8 で読み書きする）
- alpha の間は `0.1.x` を1つずつ上げ、正式版で `1.0.0` に置き換える

## Tauri の npm / Rust バージョン整合（独自ルール）

`@tauri-apps/api` も含めて npm 側の minor を Rust 側 `tauri`（`src-tauri/Cargo.lock` の解決済み
バージョン）と一致させるのは、本家 `tauri-cli` が強制する cli ↔ tauri より厳しい**このリポジトリ
独自のルール**（api だけの Dependabot bump でも落ちる）。`npm run check:tauri` が CI と
リリース（`npm ci` の後・`tauri build` の前）で走り、解釈できない指定（`latest` / `workspace:*`
など）も含めて不整合はビルド前に止まる。

## ffmpeg sidecar の更新手順（取得元ごとに URL・SHA-256・サイズの3点を同時に更新）

リリースビルドは gyan.dev の **バージョン固定 ZIP** を取得し、公開 SHA-256 とサイズを
照合してから sidecar に同梱する。`ffmpeg-release-essentials.zip` のような「常に最新」を
指す可変 URL は、配布元での差し替えを検知できないため使わない。

取得は最大 3 回まで（5s / 15s / 45s のバックオフ）再試行し、それでも失敗したときだけ
代替ミラーへ切り替える（#197）。ミラーも**バージョン固定 URL** のみ許可し、`/latest/` を
含む URL は `scripts/fetch-ffmpeg.ps1` が受け付けない。検証（SHA-256 / サイズ）は取得元に
関係なく毎回行い、ハッシュ不一致はミラーへ逃げずその場でビルドを止める（別物をサイレントに
入れない）。

検証済み ZIP は `actions/cache` に保存される（キーは
`ffmpeg-<プライマリの SHA-256>-<ミラーの SHA-256>`）。2 回目以降はダウンロードせず
キャッシュを使うが、復元した ZIP も同じ検証を通ってから展開する。

現在の値:

| 取得元 | URL | SHA-256 | サイズ |
|---|---|---|---|
| gyan.dev（プライマリ） | `https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip` | `b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd` | `119467219` B（約 113.9 MiB） |
| BtbN autobuild（ミラー） | `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-win64-gpl-9.1.zip` | `9eed0a1d7afe36f2ecb44c03104a545c62ef87cc017f7d862ea18bffe0204a14` | `204967991` B（約 195.5 MiB） |

- gyan.dev の SHA-256 の出所: 同 URL + `.sha256`（公開 checksum）。サイズの出所: 同 URL の `Content-Length`。
- BtbN の SHA-256 の出所: 同じリリースタグの `checksums.sha256`（実ファイルでも照合済み）。サイズの出所: 同アセットの `Content-Length`。
- BtbN の URL はリリースタグ `autobuild-<日時>` で固定する。`releases/download/latest/...` は
  内容が毎日変わるので使わない。

更新するとき:

1. 新しいバージョンの固定 URL を決める。例:
   `https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-<version>-essentials_build.zip`
2. 公開 checksum を取得し、**64 桁の hex** を確認する。

   ```powershell
   curl.exe -sS https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-<version>-essentials_build.zip.sha256
   ```

3. 実ファイルのサイズを確認する（ダウンロード後の `Get-Item`、または `Content-Length`）。

   ```powershell
   curl.exe -sS -I https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-<version>-essentials_build.zip
   ```

4. ミラーも更新する場合は、**リリースタグ付き URL** とその `checksums.sha256`、サイズを
   同じように確認する（`/latest/` は不可）。

5. `.github/workflows/release.yml` の `FFMPEG_URL` / `FFMPEG_SHA256` / `FFMPEG_SIZE`（と
   ミラーを使うなら `FFMPEG_MIRROR_URL` / `FFMPEG_MIRROR_SHA256` / `FFMPEG_MIRROR_SIZE`）を
   取得元ごとに**3 点同時に**更新する。
6. `scripts/fetch-ffmpeg.ps1` の `-Url` / `-Sha256` / `-Size`（と `-MirrorUrl` /
   `-MirrorSha256` / `-MirrorSize`）の既定値も同じ値に更新する。
7. 実際に取得して検証を通す。

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1
   ```

   同じコマンドをもう一度実行すると、キャッシュ（`-ZipCachePath` を渡した場合）または
   再ダウンロード後に `ffmpeg cache hit` / `ffmpeg zip verified` が出ることを確認する。

8. 失敗経路も確認する。ダミーのハッシュを渡すと `throw` して終了コードが非 0 になること。

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1 `
       -Sha256 0000000000000000000000000000000000000000000000000000000000000000
   ```

   期待するログ（要約）:
   `ffmpeg SHA-256 mismatch: source=primary expected=0000... actual=b9bb...`

9. 取得失敗のログは 1 行で出る（URL・試行回数・HTTP ステータス・理由）。

   ```text
   ffmpeg fetch failed: source=primary attempt=1/4 status=503 url=https://... error=Response status code does not indicate success: 503 (Service Unavailable).
   ```

`release.yml` の「Prepare ffmpeg sidecar」は、ハッシュ不一致・全取得元の失敗のどちらでも
`throw` してワークフローを失敗させる（警告で続行しない）。CI (`ci.yml`) は ffmpeg を
ダウンロードせず空の stub を置くだけなので、検証対象はリリース側のみ。

