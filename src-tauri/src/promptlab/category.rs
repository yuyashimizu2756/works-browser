//! 候補のカテゴリ分類（#205）。
//!
//! 候補・バッチ抽出・インポート・再分類で使う **唯一の分類器**。
//! キーワード規則をカテゴリごとに持ち、複数該当したときは
//! [`RULES`] の並び（上ほど優先）で 1 つに決める。
//!
//! - 品質系（`8k` / `photorealistic` / `no watermark` など）は [`Category::Quality`]
//! - 否定・除外（`blurry` / `bad anatomy` / `avoid` など）は [`Category::Negative`]
//! - `<d>…</d>` や `……` だけの行は [`Category::Dialogue`]
//! - どれにも当てはまらなければ [`Category::Style`]（`other` を作らない）
//!
//! 正規表現クレートは依存に無いため、`chunk.rs` と同じく単語境界を手書きで見る。
//! 英字だけを小文字化し、日本語はそのまま照合する。

use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// 候補のカテゴリ。JSON へは小文字の文字列で出す。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Identity,
    Face,
    Hair,
    Body,
    Outfit,
    Nude,
    Pose,
    Action,
    Expression,
    Camera,
    Lighting,
    Place,
    Props,
    Style,
    Quality,
    Negative,
    Dialogue,
}

impl Category {
    /// UI のフィルタと同じ並び（カテゴリ名の辞書順ではなく表示順）。
    pub const ALL: [Category; 17] = [
        Category::Identity,
        Category::Face,
        Category::Hair,
        Category::Body,
        Category::Outfit,
        Category::Nude,
        Category::Pose,
        Category::Action,
        Category::Expression,
        Category::Camera,
        Category::Lighting,
        Category::Place,
        Category::Props,
        Category::Style,
        Category::Quality,
        Category::Negative,
        Category::Dialogue,
    ];

    /// DB の `role` に保存する文字列。
    pub fn as_str(self) -> &'static str {
        match self {
            Category::Identity => "identity",
            Category::Face => "face",
            Category::Hair => "hair",
            Category::Body => "body",
            Category::Outfit => "outfit",
            Category::Nude => "nude",
            Category::Pose => "pose",
            Category::Action => "action",
            Category::Expression => "expression",
            Category::Camera => "camera",
            Category::Lighting => "lighting",
            Category::Place => "place",
            Category::Props => "props",
            Category::Style => "style",
            Category::Quality => "quality",
            Category::Negative => "negative",
            Category::Dialogue => "dialogue",
        }
    }

    /// 保存値・インポート値をカテゴリへ戻す。
    ///
    /// 旧データの `light` は [`Category::Lighting`]、`audio` は
    /// [`Category::Style`] として受け取る（音のカテゴリは #205 で廃止）。
    pub fn parse(value: &str) -> Option<Category> {
        let normalized = value.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "identity" => Some(Category::Identity),
            "face" => Some(Category::Face),
            "hair" => Some(Category::Hair),
            "body" => Some(Category::Body),
            "outfit" => Some(Category::Outfit),
            "nude" => Some(Category::Nude),
            "pose" => Some(Category::Pose),
            "action" => Some(Category::Action),
            "expression" => Some(Category::Expression),
            "camera" => Some(Category::Camera),
            "lighting" | "light" => Some(Category::Lighting),
            "place" => Some(Category::Place),
            "props" => Some(Category::Props),
            "style" => Some(Category::Style),
            "quality" => Some(Category::Quality),
            "negative" => Some(Category::Negative),
            "dialogue" => Some(Category::Dialogue),
            "audio" => Some(Category::Style),
            _ => None,
        }
    }
}

/// 元の正規表現 1 つ分の照合方法。
#[derive(Clone, Copy)]
enum Needle {
    /// 単語境界付き（`\b...\b`）。
    Word(&'static str),
    /// 部分一致（日本語や複数語のフレーズ）。
    Plain(&'static str),
}

/// カテゴリ 1 つ分の規則。上から順に判定する。
struct Rule {
    category: Category,
    needles: &'static [Needle],
}

/// 音のカテゴリは廃止したので、環境音の決まり文句だけは style として先に見る
/// （`room` が place、`voice` が dialogue に取られるのを防ぐ）。
const AMBIENT_STYLE_NEEDLES: &[Needle] = &[
    Needle::Plain("room tone"),
    Needle::Plain("soundscape"),
    Needle::Plain("ambient"),
    Needle::Plain("sound design"),
];

/// 判定順がそのまま優先度。
///
/// `camera > lighting > nude > outfit > hair > body > face > pose > action > expression >
/// place > props > style > quality > identity > negative > dialogue`。
///
/// カメラ言語（`handheld` / `close-up` / `shot` など）が身体の部位に負けないよう
/// `camera` を先頭に置く。裸の記述は衣装・髪・身体より先に `nude` で受ける
/// （「黒い服を脱いで全裸」も裸の話として扱う）。`face` は依頼の一覧に無かったが、
/// 顔の記述を identity へ落とさないため body と pose の間に残している。
/// 否定文（`no ...` / `never ...`）は action / place へ流れないよう、
/// action の手前で quality に倒す（[`is_negation_sentence`]）。
const RULES: &[Rule] = &[
    Rule {
        category: Category::Camera,
        needles: &[
            Needle::Word("camera"),
            Needle::Word("shot"),
            Needle::Word("lens"),
            Needle::Word("angle"),
            Needle::Word("pov"),
            Needle::Plain("close-up"),
            Needle::Plain("closeup"),
            Needle::Plain("wide shot"),
            Needle::Plain("medium shot"),
            Needle::Plain("full shot"),
            Needle::Plain("framing"),
            Needle::Plain("composition"),
            Needle::Plain("point of view"),
            Needle::Plain("handheld"),
            Needle::Plain("fisheye"),
            Needle::Plain("locked-off"),
            Needle::Plain("locked off"),
            Needle::Plain("dolly"),
            Needle::Word("pan"),
            Needle::Word("tilt"),
            Needle::Word("zoom"),
            Needle::Word("focus"),
            Needle::Plain("bokeh"),
            Needle::Plain("35mm"),
            Needle::Plain("50mm"),
            Needle::Plain("85mm"),
            Needle::Plain("24fps"),
            Needle::Plain("aperture"),
            Needle::Plain("depth of field"),
            Needle::Plain("over the shoulder"),
            Needle::Plain("frame edges"),
            Needle::Plain("frame border"),
            Needle::Plain("in frame"),
            Needle::Plain("out of frame"),
            Needle::Plain("肩越し"),
            Needle::Plain("構図"),
            Needle::Plain("カメラ"),
            Needle::Plain("アングル"),
            Needle::Plain("俯瞰"),
            Needle::Plain("煽り"),
            Needle::Plain("望遠"),
            Needle::Plain("広角"),
        ],
    },
    Rule {
        category: Category::Lighting,
        needles: &[
            Needle::Word("lighting"),
            Needle::Word("light"),
            Needle::Word("lit"),
            Needle::Word("neon"),
            Needle::Word("lamp"),
            Needle::Word("lantern"),
            Needle::Word("glow"),
            Needle::Word("shadow"),
            Needle::Word("shadows"),
            Needle::Word("flash"),
            Needle::Word("daylight"),
            Needle::Word("sunlight"),
            Needle::Word("moonlight"),
            Needle::Word("sun"),
            Needle::Word("midday"),
            Needle::Word("daylight"),
            Needle::Word("overcast"),
            Needle::Word("dusk"),
            Needle::Word("twilight"),
            Needle::Word("dawn"),
            Needle::Plain("window light"),
            Needle::Plain("natural light"),
            Needle::Plain("ambient light"),
            Needle::Word("candle"),
            Needle::Word("candlelight"),
            Needle::Word("fluorescent"),
            Needle::Plain("rim light"),
            Needle::Plain("backlight"),
            Needle::Plain("backlit"),
            Needle::Plain("golden hour"),
            Needle::Plain("blue hour"),
            Needle::Plain("studio light"),
            Needle::Plain("softbox"),
            Needle::Plain("ハイキー"),
            Needle::Plain("ローキー"),
            Needle::Plain("光"),
            Needle::Plain("照明"),
            Needle::Plain("ライティング"),
            Needle::Plain("逆光"),
            Needle::Plain("影"),
            Needle::Plain("ネオン"),
            Needle::Plain("夕日"),
            Needle::Plain("朝日"),
        ],
    },
    Rule {
        // 裸は衣装・身体より先に見る。`bare` は単語境界なので `barefoot` は拾わない。
        category: Category::Nude,
        needles: &[
            Needle::Word("nude"),
            Needle::Word("naked"),
            Needle::Word("topless"),
            Needle::Word("bottomless"),
            Needle::Word("bare"),
            Needle::Word("undressed"),
            Needle::Plain("completely nude"),
            Needle::Plain("fully nude"),
            Needle::Plain("全裸"),
            Needle::Plain("裸"),
        ],
    },
    Rule {
        category: Category::Outfit,
        needles: &[
            Needle::Word("wearing"),
            Needle::Word("dressed"),
            Needle::Word("outfit"),
            Needle::Word("clothes"),
            Needle::Word("clothing"),
            Needle::Word("shirt"),
            Needle::Word("t-shirt"),
            Needle::Word("coat"),
            Needle::Word("jacket"),
            Needle::Word("skirt"),
            Needle::Word("dress"),
            Needle::Word("pants"),
            Needle::Word("jeans"),
            Needle::Word("trousers"),
            Needle::Word("shorts"),
            Needle::Word("sweater"),
            Needle::Word("hoodie"),
            Needle::Word("uniform"),
            Needle::Word("suit"),
            Needle::Word("tie"),
            Needle::Word("necktie"),
            Needle::Word("hat"),
            Needle::Word("cap"),
            Needle::Word("glasses"),
            Needle::Word("sunglasses"),
            Needle::Word("scarf"),
            Needle::Word("gloves"),
            Needle::Word("boots"),
            Needle::Word("shoes"),
            Needle::Word("sneakers"),
            Needle::Word("heels"),
            Needle::Word("lingerie"),
            Needle::Word("swimsuit"),
            Needle::Word("bikini"),
            Needle::Word("armor"),
            Needle::Word("costume"),
            Needle::Word("jewelry"),
            Needle::Word("necklace"),
            Needle::Word("earrings"),
            Needle::Plain("buttoned"),
            Needle::Plain("opaque"),
            Needle::Plain("服"),
            Needle::Plain("衣装"),
            Needle::Plain("着て"),
            Needle::Plain("着た"),
            Needle::Plain("コート"),
            Needle::Plain("シャツ"),
            Needle::Plain("スカート"),
            Needle::Plain("ドレス"),
            Needle::Plain("制服"),
            Needle::Plain("帽子"),
            Needle::Plain("眼鏡"),
            Needle::Plain("靴"),
        ],
    },
    Rule {
        category: Category::Hair,
        needles: &[
            Needle::Word("hair"),
            Needle::Word("hairstyle"),
            Needle::Word("bob"),
            Needle::Word("bangs"),
            Needle::Word("ponytail"),
            Needle::Word("braid"),
            Needle::Word("braids"),
            Needle::Word("bun"),
            Needle::Word("curls"),
            Needle::Word("curly"),
            Needle::Word("wavy"),
            Needle::Word("blonde"),
            Needle::Word("brunette"),
            Needle::Word("redhead"),
            Needle::Plain("long hair"),
            Needle::Plain("short hair"),
            Needle::Plain("silver hair"),
            Needle::Plain("white hair"),
            Needle::Plain("black hair"),
            Needle::Plain("髪"),
            Needle::Plain("前髪"),
            Needle::Plain("ポニーテール"),
            Needle::Plain("三つ編み"),
            Needle::Plain("お団子"),
            Needle::Plain("金髪"),
            Needle::Plain("銀髪"),
            Needle::Plain("黒髪"),
        ],
    },
    Rule {
        category: Category::Body,
        needles: &[
            Needle::Word("body"),
            Needle::Word("skin"),
            Needle::Word("breast"),
            Needle::Word("breasts"),
            Needle::Word("chest"),
            Needle::Word("waist"),
            Needle::Word("thighs"),
            Needle::Word("legs"),
            Needle::Word("curves"),
            Needle::Word("slim"),
            Needle::Word("slender"),
            Needle::Word("muscular"),
            Needle::Word("athletic"),
            Needle::Word("pregnant"),
            Needle::Word("tattoo"),
            Needle::Plain("pale skin"),
            Needle::Plain("matte skin"),
            Needle::Plain("肌"),
            Needle::Plain("身体"),
            Needle::Plain("体"),
            Needle::Plain("胸"),
            Needle::Plain("腰"),
            Needle::Plain("脚"),
            Needle::Plain("太もも"),
        ],
    },
    Rule {
        category: Category::Face,
        needles: &[
            Needle::Word("face"),
            Needle::Word("facial"),
            Needle::Word("eyes"),
            Needle::Word("eye"),
            Needle::Word("lips"),
            Needle::Word("mouth"),
            Needle::Word("nose"),
            Needle::Word("cheeks"),
            Needle::Word("eyebrows"),
            Needle::Word("eyelashes"),
            Needle::Word("freckles"),
            Needle::Word("dimples"),
            Needle::Word("jawline"),
            Needle::Word("gaze"),
            Needle::Plain("exact face"),
            Needle::Plain("顔"),
            Needle::Plain("瞳"),
            Needle::Plain("目"),
            Needle::Plain("唇"),
            Needle::Plain("鼻"),
            Needle::Plain("頬"),
            Needle::Plain("眉毛"),
            Needle::Plain("そばかす"),
        ],
    },
    Rule {
        category: Category::Pose,
        needles: &[
            Needle::Word("pose"),
            Needle::Word("posing"),
            Needle::Word("standing"),
            Needle::Word("sitting"),
            Needle::Word("kneeling"),
            Needle::Word("lying"),
            Needle::Word("leaning"),
            Needle::Word("crouching"),
            Needle::Plain("crossed arms"),
            Needle::Plain("hands on hips"),
            Needle::Plain("looking back"),
            Needle::Plain("looking away"),
            Needle::Plain("contrapposto"),
            Needle::Plain("ポーズ"),
            Needle::Plain("立ち"),
            Needle::Plain("座り"),
            Needle::Plain("膝"),
            Needle::Plain("横たわ"),
            Needle::Plain("振り返"),
            Needle::Plain("腕組み"),
            Needle::Plain("手を腰"),
        ],
    },
    Rule {
        category: Category::Action,
        needles: &[
            Needle::Word("walking"),
            Needle::Word("walk"),
            Needle::Word("running"),
            Needle::Word("run"),
            Needle::Word("jumping"),
            Needle::Word("jump"),
            Needle::Word("dancing"),
            Needle::Word("dance"),
            Needle::Word("turning"),
            Needle::Word("turns"),
            Needle::Word("opens"),
            Needle::Word("opening"),
            Needle::Word("holds"),
            Needle::Word("holding"),
            Needle::Word("reaches"),
            Needle::Word("reaching"),
            Needle::Word("pouring"),
            Needle::Word("reading"),
            Needle::Word("writing"),
            Needle::Word("fighting"),
            Needle::Word("driving"),
            Needle::Word("flying"),
            Needle::Word("swimming"),
            Needle::Word("eating"),
            Needle::Word("drinking"),
            Needle::Word("throws"),
            Needle::Plain("picks up"),
            Needle::Plain("動作"),
            Needle::Plain("歩"),
            Needle::Plain("走"),
            Needle::Plain("跳"),
            Needle::Plain("踊"),
            Needle::Plain("振"),
            Needle::Plain("開け"),
            Needle::Plain("持"),
            Needle::Plain("読"),
            Needle::Plain("書"),
            Needle::Plain("戦"),
        ],
    },
    Rule {
        category: Category::Expression,
        needles: &[
            Needle::Word("expression"),
            Needle::Word("smile"),
            Needle::Word("smiling"),
            Needle::Word("grin"),
            Needle::Word("laugh"),
            Needle::Word("laughing"),
            Needle::Word("cry"),
            Needle::Word("crying"),
            Needle::Word("tears"),
            Needle::Word("sad"),
            Needle::Word("angry"),
            Needle::Word("surprised"),
            Needle::Word("serious"),
            Needle::Word("frown"),
            Needle::Word("pout"),
            Needle::Word("blush"),
            Needle::Word("smirk"),
            Needle::Plain("表情"),
            Needle::Plain("微笑"),
            Needle::Plain("笑"),
            Needle::Plain("泣"),
            Needle::Plain("怒"),
            Needle::Plain("驚"),
            Needle::Plain("真剣"),
            Needle::Plain("照れ"),
        ],
    },
    Rule {
        category: Category::Place,
        needles: &[
            Needle::Word("place"),
            Needle::Word("room"),
            Needle::Word("street"),
            Needle::Word("city"),
            Needle::Word("town"),
            Needle::Word("village"),
            Needle::Word("forest"),
            Needle::Word("woods"),
            Needle::Word("beach"),
            Needle::Word("ocean"),
            Needle::Word("sea"),
            Needle::Word("mountain"),
            Needle::Word("desert"),
            Needle::Word("station"),
            Needle::Word("platform"),
            Needle::Word("interior"),
            Needle::Word("exterior"),
            Needle::Word("background"),
            Needle::Word("setting"),
            Needle::Word("landscape"),
            Needle::Word("alley"),
            Needle::Word("rooftop"),
            Needle::Word("cafe"),
            Needle::Word("office"),
            Needle::Word("school"),
            Needle::Word("hospital"),
            Needle::Word("house"),
            Needle::Word("home"),
            Needle::Word("garden"),
            Needle::Plain("路地"),
            Needle::Plain("部屋"),
            Needle::Plain("街"),
            Needle::Plain("森"),
            Needle::Plain("海"),
            Needle::Plain("山"),
            Needle::Plain("砂漠"),
            Needle::Plain("駅"),
            Needle::Plain("背景"),
            Needle::Plain("屋内"),
            Needle::Plain("屋外"),
            Needle::Plain("屋上"),
            Needle::Plain("教室"),
            Needle::Plain("病院"),
        ],
    },
    Rule {
        category: Category::Props,
        needles: &[
            Needle::Word("props"),
            Needle::Word("prop"),
            Needle::Word("table"),
            Needle::Word("chair"),
            Needle::Word("desk"),
            Needle::Word("cup"),
            Needle::Word("mug"),
            Needle::Word("book"),
            Needle::Word("umbrella"),
            Needle::Word("sword"),
            Needle::Word("knife"),
            Needle::Word("gun"),
            Needle::Word("phone"),
            Needle::Word("car"),
            Needle::Word("bicycle"),
            Needle::Word("window"),
            Needle::Word("door"),
            Needle::Word("mirror"),
            Needle::Word("vase"),
            Needle::Word("flowers"),
            Needle::Word("bottle"),
            Needle::Word("glass"),
            Needle::Word("bag"),
            Needle::Word("clock"),
            Needle::Word("rope"),
            Needle::Word("chain"),
            Needle::Plain("小物"),
            Needle::Plain("机"),
            Needle::Plain("椅子"),
            Needle::Plain("テーブル"),
            Needle::Plain("コップ"),
            Needle::Plain("本"),
            Needle::Plain("傘"),
            Needle::Plain("提灯"),
            Needle::Plain("剣"),
            Needle::Plain("銃"),
            Needle::Plain("電話"),
            Needle::Plain("車"),
            Needle::Plain("窓"),
            Needle::Plain("ドア"),
            Needle::Plain("鏡"),
            Needle::Plain("花"),
        ],
    },
    Rule {
        // 音のカテゴリは廃止したので、雰囲気として `style` に寄せる。
        category: Category::Style,
        needles: &[
            Needle::Plain("room tone"),
            Needle::Plain("soundscape"),
            Needle::Plain("ambient"),
            Needle::Plain("sound design"),
        ],
    },
    Rule {
        category: Category::Style,
        needles: &[
            Needle::Word("style"),
            Needle::Word("anime"),
            Needle::Word("manga"),
            Needle::Word("illustration"),
            Needle::Word("painting"),
            Needle::Word("watercolor"),
            Needle::Word("sketch"),
            Needle::Word("comic"),
            Needle::Word("cinematic"),
            Needle::Word("monochrome"),
            Needle::Word("sepia"),
            Needle::Word("vhs"),
            Needle::Word("analog"),
            Needle::Word("candid"),
            Needle::Word("amateur"),
            Needle::Word("documentary"),
            Needle::Word("photograph"),
            Needle::Word("realistic"),
            Needle::Word("surreal"),
            Needle::Plain("line art"),
            Needle::Plain("cel-shaded"),
            Needle::Plain("cel shaded"),
            Needle::Plain("3d render"),
            Needle::Plain("film grain"),
            Needle::Plain("画風"),
            Needle::Plain("水彩"),
            Needle::Plain("油絵"),
            Needle::Plain("イラスト"),
            Needle::Plain("アニメ"),
            Needle::Plain("漫画"),
            Needle::Plain("質感"),
            Needle::Plain("フィルム"),
            Needle::Plain("モノクロ"),
            Needle::Plain("写実"),
        ],
    },
    Rule {
        category: Category::Quality,
        needles: &[
            Needle::Word("8k"),
            Needle::Word("4k"),
            Needle::Word("uhd"),
            Needle::Word("hd"),
            Needle::Plain("photorealistic"),
            Needle::Plain("photo-realistic"),
            Needle::Plain("masterpiece"),
            Needle::Plain("best quality"),
            Needle::Plain("high quality"),
            Needle::Plain("high resolution"),
            Needle::Plain("ultra detailed"),
            Needle::Plain("ultra-detailed"),
            Needle::Plain("sharp focus"),
            Needle::Plain("professional"),
            Needle::Plain("no watermark"),
            Needle::Plain("without watermark"),
            Needle::Plain("高画質"),
            Needle::Plain("高精細"),
            Needle::Plain("最高品質"),
        ],
    },
    Rule {
        category: Category::Identity,
        needles: &[
            Needle::Word("1girl"),
            Needle::Word("1boy"),
            Needle::Word("2girls"),
            Needle::Word("2boys"),
            Needle::Word("woman"),
            Needle::Word("women"),
            Needle::Word("man"),
            Needle::Word("men"),
            Needle::Word("girl"),
            Needle::Word("boy"),
            Needle::Word("character"),
            Needle::Word("person"),
            Needle::Word("people"),
            Needle::Word("portrait"),
            Needle::Word("figure"),
            Needle::Word("subject"),
            Needle::Word("adult"),
            Needle::Word("teen"),
            Needle::Word("child"),
            Needle::Plain("人物"),
            Needle::Plain("女性"),
            Needle::Plain("男性"),
            Needle::Plain("少女"),
            Needle::Plain("少年"),
            Needle::Plain("被写体"),
            Needle::Plain("キャラ"),
            Needle::Plain("大人"),
        ],
    },
    Rule {
        category: Category::Negative,
        needles: &[
            Needle::Plain("negative prompt"),
            Needle::Plain("bad anatomy"),
            Needle::Plain("worst quality"),
            Needle::Plain("low quality"),
            Needle::Plain("lowres"),
            Needle::Plain("low-res"),
            Needle::Plain("blurry"),
            Needle::Plain("deformed"),
            Needle::Plain("disfigured"),
            Needle::Plain("extra fingers"),
            Needle::Plain("extra limbs"),
            Needle::Plain("jpeg artifacts"),
            Needle::Plain("do not"),
            Needle::Word("avoid"),
            Needle::Word("without"),
            Needle::Plain("no text"),
            Needle::Plain("no logo"),
            Needle::Plain("ネガティブ"),
            Needle::Plain("避け"),
            Needle::Plain("除外"),
        ],
    },
    Rule {
        category: Category::Dialogue,
        needles: &[
            Needle::Word("says"),
            Needle::Word("said"),
            Needle::Word("saying"),
            Needle::Word("whisper"),
            Needle::Word("whispers"),
            Needle::Word("voice"),
            Needle::Word("voices"),
            Needle::Word("moan"),
            Needle::Word("breath"),
            Needle::Word("speech"),
            Needle::Word("dialogue"),
            Needle::Plain("と呟"),
            Needle::Plain("と囁"),
            Needle::Plain("と言"),
            Needle::Plain("セリフ"),
            Needle::Plain("台詞"),
        ],
    },
];

/// 文を 1 つのカテゴリへ分類する。
pub fn classify(text: &str) -> Category {
    if is_dialogue(text) {
        return Category::Dialogue;
    }

    let haystack = text.to_ascii_lowercase();
    if matches_any(&haystack, AMBIENT_STYLE_NEEDLES) {
        return Category::Style;
    }

    for rule in RULES {
        // 否定文は「走る」「部屋」のような語があっても action / place にしない。
        // camera など、より強い規則はこの手前で確定している。
        if rule.category == Category::Action && is_negation_sentence(&haystack) {
            return Category::Quality;
        }
        if matches_any(&haystack, rule.needles) {
            return rule.category;
        }
    }

    Category::Style
}

/// `no ...` / `never ...` / `without ...` を含む否定文か。
fn is_negation_sentence(haystack: &str) -> bool {
    ["no", "never", "without"]
        .iter()
        .any(|word| contains_word(haystack, word))
}

/// セリフ専用の見た目か。`<d>` タグ・`[Japanese]`・記号だけの行を見る。
fn is_dialogue(text: &str) -> bool {
    let trimmed = text.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("<d>")
        || lower.contains("</d>")
        || lower.contains("[japanese]")
        || lower.starts_with("<d ")
    {
        return true;
    }

    // `……` や `...` だけの行は、話し手の間（セリフ）として扱う。
    let mut marks = 0;
    let mut only_marks = true;
    for ch in trimmed.chars() {
        match ch {
            '…' | '.' | '。' => marks += 1,
            ch if ch.is_whitespace() => {}
            _ => {
                only_marks = false;
                break;
            }
        }
    }
    if only_marks && marks >= 2 {
        return true;
    }

    // 実データのセリフは `……` を文中に挟むことが多い（「んっ……見てて……」）。
    // 英語の地の文まで拾わないよう、日本語のときだけ本文中の `…` をセリフとみなす。
    if contains_japanese(trimmed) && trimmed.contains('…') {
        return true;
    }

    // 日本語の話し言葉らしい終わり方（疑問・呼びかけ・丁寧な文）。
    if contains_japanese(trimmed) {
        let endings = [
            "？",
            "?",
            "よ。",
            "ね。",
            "の。",
            "わ。",
            "かな。",
            "だよ",
            "でよ",
            "ください",
            "ます。",
            "ました。",
            "ません。",
            "だめ",
            "やだ",
            "よ",
            "ね",
        ];
        if endings.iter().any(|ending| trimmed.ends_with(ending)) {
            return true;
        }
    }

    false
}

/// ひらがな・カタカナ・漢字を含むか。
fn contains_japanese(text: &str) -> bool {
    text.chars().any(|ch| {
        matches!(
            ch as u32,
            0x3040..=0x30ff | 0x3400..=0x4dbf | 0x4e00..=0x9fff
        )
    })
}

fn matches_any(haystack: &str, needles: &[Needle]) -> bool {
    needles.iter().any(|needle| match needle {
        Needle::Plain(pattern) => haystack.contains(pattern),
        Needle::Word(pattern) => contains_word(haystack, pattern),
    })
}

/// JavaScript の `\w` に合わせた単語構成文字（ASCII のみ）。
fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

/// `\b` 付きの部分一致。`hairbrush` の `hair` などは拾わない。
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
        from = start + haystack[start..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// `reclassify_units` の結果。件数の合計は `total` と一致する。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReclassifySummary {
    /// 対象にした候補の総数（論理削除済みも含む）。
    pub total: u64,
    /// role を書き換えた件数。
    pub updated: u64,
    /// 既に同じカテゴリだった件数。
    pub unchanged: u64,
    /// 再分類後のカテゴリ別件数（0 件のカテゴリも含む）。
    pub categories: BTreeMap<String, u64>,
    /// 目視確認用の代表例（カテゴリごとに先頭 5 件、長い本文は短縮）。
    pub samples: BTreeMap<String, Vec<String>>,
}

/// ログに出す代表例の件数と長さ。
const SAMPLE_LIMIT: usize = 5;
const SAMPLE_MAX_CHARS: usize = 100;

fn sample_text(text: &str) -> String {
    let single = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if single.chars().count() <= SAMPLE_MAX_CHARS {
        return single;
    }
    let shortened: String = single.chars().take(SAMPLE_MAX_CHARS).collect();
    format!("{shortened}…")
}

/// 既存の `prompt_units` を分類し直す（#205）。
///
/// **role だけ** を更新し、本文には触れない。同じデータに 2 回かけても
/// 2 回目は `updated = 0` になる（冪等）。論理削除済みの候補も対象にする。
pub fn reclassify_units(conn: &Connection) -> Result<ReclassifySummary, String> {
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("再分類を開始できません: {error}"))?;

    let rows: Vec<(i64, String, String)> = {
        let mut statement = transaction
            .prepare("SELECT id, text, role FROM prompt_units ORDER BY id")
            .map_err(|error| format!("候補を読めません: {error}"))?;
        let mapped = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(|error| format!("候補を読めません: {error}"))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("候補を読めません: {error}"))?
    };

    let mut categories: BTreeMap<String, u64> = Category::ALL
        .iter()
        .map(|category| (category.as_str().to_string(), 0))
        .collect();
    let mut samples: BTreeMap<String, Vec<String>> = Category::ALL
        .iter()
        .map(|category| (category.as_str().to_string(), Vec::new()))
        .collect();
    let mut summary = ReclassifySummary {
        total: 0,
        updated: 0,
        unchanged: 0,
        categories: BTreeMap::new(),
        samples: BTreeMap::new(),
    };

    for (id, text, role) in rows {
        let category = classify(&text);
        let name = category.as_str();
        summary.total += 1;
        *categories.entry(name.to_string()).or_insert(0) += 1;
        let category_samples = samples.entry(name.to_string()).or_default();
        if category_samples.len() < SAMPLE_LIMIT {
            category_samples.push(sample_text(&text));
        }
        if role == name {
            summary.unchanged += 1;
            continue;
        }
        transaction
            .execute(
                "UPDATE prompt_units SET role = ?2 WHERE id = ?1",
                params![id, name],
            )
            .map_err(|error| format!("カテゴリを保存できません: {error}"))?;
        summary.updated += 1;
    }

    transaction
        .commit()
        .map_err(|error| format!("再分類を確定できません: {error}"))?;

    summary.categories = categories;
    summary.samples = samples;
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::db::{self, PromptUnitFilter, PromptUnitInput};

    /// 代表 30 文と期待カテゴリ（#205 の完了条件）。
    const SAMPLES: &[(&str, Category)] = &[
        ("1girl, silver hair, red eyes", Category::Hair),
        ("short black bob with bangs", Category::Hair),
        ("pale skin with soft freckles", Category::Body),
        ("wearing a black leather jacket and boots", Category::Outfit),
        ("white buttoned shirt, opaque fabric", Category::Outfit),
        ("standing with hands on hips", Category::Pose),
        ("she turns and walks out of the room", Category::Action),
        ("smiling softly at the camera", Category::Camera),
        ("tears running down her cheeks", Category::Face),
        ("camera slowly pans across the room", Category::Camera),
        ("handheld 35mm close-up shot", Category::Camera),
        ("fisheye lens, wide angle", Category::Camera),
        ("locked-off tripod shot", Category::Camera),
        (
            "golden hour sunlight through the window",
            Category::Lighting,
        ),
        ("fluorescent lights above the desk", Category::Lighting),
        ("a single candle flickers in the dark", Category::Lighting),
        ("rainy alley in a neon-lit city", Category::Lighting),
        ("quiet station platform", Category::Place),
        ("dense forest with tall trees", Category::Place),
        ("wooden table with a cup and an open book", Category::Props),
        (
            "a red umbrella and a worn leather bag by the door",
            Category::Props,
        ),
        (
            "watercolor illustration with visible paper grain",
            Category::Style,
        ),
        ("cel-shaded anime style", Category::Style),
        ("8k, photorealistic, ultra detailed", Category::Quality),
        ("masterpiece, best quality, no watermark", Category::Quality),
        ("blurry, bad anatomy, extra fingers", Category::Negative),
        ("do not add text, avoid logos", Category::Negative),
        ("<d>[Japanese] まだ帰らないの？</d>", Category::Dialogue),
        ("……", Category::Dialogue),
        ("she says in a low voice", Category::Dialogue),
    ];

    #[test]
    fn representative_sentences_have_expected_categories() {
        assert_eq!(SAMPLES.len(), 30);
        for (text, expected) in SAMPLES {
            assert_eq!(classify(text), *expected, "{text}");
        }
    }

    #[test]
    fn nude_text_is_its_own_category() {
        assert_eq!(classify("nude"), Category::Nude);
        assert_eq!(classify("completely nude"), Category::Nude);
        assert_eq!(classify("fully nude, bare skin"), Category::Nude);
        assert_eq!(classify("全裸で立っている"), Category::Nude);
        assert_eq!(classify("naked and undressed"), Category::Nude);
        // カメラ言語が最優先のまま。
        assert_eq!(
            classify("Handheld camera at chest height, completely nude"),
            Category::Camera
        );
        // 否定文の扱いは変えない。
        assert_eq!(
            classify("Everything is dry: no running water, no splashing"),
            Category::Quality
        );
    }

    #[test]
    fn nude_words_do_not_catch_barefoot() {
        // 単語境界の `bare` は barefoot を拾わない。
        assert_eq!(classify("barefoot on the wooden floor"), Category::Style);
        assert_eq!(classify("barely visible in the dark"), Category::Style);
    }

    #[test]
    fn priority_prefers_specific_categories() {
        // camera > body（chest height でもカメラ言語を優先）
        assert_eq!(
            classify("Handheld camera at chest height beside them"),
            Category::Camera
        );
        assert_eq!(
            classify("Handheld medium close-up from her right side at seated eye level"),
            Category::Camera
        );
        // lighting > style / place（sun / midday / window light）
        assert_eq!(classify("bright midday sun"), Category::Lighting);
        assert_eq!(
            classify("soft window light in a quiet room"),
            Category::Lighting
        );
        // outfit > hair > body
        assert_eq!(
            classify("silver hair wearing a red dress"),
            Category::Outfit
        );
        assert_eq!(classify("smooth pale skin"), Category::Body);
        // 否定文は action / place ではなく quality
        assert_eq!(
            classify("Everything is dry: no running water, no bath or pool water, no steam"),
            Category::Quality
        );
        // セリフはタグ付きなら最優先
        assert_eq!(
            classify("<d>I like the neon light.</d>"),
            Category::Dialogue
        );
    }

    #[test]
    fn word_boundaries_avoid_false_positives() {
        assert_eq!(classify("a hairbrush rests on the table"), Category::Props);
        assert_eq!(classify("the panorama covers the wall"), Category::Style);
        assert_eq!(classify("a takeaway box on the counter"), Category::Style);
    }

    #[test]
    fn empty_text_falls_back_to_style() {
        assert_eq!(classify(""), Category::Style);
        assert_eq!(classify("   "), Category::Style);
    }

    #[test]
    fn legacy_roles_parse_to_new_categories() {
        assert_eq!(Category::parse("light"), Some(Category::Lighting));
        assert_eq!(Category::parse("audio"), Some(Category::Style));
        assert_eq!(Category::parse("Outfit"), Some(Category::Outfit));
        assert_eq!(Category::parse("nope"), None);
    }

    fn sample_unit(text: &str, role: &str) -> PromptUnitInput {
        PromptUnitInput {
            kind: "phrase".to_string(),
            text: text.to_string(),
            lang: None,
            role: Some(role.to_string()),
            tags: None,
            favorite: None,
        }
    }

    #[test]
    fn reclassify_updates_role_only_and_is_idempotent() {
        let conn = db::open_in_memory().unwrap();
        for (text, role) in [
            ("cinematic lighting", "style"),
            ("soft rim light from the left", "light"),
            ("wearing a black coat", "identity"),
            ("雨の路地", ""),
        ] {
            db::create_prompt_unit(&conn, &sample_unit(text, role)).unwrap();
        }

        let first = reclassify_units(&conn).unwrap();
        assert_eq!(first.total, 4);
        assert_eq!(first.updated, 4);
        assert_eq!(first.unchanged, 0);
        assert_eq!(first.categories.get("lighting"), Some(&2));
        assert_eq!(first.categories.get("outfit"), Some(&1));
        assert_eq!(first.categories.get("place"), Some(&1));
        assert_eq!(first.samples.get("lighting").map(Vec::len), Some(2));
        assert!(first
            .samples
            .values()
            .all(|samples| samples.len() <= SAMPLE_LIMIT));

        // 本文は変えず、role だけが変わる。
        let page = db::list_prompt_units(&conn, &PromptUnitFilter::default()).unwrap();
        let by_text = |text: &str| {
            page.units
                .iter()
                .find(|unit| unit.text == text)
                .unwrap()
                .role
                .clone()
        };
        assert_eq!(by_text("cinematic lighting"), "lighting");
        assert_eq!(by_text("soft rim light from the left"), "lighting");
        assert_eq!(by_text("wearing a black coat"), "outfit");
        assert_eq!(by_text("雨の路地"), "place");
        let mut texts: Vec<String> = page.units.iter().map(|unit| unit.text.clone()).collect();
        texts.sort();
        let mut expected = vec![
            "cinematic lighting".to_string(),
            "soft rim light from the left".to_string(),
            "wearing a black coat".to_string(),
            "雨の路地".to_string(),
        ];
        expected.sort();
        assert_eq!(texts, expected);

        let second = reclassify_units(&conn).unwrap();
        assert_eq!(second.total, 4);
        assert_eq!(second.updated, 0);
        assert_eq!(second.unchanged, 4);
        assert_eq!(second.categories, first.categories);
    }

    #[test]
    fn reclassify_includes_deleted_units_and_counts_match_total() {
        let conn = db::open_in_memory().unwrap();
        for text in ["a quiet room", "8k photorealistic", "……"] {
            db::create_prompt_unit(&conn, &sample_unit(text, "")).unwrap();
        }
        let page = db::list_prompt_units(&conn, &PromptUnitFilter::default()).unwrap();
        let id = page
            .units
            .iter()
            .find(|unit| unit.text == "a quiet room")
            .unwrap()
            .id;
        db::delete_prompt_unit(&conn, id).unwrap();

        let summary = reclassify_units(&conn).unwrap();
        assert_eq!(summary.total, 3);
        assert_eq!(summary.categories.values().sum::<u64>(), summary.total);
        // 削除済みも分類される。
        assert_eq!(summary.categories.get("place"), Some(&1));
        assert_eq!(summary.categories.get("quality"), Some(&1));
        assert_eq!(summary.categories.get("dialogue"), Some(&1));
    }

    #[test]
    fn every_category_has_a_name() {
        let mut names = Vec::new();
        for category in Category::ALL {
            names.push(category.as_str());
            assert_eq!(Category::parse(category.as_str()), Some(category));
            assert_eq!(
                serde_json::to_string(&category).unwrap(),
                format!("\"{}\"", category.as_str())
            );
        }
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), 17);
    }
}
