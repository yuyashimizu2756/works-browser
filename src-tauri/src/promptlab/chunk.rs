//! プロンプトの文単位分割とロール推定（#117）。
//!
//! prompt_lab の `scan.mjs` にある `chunkPrompt` / `roleOf` / `ROLE_RULES` /
//! `SPLIT_RE` を Rust へ移植したもの。判定順・正規表現・「32 文字未満の断片は
//! 前の文に結合」「`<d>` を含む断片は結合しない」まで同じ挙動にしてある。
//!
//! 正規表現クレートは依存に無いため、同じ意味の照合を手書きで行う。単語境界は
//! JavaScript の `\b` に合わせて ASCII の `[A-Za-z0-9_]` だけを単語構成文字と
//! みなす（日本語の文字は境界になる）。

use serde::{Deserialize, Serialize};

use super::category::{classify, Category};

/// 文の役割。JSON へは小文字の文字列（`"identity"` など）で出す。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Identity,
    Camera,
    Style,
    Light,
    Dialogue,
    Audio,
    Action,
}

/// 分割された 1 文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Chunk {
    pub text: String,
    /// #117 の文の役割（従来どおり）。
    pub role: Role,
    /// #205 の候補カテゴリ。バッチ候補の追加はこちらを使う。
    pub category: Category,
}

/// 結合するかどうかの境目（これ未満の断片は前の文にくっつける）。
const MIN_CHUNK_CHARS: usize = 32;

/// 文末とみなす記号。
fn is_terminator(ch: char) -> bool {
    matches!(ch, '.' | '!' | '?')
}

/// プロンプトを文単位のチャンクへ分け、ロールを付ける。
///
/// 改行コード（CRLF）・連続する空白・空文字を吸収し、文末記号の後の空白と
/// 改行で区切る。32 文字未満の断片は前の文へ結合するが、`<d>` を含む断片は
/// セリフとして独立させる。
pub fn chunk_prompt(raw: &str) -> Vec<Chunk> {
    let text = normalize(raw);
    let parts = split_sentences(&text);
    merge_fragments(parts)
        .into_iter()
        .map(|text| Chunk {
            role: role_of(&text),
            category: classify(&text),
            text,
        })
        .collect()
}

/// 文を判定し、最初に当てはまったロールを返す。
///
/// 判定順は audio → dialogue → identity → camera → style → light で、
/// どれにも当てはまらなければ action。
pub fn role_of(text: &str) -> Role {
    // 元の正規表現は `/i` なので、ASCII の範囲だけ小文字にしてから照合する。
    let text = text.to_ascii_lowercase();
    if matches_any(&text, AUDIO_NEEDLES) {
        Role::Audio
    } else if matches_any(&text, DIALOGUE_NEEDLES) {
        Role::Dialogue
    } else if matches_any(&text, IDENTITY_NEEDLES) {
        Role::Identity
    } else if matches_any(&text, CAMERA_NEEDLES) {
        Role::Camera
    } else if matches_any(&text, STYLE_NEEDLES) {
        Role::Style
    } else if matches_any(&text, LIGHT_NEEDLES) {
        Role::Light
    } else {
        Role::Action
    }
}

/// 元の正規表現 1 つ分の照合方法。
#[derive(Clone, Copy)]
enum Needle {
    /// 部分一致（大文字小文字は呼び出し側で吸収済み）。
    Plain(&'static str),
    /// 単語境界付き（元の `\b...\b`）。
    Word(&'static str),
    /// `<Picture\s*\d`。タグの後ろに空白を挟んで数字が続くか。
    PictureTag,
}

/// `ROLE_RULES` の audio。
const AUDIO_NEEDLES: &[Needle] = &[
    Needle::Plain("soundscape"),
    Needle::Word("sound"),
    Needle::Plain("room tone"),
    Needle::Plain("audio"),
    Needle::Plain("ambien"),
    Needle::Plain("non_diegetic"),
    Needle::Plain("music"),
];

/// `ROLE_RULES` の dialogue。
const DIALOGUE_NEEDLES: &[Needle] = &[
    Needle::Plain("<d>"),
    Needle::Plain("japanese]"),
    Needle::Word("says"),
    Needle::Plain("whisper"),
    Needle::Plain("moan"),
    Needle::Word("voice"),
    Needle::Plain("breath"),
];

/// `ROLE_RULES` の identity。
const IDENTITY_NEEDLES: &[Needle] = &[
    Needle::PictureTag,
    Needle::Word("exact face"),
    Needle::Word("hair"),
    Needle::Word("bob"),
    Needle::Word("bangs"),
    Needle::Plain("petite"),
    // 元は `breasts?`（breast / breasts）。
    Needle::Plain("breast"),
    Needle::Plain("pale skin"),
    Needle::Plain("matte skin"),
    Needle::Plain("adult woman"),
    Needle::Plain("body is"),
    Needle::Plain("only woman"),
    Needle::Plain("adult men"),
];

/// `ROLE_RULES` の camera。
const CAMERA_NEEDLES: &[Needle] = &[
    Needle::Word("camera"),
    Needle::Word("lens"),
    Needle::Word("shot"),
    Needle::Word("take"),
    Needle::Word("pan"),
    Needle::Word("tilt"),
    Needle::Word("zoom"),
    Needle::Word("focus"),
    Needle::Plain("composition"),
    Needle::Word("angle"),
    Needle::Word("pov"),
    Needle::Plain("framing"),
    Needle::Word("cut"),
    Needle::Plain("frame edges"),
];

/// `ROLE_RULES` の style。
const STYLE_NEEDLES: &[Needle] = &[
    Needle::Plain("footage"),
    Needle::Plain("amateur"),
    Needle::Plain("candid"),
    Needle::Plain("noise"),
    Needle::Plain("grain"),
    Needle::Plain("retouch"),
    Needle::Plain("documentary"),
    Needle::Plain("handheld"),
    Needle::Plain("vhs"),
    Needle::Plain("digital camcorder"),
    Needle::Plain("low contrast"),
    Needle::Plain("vignett"),
];

/// `ROLE_RULES` の light。
const LIGHT_NEEDLES: &[Needle] = &[
    Needle::Word("light"),
    Needle::Word("lit"),
    Needle::Plain("neon"),
    Needle::Plain("lamp"),
    Needle::Plain("shadow"),
    Needle::Plain("flash"),
    Needle::Plain("daylight"),
    Needle::Plain("sunlight"),
    Needle::Plain("backlit"),
];

fn matches_any(haystack: &str, needles: &[Needle]) -> bool {
    needles.iter().any(|needle| match needle {
        Needle::Plain(pattern) => haystack.contains(pattern),
        Needle::Word(pattern) => contains_word(haystack, pattern),
        Needle::PictureTag => contains_picture_tag(haystack),
    })
}

/// JavaScript の `\w` に合わせた単語構成文字（ASCII のみ）。
fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

/// `\b` 付きの部分一致。単語の途中（`hairbrush` の `hair` など）は拾わない。
fn contains_word(haystack: &str, needle: &str) -> bool {
    let mut from = 0;
    while let Some(found) = haystack[from..].find(needle) {
        let start = from + found;
        let end = start + needle.len();
        let before_ok = haystack[..start]
            .chars()
            .next_back()
            .is_none_or(|ch| !is_word_char(ch));
        let after_ok = haystack[end..]
            .chars()
            .next()
            .is_none_or(|ch| !is_word_char(ch));
        if before_ok && after_ok {
            return true;
        }
        // 重なり合う候補も見落とさないよう 1 文字だけ進める。
        from = start + haystack[start..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// `<Picture\s*\d` の照合。`<Picture 3` や `<picture\t12` を拾う。
fn contains_picture_tag(haystack: &str) -> bool {
    const TAG: &str = "<picture";
    let mut from = 0;
    while let Some(found) = haystack[from..].find(TAG) {
        let start = from + found;
        let rest = haystack[start + TAG.len()..].trim_start_matches(char::is_whitespace);
        if rest.chars().next().is_some_and(|ch| ch.is_ascii_digit()) {
            return true;
        }
        from = start + haystack[start..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// CR を落とし、連続する空白・タブを 1 つにまとめ、前後の空白を除く。
/// 改行は文の区切りとして残す。
fn normalize(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_spaces = false;
    for ch in raw.chars() {
        match ch {
            '\r' => {}
            ' ' | '\t' => {
                if !in_spaces {
                    out.push(' ');
                    in_spaces = true;
                }
            }
            _ => {
                out.push(ch);
                in_spaces = false;
            }
        }
    }
    out.trim().to_string()
}

/// 文末記号の後の空白、または改行で区切る（元の `SPLIT_RE`）。
fn split_sentences(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut index = 0;

    while index < chars.len() {
        let ch = chars[index];
        // 改行はそれ自体が区切り。連続する改行はまとめて飛ばす。
        if ch == '\n' {
            push_part(&mut parts, &mut current);
            index += 1;
            while index < chars.len() && chars[index].is_whitespace() {
                index += 1;
            }
            continue;
        }

        current.push(ch);
        // 文末記号の直後が空白なら、そこで切って空白を読み飛ばす。
        if is_terminator(ch)
            && chars
                .get(index + 1)
                .is_some_and(|next| next.is_whitespace())
        {
            push_part(&mut parts, &mut current);
            index += 1;
            while index < chars.len() && chars[index].is_whitespace() {
                index += 1;
            }
            continue;
        }
        index += 1;
    }

    push_part(&mut parts, &mut current);
    parts
}

/// 前後の空白を落として空でなければ積む。
fn push_part(parts: &mut Vec<String>, current: &mut String) {
    let part = current.trim();
    if !part.is_empty() {
        parts.push(part.to_string());
    }
    current.clear();
}

/// 32 文字未満の断片を前の文へ結合する。`<d>` を含む断片は結合しない。
///
/// 文字数は char 単位で数える（日本語でも元の `length` と一致する）。
fn merge_fragments(parts: Vec<String>) -> Vec<String> {
    let mut merged: Vec<String> = Vec::with_capacity(parts.len());
    for part in parts {
        match merged.last_mut() {
            Some(prev) if prev.chars().count() < MIN_CHUNK_CHARS && !prev.contains("<d>") => {
                prev.push(' ');
                prev.push_str(&part);
            }
            _ => merged.push(part),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_prompt_splits_into_sentences_with_roles() {
        // 合成したプロンプト（実在の作品のものではない）
        let prompt = "Medium shot of a quiet workshop, camera slowly pans across the bench. \
                      The room tone is soft and steady. \
                      An adult woman with short hair stands by the window. \
                      A lamp casts a warm light over the desk. \
                      \"Ready,\" she says in a low voice. \
                      She turns the page with one hand.";

        let chunks = chunk_prompt(prompt);

        assert_eq!(
            chunks,
            vec![
                Chunk {
                    text: "Medium shot of a quiet workshop, camera slowly pans across the bench."
                        .to_string(),
                    role: Role::Camera,
                    category: Category::Camera,
                },
                Chunk {
                    text: "The room tone is soft and steady.".to_string(),
                    role: Role::Audio,
                    category: Category::Style,
                },
                Chunk {
                    text: "An adult woman with short hair stands by the window.".to_string(),
                    role: Role::Identity,
                    category: Category::Hair,
                },
                Chunk {
                    text: "A lamp casts a warm light over the desk.".to_string(),
                    role: Role::Light,
                    category: Category::Lighting,
                },
                Chunk {
                    text: "\"Ready,\" she says in a low voice.".to_string(),
                    role: Role::Dialogue,
                    category: Category::Dialogue,
                },
                Chunk {
                    text: "She turns the page with one hand.".to_string(),
                    role: Role::Action,
                    category: Category::Action,
                },
            ]
        );
        assert_eq!(chunks.len(), 6);
    }

    #[test]
    fn role_of_covers_every_role() {
        assert_eq!(role_of("A quiet soundscape fades in."), Role::Audio);
        assert_eq!(role_of("She whispers softly."), Role::Dialogue);
        assert_eq!(role_of("Petite figure with pale skin."), Role::Identity);
        assert_eq!(role_of("Slow zoom toward the door."), Role::Camera);
        assert_eq!(role_of("Handheld footage with grain."), Role::Style);
        assert_eq!(role_of("Neon glow on the wall."), Role::Light);
        assert_eq!(role_of("She opens the door and walks out."), Role::Action);
    }

    #[test]
    fn role_of_uses_rule_order() {
        // audio が dialogue より先
        assert_eq!(role_of("A voice over the room tone."), Role::Audio);
        // dialogue が identity より先
        assert_eq!(role_of("She says her hair is short."), Role::Dialogue);
        // camera が style / light より先
        assert_eq!(
            role_of("The camera catches the handheld neon light."),
            Role::Camera
        );
    }

    #[test]
    fn role_of_respects_word_boundaries() {
        assert_eq!(role_of("A hairbrush rests on the table."), Role::Action);
        assert_eq!(role_of("The panorama covers the wall."), Role::Action);
        assert_eq!(role_of("A takeaway box on the counter."), Role::Action);
        assert_eq!(role_of("Hair tied back."), Role::Identity);
        assert_eq!(role_of("A sound booth in the corner."), Role::Audio);
    }

    #[test]
    fn role_of_matches_picture_tag_with_optional_space() {
        assert_eq!(role_of("Reference <Picture 12> for later."), Role::Identity);
        assert_eq!(role_of("Reference <picture\t7> for later."), Role::Identity);
        // 数字が続かないタグは identity ではない
        assert_eq!(role_of("Reference <Pictures 12> for later."), Role::Action);
    }

    #[test]
    fn crlf_and_blank_lines_split_sentences() {
        let prompt =
            "The camera rests on a tripod by the door.\r\n\r\nThe room tone is low and steady.";
        let chunks = chunk_prompt(prompt);

        assert_eq!(
            chunks,
            vec![
                Chunk {
                    text: "The camera rests on a tripod by the door.".to_string(),
                    role: Role::Camera,
                    category: Category::Camera,
                },
                Chunk {
                    text: "The room tone is low and steady.".to_string(),
                    role: Role::Audio,
                    category: Category::Style,
                },
            ]
        );
    }

    #[test]
    fn consecutive_spaces_and_tabs_are_collapsed() {
        let chunks = chunk_prompt("A\t\tlamp    glows.   She   waits.");
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].text, "A lamp glows. She waits.");
        assert_eq!(chunks[0].role, Role::Light);
    }

    #[test]
    fn short_fragment_is_merged_into_previous_sentence() {
        let chunks = chunk_prompt("She turns. Then smiles at the window with a calm face.");
        assert_eq!(chunks.len(), 1);
        assert_eq!(
            chunks[0].text,
            "She turns. Then smiles at the window with a calm face."
        );
        assert_eq!(chunks[0].role, Role::Action);
    }

    #[test]
    fn fragment_with_dialogue_tag_is_not_merged() {
        let chunks = chunk_prompt("<d>Hi.</d>\nShe waits by the door for a long moment.");
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].text, "<d>Hi.</d>");
        assert_eq!(chunks[0].role, Role::Dialogue);
        assert_eq!(chunks[1].text, "She waits by the door for a long moment.");
        assert_eq!(chunks[1].role, Role::Action);
    }

    #[test]
    fn merge_threshold_is_32_characters() {
        // 32 文字ちょうどは結合しない
        let exactly = "The room tone is low and steady. It hums.";
        assert_eq!("The room tone is low and steady.".chars().count(), 32);
        assert_eq!(chunk_prompt(exactly).len(), 2);

        // 31 文字なら次の文と結合する
        let shorter = "The room tone is low and stead. It hums.";
        assert_eq!("The room tone is low and stead.".chars().count(), 31);
        let chunks = chunk_prompt(shorter);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].text, "The room tone is low and stead. It hums.");
    }

    #[test]
    fn japanese_text_is_handled_and_ascii_words_still_match() {
        // 「。」は区切りにならない（元の SPLIT_RE は . ! ? のみ）ので、
        // 改行で分かれた短い断片が前の文へ結合される。
        let chunks = chunk_prompt("静かな部屋。\ncamera slowly moves in.");
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].text, "静かな部屋。 camera slowly moves in.");
        assert_eq!(chunks[0].role, Role::Camera);

        // ロールの手がかりは英単語だけなので、日本語だけなら action
        assert_eq!(role_of("彼女は静かに笑う。"), Role::Action);
    }

    #[test]
    fn empty_input_returns_no_chunks() {
        assert!(chunk_prompt("").is_empty());
        assert!(chunk_prompt("   \n\t\r\n ").is_empty());
        assert!(chunk_prompt("\r\n").is_empty());
    }

    #[test]
    fn roles_serialize_as_lowercase_strings() {
        let pairs = [
            (Role::Identity, "\"identity\""),
            (Role::Camera, "\"camera\""),
            (Role::Style, "\"style\""),
            (Role::Light, "\"light\""),
            (Role::Dialogue, "\"dialogue\""),
            (Role::Audio, "\"audio\""),
            (Role::Action, "\"action\""),
        ];
        for (role, expected) in pairs {
            assert_eq!(serde_json::to_string(&role).unwrap(), expected);
        }
    }

    #[test]
    fn chunk_serializes_text_then_role_and_category() {
        let chunk = Chunk {
            text: "A lamp glows.".to_string(),
            role: Role::Light,
            category: Category::Lighting,
        };
        assert_eq!(
            serde_json::to_string(&chunk).unwrap(),
            r#"{"text":"A lamp glows.","role":"light","category":"lighting"}"#
        );
    }
}
