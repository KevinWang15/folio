//! `--capture=DIR` (the `capture` feature): draws the search box in each of its states, in both
//! themes and in English, Chinese and Japanese, and saves each as `DIR/<theme>-<state>.png`, for
//! design checks: on Windows off every monitor, on Linux on an X display (Xvfb). Each shows the
//! box on a desktop, with the rounded corners, hairline edge and shadow the OS gives its window.
//! The rows are made the way searches make them (results.rs), from hits like a Folio's; nothing
//! is asked of a server.
//!
//! On Linux, `FOLIO_CAPTURE_FONTS` names a folder of fonts to add (Chinese and Japanese ones,
//! standing in for the OS's).

use std::path::PathBuf;
use std::time::Duration;

use gpui::components::ai::{AiActivity, AiMessage, AiMessagePart, AiMessageStatus, ToolCallStatus};
use gpui::{AppContext as _, AsyncApp, WindowHandle};
use serde_json::{Value, json};

use super::Search;
use super::ask::Problem;
use crate::account::Account;
use crate::ask::{Item, Kind};
use crate::credential::Credential;
use crate::folio::{self, Folio};
use crate::i18n::Lang;
use crate::results::{self, Empty, Row, Standing};
use crate::window as os;

const SERVER: &str = "https://folio.example.com";
/// The desktop around the box in a capture, and the box's corners (Windows 11's).
pub const FRAME: f32 = 28.;
pub const RADIUS: f32 = 8.;

/// A capture window's size: the box and the desktop around it.
fn framed() -> (f32, f32) {
    (super::WIDTH + 2. * FRAME, super::height() + 2. * FRAME)
}
const ROADMAP: &str = "6f1c2f9e-3b1a-4c6d-9e2f-7a5d3c1b0e91";
const PLAN: &str = "0b3c2f4e-8d1a-4c6b-9e2f-7a5d3c1b0e92";
const ENGINEERING: &str = "5d053b1d-a6ad-4ffb-a56f-dc7ada50174e";

fn runs(parts: &[(&str, bool)]) -> Value {
    Value::Array(parts.iter().map(|(text, matched)| json!({ "text": text, "match": matched })).collect())
}

/// What a search for "roadmap" finds, in `lang`'s words.
fn roadmap_results(lang: Lang) -> Vec<Row> {
    let (roadmap, q3, space, comment, platform) = match lang {
        Lang::En => (
            ("Product roadmap 2027", "The ", "roadmap", " sets four bets for the year: faster search, offline pages, review workflows and the desktop app."),
            ("Q3 planning notes", "Carry-overs from the Q2 ", "roadmap", " review, with owners and dates."),
            ("Engineering", "How we build Folio: RFCs, runbooks and the "),
            ("Product roadmap 2027", "“Offline pages” — can we move this ahead of review workflows on the "),
            "Platform",
        ),
        Lang::Zh => (
            ("2027 产品路线图", "这份", "路线图", "确定了今年的四个重点：更快的搜索、离线页面、评审流程和桌面应用。"),
            ("第三季度规划笔记", "第二季度", "路线图", "评审的遗留事项，附负责人和日期。"),
            ("工程", "我们如何构建 Folio：RFC、运行手册和"),
            ("2027 产品路线图", "“离线页面”——能否在"),
            "平台",
        ),
        Lang::Ja => (
            ("2027 年プロダクトロードマップ", "この", "ロードマップ", "では今年の 4 つの重点を定めます：検索の高速化、オフラインページ、レビューの流れ、デスクトップアプリ。"),
            ("第 3 四半期の計画メモ", "第 2 四半期の", "ロードマップ", "レビューからの持ち越し事項と担当者、期日。"),
            ("エンジニアリング", "Folio の作り方：RFC、ランブック、そして"),
            ("2027 年プロダクトロードマップ", "「オフラインページ」を"),
            "プラットフォーム",
        ),
    };
    let word = match lang {
        Lang::En => "roadmap",
        Lang::Zh => "路线图",
        Lang::Ja => "ロードマップ",
    };
    let hits = folio::parse_hits(json!({ "hits": [
        { "kind": "document", "id": ROADMAP, "title": roadmap.0, "titleHighlight": runs(&[(roadmap.0, false)]),
          "snippet": runs(&[(roadmap.1, false), (roadmap.2, true), (roadmap.3, false)]), "spaceName": space.0, "url": format!("/docs/{ROADMAP}") },
        { "kind": "document", "id": PLAN, "title": q3.0, "titleHighlight": runs(&[(q3.0, false)]),
          "snippet": runs(&[(q3.1, false), (q3.2, true), (q3.3, false)]), "spaceName": space.0, "url": format!("/docs/{PLAN}") },
        { "kind": "space", "id": ENGINEERING, "title": space.0, "titleHighlight": runs(&[(space.0, false)]),
          "snippet": runs(&[(space.1, false), (word, true)]), "spaceName": space.0, "url": format!("/spaces/{ENGINEERING}") },
        { "kind": "comment", "id": "c1", "title": comment.0, "titleHighlight": runs(&[(comment.0, false)]),
          "snippet": runs(&[(comment.1, false), (word, true)]), "spaceName": space.0, "url": format!("/docs/{ROADMAP}?comment=c1") },
        { "kind": "org", "id": "o1", "title": platform, "titleHighlight": runs(&[(platform, false)]), "snippet": [],
          "orgPath": ["Acme", platform], "url": "/admin/organizations?node=o1" },
    ]}));
    let mut rows: Vec<Row> = hits.iter().map(|hit| results::hit_row(SERVER, hit)).collect();
    rows.push(results::ask_row(lang, word, Standing::SignedIn));
    rows
}

/// Titles too long for a row, as some pages have: they end in an ellipsis, the snippet too.
fn long_titles() -> Vec<Row> {
    let hits = folio::parse_hits(json!({ "hits": [
        { "kind": "document", "id": ROADMAP, "title": "Quarterly business review: engineering, design and research priorities, staffing and the migration timeline for 2027",
          "titleHighlight": runs(&[("Quarterly business ", false), ("review", true), (": engineering, design and research priorities, staffing and the migration timeline for 2027", false)]),
          "snippet": runs(&[("Agenda, decisions and owners from the review of every team's plan, with the open questions we carry into the next planning cycle and the dates they are due.", false)]),
          "spaceName": "Leadership and operations", "url": format!("/docs/{ROADMAP}") },
        { "kind": "comment", "id": "c2", "title": "Quarterly business review: engineering, design and research priorities",
          "titleHighlight": runs(&[("Quarterly business review: engineering, design and research priorities", false)]),
          "snippet": runs(&[("Can we split the migration timeline from the staffing plan? It's hard to ", false), ("review", true), (" them together when they change on different weeks.", false)]),
          "spaceName": "Leadership and operations", "url": format!("/docs/{ROADMAP}?comment=c2") },
    ]}));
    let mut rows: Vec<Row> = hits.iter().map(|hit| results::hit_row(SERVER, hit)).collect();
    rows.push(results::ask_row(Lang::En, "quarterly business review staffing and migration timeline", Standing::SignedIn));
    rows
}

/// Before anything is typed: a few rows opened lately, under Recent, then Folio's places.
fn home(lang: Lang) -> Vec<Row> {
    let mut rows: Vec<Row> = roadmap_results(lang)
        .into_iter()
        .take(3)
        .map(|row| {
            let text = |runs: &[folio::Run]| results::plain(runs.iter().map(|r| r.text.as_str()).collect::<String>());
            Row { section: results::Section::Recent, title: text(&row.title), subtitle: text(&row.subtitle), ..row }
        })
        .collect();
    rows.extend(results::places(lang, SERVER, Standing::SignedIn, Some(3)));
    rows
}

/// A conversation with Ask AI, as a scene draws it.
struct Conversation {
    messages: Vec<AiMessage>,
    found: Vec<(String, Item)>,
    running: Option<AiActivity>,
    problem: Option<Problem>,
}

fn answer(parts: Vec<AiMessagePart>, status: AiMessageStatus) -> AiMessage {
    let mut message = AiMessage::assistant_running();
    message.parts = parts;
    message.status = status;
    message
}

fn tool(name: &str, arguments: Value, running: bool) -> AiMessagePart {
    AiMessagePart::ToolCall {
        id: name.into(),
        name: name.into(),
        arguments,
        result: Some(json!({})),
        images: Vec::new(),
        is_error: false,
        status: if running { ToolCallStatus::Running } else { ToolCallStatus::Complete },
    }
}

fn text(text: &str) -> AiMessagePart {
    AiMessagePart::Text { text: text.into() }
}

fn answered(lang: Lang) -> Conversation {
    let (question, reply, roadmap, plan, space, query) = match lang {
        Lang::En => (
            "What are this year's product bets?",
            "Four bets, per the roadmap: **faster search**, **offline pages**, **review workflows** and the **desktop app**. Offline pages may move ahead of review workflows; that's still open in the comments.",
            "Product roadmap 2027",
            "Q3 planning notes",
            "Engineering",
            "product bets 2027",
        ),
        Lang::Zh => (
            "今年的产品重点是什么？",
            "按照路线图，今年有四个重点：**更快的搜索**、**离线页面**、**评审流程**和**桌面应用**。离线页面可能会提前到评审流程之前，评论中仍在讨论。",
            "2027 产品路线图",
            "第三季度规划笔记",
            "工程",
            "产品重点 2027",
        ),
        Lang::Ja => (
            "今年のプロダクトの重点は？",
            "ロードマップによると重点は 4 つです：**検索の高速化**、**オフラインページ**、**レビューの流れ**、**デスクトップアプリ**。オフラインページをレビューの流れより先にするかは、コメントでまだ議論中です。",
            "2027 年プロダクトロードマップ",
            "第 3 四半期の計画メモ",
            "エンジニアリング",
            "プロダクト 重点 2027",
        ),
    };
    let body = format!("{reply}\n\n- [{roadmap}](/docs/{ROADMAP})\n- [{plan}](/docs/{PLAN})\n- [{space}](/spaces/{ENGINEERING})");
    Conversation {
        messages: vec![
            AiMessage::user(question, Vec::new()),
            answer(
                vec![
                    tool("search_documents", json!({ "query": query }), false),
                    tool("read_document", json!({ "documentId": ROADMAP }), false),
                    tool("list_document_comments", json!({ "documentId": ROADMAP }), false),
                    text(&body),
                ],
                AiMessageStatus::Complete,
            ),
        ],
        found: vec![
            (ROADMAP.into(), Item { kind: Kind::Document, title: roadmap.into(), space: Some(space.into()) }),
            (PLAN.into(), Item { kind: Kind::Document, title: plan.into(), space: Some(space.into()) }),
            (ENGINEERING.into(), Item { kind: Kind::Space, title: space.into(), space: None }),
        ],
        running: None,
        problem: None,
    }
}

/// An answer with a table, as comparisons often have.
fn compared(_: Lang) -> Conversation {
    let body = format!(
        "Here's how the two runbooks compare:\n\n| | On-call runbook | Release runbook |\n|---|---|---|\n| **Owner** | Platform | Engineering |\n| **Last reviewed** | 2026-12-02 | 2026-11-18 |\n| **Open comments** | 2 | 0 |\n\nSee [Product roadmap 2027](/docs/{ROADMAP}) for what's planned next."
    );
    Conversation {
        messages: vec![AiMessage::user("compare the on-call and release runbooks", Vec::new()), answer(vec![text(&body)], AiMessageStatus::Complete)],
        found: vec![(ROADMAP.into(), Item { kind: Kind::Document, title: "Product roadmap 2027".into(), space: Some("Engineering".into()) })],
        running: None,
        problem: None,
    }
}

fn streaming(_: Lang) -> Conversation {
    Conversation {
        messages: vec![
            AiMessage::user("What changed in the roadmap this month?", Vec::new()),
            answer(
                vec![
                    tool("list_document_versions", json!({ "documentId": ROADMAP }), false),
                    tool("diff_document_versions", json!({ "documentId": ROADMAP }), true),
                    text("Two versions this month so far:\n\n- **v14**: offline pages moved to Q2\n- **v15**: the desktop app's"),
                ],
                AiMessageStatus::Running,
            ),
        ],
        found: Vec::new(),
        running: Some(AiActivity::Writing),
        problem: None,
    }
}

fn no_model(_: Lang) -> Conversation {
    Conversation { messages: vec![AiMessage::user("Summarize the on-call runbook", Vec::new())], found: Vec::new(), running: None, problem: Some(Problem::NoModel) }
}

/// One state of the box.
struct Scene {
    name: &'static str,
    lang: Lang,
    standing: Standing,
    query: &'static str,
    rows: Vec<Row>,
    empty: Option<Empty>,
    selected: usize,
    searching: bool,
    notice: Option<String>,
    ask: Option<fn(Lang) -> Conversation>,
    /// The context menu open: on the selected row, or on the answer's first card.
    menu: bool,
    /// An answer's steps opened, as a click on their line opens them.
    steps_open: bool,
}

fn scenes() -> Vec<Scene> {
    let scene = |name, query, rows, empty| Scene { name, lang: Lang::En, standing: Standing::SignedIn, query, rows, empty, selected: 0, searching: false, notice: None, ask: None, menu: false, steps_open: false };
    let signed_out = |lang| {
        let mut rows: Vec<Row> = results::sign_in_row(lang, Standing::SignedOut).into_iter().collect();
        rows.extend(results::places(lang, SERVER, Standing::SignedOut, None));
        rows
    };
    let query = |lang| match lang {
        Lang::En => "roadmap",
        Lang::Zh => "路线图",
        Lang::Ja => "ロードマップ",
    };
    let mut all = vec![
        scene("home", "", home(Lang::En), None),
        Scene { selected: 1, ..scene("results", "roadmap", roadmap_results(Lang::En), None) },
        Scene { searching: true, ..scene("searching", "roadmap q", roadmap_results(Lang::En), None) },
        scene(
            "nothing-found",
            "kubernetes dashboard",
            vec![results::ask_row(Lang::En, "kubernetes dashboard", Standing::SignedIn)],
            Some(Empty::NothingFound("kubernetes dashboard".into())),
        ),
        Scene { standing: Standing::SignedOut, ..scene("signed-out", "", signed_out(Lang::En), Some(Empty::SignedOut)) },
        Scene {
            standing: Standing::Unconnected,
            ..scene("unconnected", "", results::sign_in_row(Lang::En, Standing::Unconnected).into_iter().collect(), Some(Empty::Unconnected))
        },
        scene("no-recents", "", results::places(Lang::En, SERVER, Standing::SignedIn, Some(0)), None),
        scene("offline", "roadmap", vec![results::retry_row(Lang::En)], Some(Empty::Offline)),
        Scene { notice: Some(crate::i18n::fill(Lang::En.t().shortcut_taken, "Alt+Shift+Space")), ..scene("notice", "", home(Lang::En), None) },
        Scene { ask: Some(answered), ..scene("ask-answer", "", Vec::new(), None) },
        Scene { ask: Some(streaming), ..scene("ask-streaming", "", Vec::new(), None) },
        Scene { ask: Some(compared), ..scene("ask-table", "", Vec::new(), None) },
        Scene { ask: Some(no_model), ..scene("ask-no-model", "", Vec::new(), None) },
        Scene { selected: 1, menu: true, ..scene("menu", "roadmap", roadmap_results(Lang::En), None) },
        Scene { selected: 1, menu: true, ..scene("menu-recent", "", home(Lang::En), None) },
        Scene { ask: Some(answered), menu: true, ..scene("ask-card-menu", "", Vec::new(), None) },
        Scene { ask: Some(answered), steps_open: true, ..scene("ask-steps-open", "", Vec::new(), None) },
        scene("long-titles", "quarterly business review", long_titles(), None),
    ];
    let lang = Lang::Zh;
    all.extend([
        Scene { lang, ..scene("zh-home", "", home(lang), None) },
        Scene { lang, selected: 1, ..scene("zh-results", query(lang), roadmap_results(lang), None) },
        Scene { lang, standing: Standing::SignedOut, ..scene("zh-signed-out", "", signed_out(lang), Some(Empty::SignedOut)) },
        Scene { lang, ..scene("zh-nothing-found", "看板", vec![results::ask_row(lang, "看板", Standing::SignedIn)], Some(Empty::NothingFound("看板".into()))) },
        Scene { lang, ask: Some(answered), ..scene("zh-ask-answer", "", Vec::new(), None) },
        Scene { lang, ask: Some(no_model), ..scene("zh-ask-no-model", "", Vec::new(), None) },
        Scene { lang, selected: 1, menu: true, ..scene("zh-menu", query(lang), roadmap_results(lang), None) },
    ]);
    let lang = Lang::Ja;
    all.extend([
        Scene { lang, selected: 1, ..scene("ja-results", query(lang), roadmap_results(lang), None) },
        Scene { lang, selected: 1, menu: true, ..scene("ja-menu", query(lang), roadmap_results(lang), None) },
    ]);
    all
}

impl Search {
    fn stage(&mut self, scene: &Scene, dark: bool, cx: &mut gpui::Context<Self>) {
        let placeholder = scene.lang.t().placeholder;
        let query = scene.query.to_string();
        self.input.update(cx, |input, cx| {
            input.set_placeholder(placeholder, cx);
            input.set_value_silent(query.clone(), cx);
        });
        self.lang = scene.lang;
        self.query = scene.query.to_string();
        self.answered = self.query.trim().to_string();
        self.notice = scene.notice.clone();
        self.set_rows(scene.rows.clone(), scene.empty.clone(), None);
        self.selected = scene.selected;
        self.reveal_selected();
        self.searching = scene.searching;
        self.set_dark(dark);
        self.backdrop = Some(backdrop(dark));
        if let Some(conversation) = scene.ask {
            let c = conversation(scene.lang);
            let open: Vec<String> = if scene.steps_open { c.messages.iter().map(|m| m.id.to_string()).collect() } else { Vec::new() };
            self.stage_ask(c.messages, c.found, c.running, c.problem, open, cx);
            if scene.menu {
                // On the answer's second card, as a right-click on it opens it.
                let about = super::menu::About::target(&results::Target::Page(format!("/docs/{PLAN}")), results::Glyph::Document, SERVER).expect("a page");
                self.open_menu(gpui::point(gpui::px(FRAME + 340.), gpui::px(FRAME + 234.)), about, cx);
            }
        } else if scene.menu {
            self.open_menu_at_selected(cx);
        }
        self.visible = true;
        super::theme::apply_theme(dark, cx);
        cx.notify();
    }
}

/// A desktop to see through the glass, as the OS blurs it behind the box: a soft bloom, in the
/// light or dark theme. Smooth already, so it needs no blur of its own.
fn backdrop(dark: bool) -> std::sync::Arc<gpui::RenderImage> {
    let (w, h) = (framed().0 as u32, framed().1 as u32);
    let (top, bottom, glow): ([f32; 3], [f32; 3], [f32; 3]) =
        if dark { ([12., 20., 40.], [20., 22., 34.], [24., 92., 190.]) } else { ([210., 226., 246.], [236., 238., 244.], [140., 190., 248.]) };
    let image = image::RgbaImage::from_fn(w, h, |x, y| {
        let (fx, fy) = (x as f32 / w as f32, y as f32 / h as f32);
        let d = ((fx - 0.72).powi(2) + (fy - 0.35).powi(2)).sqrt();
        let g = (1. - d / 0.7).clamp(0., 1.).powi(2);
        let px: Vec<u8> = (0..3).map(|i| (top[i] + (bottom[i] - top[i]) * fy + (glow[i] - top[i]) * g * 0.8).round().clamp(0., 255.) as u8).collect();
        // BGRA, as gpui draws images.
        image::Rgba([px[2], px[1], px[0], 255])
    });
    std::sync::Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(image)]))
}

pub fn run(dir: PathBuf) -> anyhow::Result<()> {
    std::fs::create_dir_all(&dir)?;
    // Each scene's window closes before the next opens: the run ends when it's done.
    gpui_platform::application().with_quit_mode(gpui::QuitMode::Explicit).run(move |cx| {
        gpui::components::init_components(cx);
        // Each state drawn settled: a capture shows the first frame, before any animation.
        cx.set_reduce_motion(true);
        super::theme::load_fonts(cx);
        load_extra_fonts(cx);
        super::bind_keys(cx);
        cx.spawn(async move |cx| {
            if let Err(e) = capture_all(&dir, cx).await {
                eprintln!("capture: {e:#}");
            }
            cx.update(|cx| cx.quit());
        })
        .detach();
    });
    Ok(())
}

/// The fonts in `FOLIO_CAPTURE_FONTS`, if it's set.
fn load_extra_fonts(cx: &mut gpui::App) {
    let Some(dir) = std::env::var_os("FOLIO_CAPTURE_FONTS") else { return };
    let fonts: Vec<std::borrow::Cow<'static, [u8]>> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "ttf" | "otf" | "ttc")))
        .filter_map(|path| std::fs::read(path).ok().map(std::borrow::Cow::Owned))
        .collect();
    if let Err(e) = cx.text_system().add_fonts(fonts) {
        eprintln!("capture: loading {}: {e:#}", std::path::Path::new(&dir).display());
    }
}

/// Where a capture window opens: off every monitor on Windows, where it still renders; at the
/// display's corner on Linux, where the X server keeps only what is on it.
fn capture_origin() -> gpui::Point<gpui::Pixels> {
    let at = if cfg!(windows) { -20_000. } else { 0. };
    gpui::point(gpui::px(at), gpui::px(at))
}

/// Someone signed in, for the scenes that are.
fn signed_in() -> Account {
    let credential = Credential {
        token_id: "t1".into(),
        username: "ada".into(),
        expires_at: None,
        permissions: Value::Null,
        secret: format!("flpat_{}", "0".repeat(46)),
    };
    let account = Account::new(Some(credential));
    account.set_name("Ada Lovelace".into());
    account
}

/// Each state in a window of its own, made off every monitor with that state before its first
/// frame: Windows composes a window there once, so a capture shows its first frame.
async fn capture_all(dir: &std::path::Path, cx: &mut AsyncApp) -> anyhow::Result<()> {
    let mut windows = Vec::new();
    let scenes = scenes();
    let order: String = scenes.iter().map(|scene| format!("{}\n", scene.name)).collect();
    std::fs::write(dir.join("order.txt"), order)?;
    for scene in scenes {
        for dark in [false, true] {
            let staged = &scene;
            let handle: WindowHandle<Search> = cx.update(|cx| {
                cx.open_window(super::window_options_sized(capture_origin(), framed()), |window, cx| {
                    super::theme::apply_theme(dark, cx);
                    cx.new(|cx| {
                        let recents = crate::recents::Recents::load(std::env::temp_dir().join("folio-capture-recents.json"), None);
                        let folio = Folio::new(if staged.standing == Standing::Unconnected { "" } else { SERVER });
                        let account = if staged.standing == Standing::SignedIn { signed_in() } else { Account::new(None) };
                        let mut search = Search::new(folio, account, crate::ai::Ai::default(), staged.lang, recents, window, cx);
                        search.stage(staged, dark, cx);
                        search
                    })
                })
            })?;
            let native = handle.update(cx, |_, window, _| os::native(window))?.ok_or_else(|| anyhow::anyhow!("no window handle"))?;
            os::setup(native, dark);
            os::place_offscreen(native, framed());
            os::paint_now(native);
            // Its fonts and icons drawn, and composed (slower in software, on Linux).
            cx.background_executor().timer(Duration::from_millis(if cfg!(windows) { 600 } else { 1200 })).await;
            let image = os::capture(native)?;
            // The desktop around the box, as tall as the box is for this state.
            let box_height = handle.update(cx, |search, _, _| search.box_height())?;
            let scale = image.width() as f32 / framed().0;
            let height = (((box_height + 2. * FRAME) * scale).round() as u32).min(image.height());
            let image = image::imageops::crop_imm(&image, 0, 0, image.width(), height).to_image();
            let path = dir.join(format!("{}-{}.png", if dark { "dark" } else { "light" }, scene.name));
            image.save(&path)?;
            println!("{}", path.display());
            os::hide(native);
            if cfg!(windows) {
                windows.push(handle);
            } else {
                // The next one opens in its place.
                handle.update(cx, |_, window, _| window.remove_window())?;
            }
        }
    }
    Ok(())
}
