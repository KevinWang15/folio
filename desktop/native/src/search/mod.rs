//! The search box: one pre-created pop-up for the life of the process, shown and hidden with OS
//! calls (window/). Empty, it lists the rows last opened from it (Recent, when there are some:
//! recents.rs) and Folio's places; typed into, Folio's search (`/api/search`), as you type. Tab
//! asks AI what's typed, here in the box (ask.rs).

mod ask;
#[cfg(all(windows, feature = "capture"))]
pub mod capture;
mod icons;
mod view;

use std::time::Duration;

use gpui::components::{InputEvent, InputState};
use gpui::{
    App, AppContext, AsyncApp, Bounds, Context, Entity, FocusHandle, Focusable, KeyBinding, Window, WindowBackgroundAppearance, WindowBounds,
    WindowHandle, WindowKind, WindowOptions, actions, point, px, size,
};

use crate::account::Account;
use crate::ai::Ai;
use crate::app::Event;
use crate::folio::{Folio, FolioError};
use crate::i18n::Lang;
use crate::list::{self, List};
use crate::recents::Recents;
use crate::results::{self, Empty, Row, Standing, Target};
use crate::window::{self as os, Native};

actions!(folio_search, [SelectNext, SelectPrev, PageDown, PageUp, RunSecondary, Dismiss, AskAi]);

const CONTEXT: &str = "FolioSearch";
pub const WIDTH: f32 = 680.;
pub const INPUT_HEIGHT: f32 = 60.;
/// The list's room: what it shows before anything is typed, all in view at once: Recent's five
/// rows and Folio's four places, under their titles.
pub const LIST_HEIGHT: f32 = 2. * list::TITLE_HEIGHT + (crate::recents::MAX as f32 + 4.) * list::ROW_HEIGHT;
pub const FOOTER_HEIGHT: f32 = 44.;
pub const PAD: f32 = 6.;
/// A notice over the list (a taken shortcut) takes this much of its room.
pub const NOTICE_HEIGHT: f32 = 44.;
/// How long typing pauses before a search is sent.
const DEBOUNCE: Duration = Duration::from_millis(120);
const LIMIT: usize = 24;

/// The key held with Enter to open in the browser: Ctrl on Windows, ⌘ on macOS.
pub const SECONDARY_KEY: &str = if cfg!(target_os = "macos") { "⌘" } else { "Ctrl" };

pub fn height() -> f32 {
    INPUT_HEIGHT + 1. + PAD + LIST_HEIGHT + PAD + FOOTER_HEIGHT
}

pub fn bind_keys(cx: &mut App) {
    let c = Some(CONTEXT);
    cx.bind_keys([
        KeyBinding::new("down", SelectNext, c),
        KeyBinding::new("ctrl-n", SelectNext, c),
        KeyBinding::new("up", SelectPrev, c),
        KeyBinding::new("ctrl-p", SelectPrev, c),
        KeyBinding::new("pagedown", PageDown, c),
        KeyBinding::new("pageup", PageUp, c),
        KeyBinding::new(if cfg!(target_os = "macos") { "cmd-enter" } else { "ctrl-enter" }, RunSecondary, c),
        KeyBinding::new("shift-enter", RunSecondary, c),
        KeyBinding::new("escape", Dismiss, c),
        KeyBinding::new("tab", AskAi, c),
    ]);
}

pub struct Search {
    input: Entity<InputState>,
    folio: Folio,
    account: Account,
    ai: Ai,
    lang: Lang,
    query: String,
    /// The rows, grouped by section (list.rs).
    rows: Vec<Row>,
    /// The rows in their sections, and which of them are in view.
    list: List,
    /// What the list's empty space says, if it has any to say.
    empty: Option<Empty>,
    /// The query `rows` answer ("" before anything is typed): behind `query` while a search is on its way.
    answered: String,
    /// Enter (or Ctrl+Enter, true) pressed before the answer came: run its first row once it does.
    run_when_answered: Option<bool>,
    selected: usize,
    /// Bumped by every new query: answers to older ones are dropped.
    generation: u64,
    searching: bool,
    /// The rows last opened from the box, whose they are.
    recents: Recents,
    unread: Option<u64>,
    /// A problem to show above the list until the next show (a taken shortcut).
    pub notice: Option<String>,
    /// The app's mark, in the footer.
    mark: std::sync::Arc<gpui::RenderImage>,
    pub native: Option<Native>,
    pub visible: bool,
    /// Whether the window has been active since it was last shown.
    had_focus: bool,
    pub dark: bool,
    /// `dark`, for Ask AI's cards, which draw while the box draws.
    dark_cell: std::rc::Rc<std::cell::Cell<bool>>,
    /// Ask AI's conversation, while the box shows it (Tab asks what's typed; Esc leaves).
    ask: Option<ask::Ask>,
    /// For `--capture`: a picture of a desktop, drawn where the OS would show it blurred.
    #[cfg(all(windows, feature = "capture"))]
    backdrop: Option<std::sync::Arc<gpui::RenderImage>>,
    _subs: Vec<gpui::Subscription>,
}

impl Search {
    pub fn new(folio: Folio, account: Account, ai: Ai, lang: Lang, recents: Recents, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| InputState::new(cx).placeholder(lang.t().placeholder).size(gpui::components::ComponentSize::Xl));
        let subs = vec![
            // Committed text only: what an IME is still composing isn't searched.
            cx.subscribe(&input, |this, _, event: &InputEvent, cx| match event {
                InputEvent::CommittedChange(text) => this.query_changed(text.to_string(), cx),
                InputEvent::Submit(text) if this.ask.is_some() => this.ask(text.to_string(), cx),
                InputEvent::Submit(_) => this.run(false, cx),
                _ => {}
            }),
            // Hide when focus moves elsewhere, once the window has had it since it was shown.
            cx.observe_window_activation(window, |this, window, cx| {
                if window.is_window_active() {
                    this.had_focus |= this.visible;
                } else if this.visible && this.had_focus {
                    this.hide(cx);
                }
            }),
            cx.observe_window_appearance(window, |this, window, cx| {
                #[cfg(all(windows, feature = "capture"))]
                if this.backdrop.is_some() {
                    return;
                }
                this.dark = is_dark(window);
                this.dark_cell.set(this.dark);
                crate::app::apply_theme(this.dark, cx);
                if let Some(n) = this.native {
                    let dark = this.dark;
                    cx.spawn(async move |_, _| os::setup(n, dark)).detach();
                }
                cx.notify();
            }),
        ];
        let dark = is_dark(window);
        let mut this = Search {
            input,
            mark: icons::mark(),
            folio,
            account,
            ai,
            lang,
            query: String::new(),
            rows: Vec::new(),
            list: List::default(),
            empty: None,
            answered: String::new(),
            run_when_answered: None,
            selected: 0,
            generation: 0,
            searching: false,
            recents,
            unread: None,
            notice: None,
            native: None,
            visible: false,
            had_focus: false,
            dark,
            dark_cell: std::rc::Rc::new(std::cell::Cell::new(dark)),
            ask: None,
            #[cfg(all(windows, feature = "capture"))]
            backdrop: None,
            _subs: subs,
        };
        this.show_home();
        this
    }

    /// How the box stands with Folio: no server yet, signed out, lapsed or signed in.
    fn standing(&self) -> Standing {
        if self.folio.connected() { self.account.standing() } else { Standing::Unconnected }
    }

    /// The account changed (signed in or out, or the token lapsed): the recents are someone else's.
    pub fn account_changed(&mut self, cx: &mut Context<Self>) {
        self.recents.signed_in(self.account.status().map(|s| s.username).as_deref());
        if self.account.standing() != Standing::SignedIn {
            self.unread = None;
        }
        if self.query.trim().is_empty() {
            self.show_home();
        } else {
            self.search(cx);
        }
        cx.notify();
    }

    /// Connected to another server, or to none: nothing of the last one stays.
    pub fn server_changed(&mut self, cx: &mut Context<Self>) {
        if let Some(abort) = self.ask.take().and_then(|s| s.abort) {
            abort.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        self.account_changed(cx);
    }

    /// The person's language: the box's words from now on.
    pub fn set_lang(&mut self, lang: Lang, cx: &mut Context<Self>) {
        self.lang = lang;
        let placeholder = if self.ask.is_some() { lang.t().ask_placeholder } else { lang.t().placeholder };
        self.input.update(cx, |input, cx| input.set_placeholder(placeholder, cx));
        if self.answered.is_empty() {
            self.show_home();
        } else {
            self.search(cx);
        }
        cx.notify();
    }

    pub fn set_unread(&mut self, unread: u64, cx: &mut Context<Self>) {
        if self.unread != Some(unread) {
            self.unread = Some(unread);
            if self.answered.is_empty() {
                self.show_home();
                cx.notify();
            }
        }
    }

    /// Before anything is typed: connecting or signing in, the rows last opened (Recent, if any)
    /// and Folio's places.
    fn show_home(&mut self) {
        let standing = self.standing();
        let keep = self.rows.get(self.selected).map(|r| r.key.clone());
        let mut rows: Vec<Row> = results::sign_in_row(self.lang, standing).into_iter().collect();
        if standing != Standing::Unconnected {
            rows.extend(self.recents.rows());
        }
        rows.extend(results::places(self.lang, &self.folio.base(), standing, self.unread));
        let empty = match standing {
            Standing::SignedIn => None,
            Standing::Unconnected => Some(Empty::Unconnected),
            Standing::SignedOut | Standing::Lapsed => Some(Empty::SignedOut),
        };
        self.answered.clear();
        self.set_rows(rows, empty, keep);
    }

    fn set_rows(&mut self, rows: Vec<Row>, empty: Option<Empty>, keep: Option<String>) {
        self.rows = list::grouped(rows);
        self.list = List::new(&self.rows, self.lang);
        self.empty = empty;
        self.selected = keep.and_then(|k| self.rows.iter().position(|r| r.key == k)).unwrap_or(0);
        self.reveal_selected();
    }

    /// The notice over the list goes (a shortcut problem Settings has fixed).
    pub fn clear_notice(&mut self, cx: &mut Context<Self>) {
        if self.notice.take().is_some() {
            cx.notify();
        }
    }

    /// The list's room, less a notice over it.
    fn list_height(&self) -> f32 {
        LIST_HEIGHT - if self.notice.is_some() { NOTICE_HEIGHT } else { 0. }
    }

    fn reveal_selected(&mut self) {
        let height = self.list_height();
        self.list.reveal(self.selected, height);
    }

    fn query_changed(&mut self, text: String, cx: &mut Context<Self>) {
        if text == self.query {
            return;
        }
        self.query = text;
        if self.ask.is_some() {
            // A follow-up being typed: nothing to search.
            return;
        }
        self.run_when_answered = None;
        self.generation += 1;
        if self.query.trim().is_empty() {
            self.searching = false;
            self.show_home();
            cx.notify();
            self.paint_soon(cx);
            return;
        }
        let generation = self.generation;
        cx.spawn(async move |this, cx: &mut AsyncApp| {
            cx.background_executor().timer(DEBOUNCE).await;
            this.update(cx, |this, cx| {
                if this.generation == generation {
                    this.search(cx);
                }
            })
            .ok();
        })
        .detach();
    }

    /// Searches for the current query now.
    fn search(&mut self, cx: &mut Context<Self>) {
        let query = self.query.trim().to_string();
        if query.is_empty() {
            return;
        }
        self.generation += 1;
        let generation = self.generation;
        if self.standing() == Standing::Unconnected {
            self.searching = false;
            self.answered = query;
            self.set_rows(results::sign_in_row(self.lang, Standing::Unconnected).into_iter().collect(), Some(Empty::Unconnected), None);
            cx.notify();
            return;
        }
        self.searching = true;
        cx.notify();
        let (folio, account) = (self.folio.clone(), self.account.clone());
        cx.spawn(async move |this, cx: &mut AsyncApp| {
            let answer = cx
                .background_executor()
                .spawn({
                    let (folio, account, query) = (folio.clone(), account.clone(), query.clone());
                    async move {
                        let token = account.token();
                        match folio.search(token.as_deref(), &query, LIMIT) {
                            // Refused: the token lapsed. Search on as a guest, and say so.
                            Err(FolioError::Unauthorized(_)) if token.is_some() => {
                                let lapsed = account.lapse(token.as_deref().unwrap_or_default());
                                (folio.search(None, &query, LIMIT), lapsed)
                            }
                            answer => (answer, false),
                        }
                    }
                })
                .await;
            this.update(cx, |this, cx| {
                let (answer, lapsed) = answer;
                if lapsed {
                    crate::app::send(cx, Event::AccountLapsed);
                }
                if this.generation != generation {
                    return;
                }
                this.searching = false;
                this.answered = query.clone();
                let run = this.run_when_answered.take();
                match answer {
                    Ok(hits) => {
                        let base = folio.base();
                        let mut rows: Vec<Row> = hits.iter().map(|hit| results::hit_row(&base, hit)).collect();
                        let empty = rows.is_empty().then(|| Empty::NothingFound(query.clone()));
                        rows.extend(results::sign_in_row(this.lang, this.standing()));
                        rows.push(results::ask_row(this.lang, &query, this.standing()));
                        // A new answer starts at its best match.
                        this.set_rows(rows, empty, None);
                        if let Some(secondary) = run {
                            this.run_selected(secondary, cx);
                            return;
                        }
                    }
                    Err(e) => {
                        log::info!("search: {e}");
                        this.set_rows(vec![results::retry_row(this.lang)], Some(Empty::Offline), None);
                    }
                }
                cx.notify();
                this.paint_soon(cx);
            })
            .ok();
        })
        .detach();
    }

    /// Paints as soon as this update returns instead of on the next vsync tick.
    fn paint_soon(&self, cx: &mut Context<Self>) {
        if let Some(n) = self.native.filter(|_| self.visible) {
            cx.spawn(async move |_, _| os::paint_now(n)).detach();
        }
    }

    fn move_to(&mut self, to: isize, cx: &mut Context<Self>) {
        if self.rows.is_empty() {
            return;
        }
        self.selected = to.clamp(0, self.rows.len() as isize - 1) as usize;
        self.reveal_selected();
        cx.notify();
        self.paint_soon(cx);
    }

    /// In Ask AI, the arrows and page keys scroll the conversation.
    fn scroll_ask(&mut self, by: f32, cx: &mut Context<Self>) -> bool {
        let Some(session) = self.ask.as_ref() else { return false };
        let offset = session.scroll.offset();
        let max = session.scroll.max_offset();
        let y = (offset.y.as_f32() - by).clamp(-max.y.as_f32(), 0.);
        session.scroll.set_offset(gpui::point(offset.x, px(y)));
        cx.notify();
        true
    }

    fn select_next(&mut self, _: &SelectNext, _: &mut Window, cx: &mut Context<Self>) {
        if self.scroll_ask(60., cx) {
            return;
        }
        // Past the last row, back to the first, as Folio's search does.
        let next = if self.selected + 1 >= self.rows.len() { 0 } else { self.selected + 1 };
        self.move_to(next as isize, cx);
    }

    fn select_prev(&mut self, _: &SelectPrev, _: &mut Window, cx: &mut Context<Self>) {
        if self.scroll_ask(-60., cx) {
            return;
        }
        let prev = if self.selected == 0 { self.rows.len().saturating_sub(1) } else { self.selected - 1 };
        self.move_to(prev as isize, cx);
    }

    /// Rows in a page: as many as the list shows at once.
    fn page(&self) -> isize {
        (self.list_height() / list::ROW_HEIGHT).floor().max(1.) as isize - 1
    }

    fn page_down(&mut self, _: &PageDown, _: &mut Window, cx: &mut Context<Self>) {
        if self.scroll_ask(LIST_HEIGHT - 60., cx) {
            return;
        }
        self.move_to(self.selected as isize + self.page(), cx);
    }

    fn page_up(&mut self, _: &PageUp, _: &mut Window, cx: &mut Context<Self>) {
        if self.scroll_ask(-(LIST_HEIGHT - 60.), cx) {
            return;
        }
        self.move_to(self.selected as isize - self.page(), cx);
    }

    fn run_secondary(&mut self, _: &RunSecondary, _: &mut Window, cx: &mut Context<Self>) {
        self.run(true, cx);
    }

    fn dismiss(&mut self, _: &Dismiss, _: &mut Window, cx: &mut Context<Self>) {
        if self.ask.is_some() {
            self.ask_escape(cx);
        } else if self.query.is_empty() {
            self.hide(cx);
        } else {
            self.input.update(cx, |input, cx| input.clear(cx));
        }
    }

    /// Tab: Ask AI what's typed (signed out, the Ask AI row says to sign in first).
    fn ask_ai(&mut self, _: &AskAi, _: &mut Window, cx: &mut Context<Self>) {
        if self.ask.is_some() || self.query.trim().is_empty() {
            return;
        }
        if self.standing() == Standing::SignedIn {
            self.ask(self.query.clone(), cx);
        } else {
            self.hide(cx);
            crate::app::send(cx, Event::SignIn);
        }
    }

    /// A click: the row clicked, whatever is on its way.
    pub(super) fn run_row(&mut self, index: usize, cx: &mut Context<Self>) {
        self.selected = index;
        self.run_selected(false, cx);
    }

    /// Runs the selected row's action (its second one with `secondary`). Before the rows answer
    /// what's typed, it waits for the answer and runs its first row.
    fn run(&mut self, secondary: bool, cx: &mut Context<Self>) {
        if self.query.trim() != self.answered {
            self.run_when_answered = Some(secondary);
            self.search(cx);
        } else {
            self.run_selected(secondary, cx);
        }
    }

    fn run_selected(&mut self, secondary: bool, cx: &mut Context<Self>) {
        let Some(row) = self.rows.get(self.selected).cloned() else { return };
        let action = if secondary { row.secondary.clone().unwrap_or_else(|| row.primary.clone()) } else { row.primary.clone() };
        if matches!(action.1, Target::Page(_) | Target::External(_)) {
            self.recents.used(&row);
        }
        match action.1 {
            Target::Retry => self.search(cx),
            Target::Ask => self.ask(self.query.clone(), cx),
            target => self.open_target(target, cx),
        }
    }

    /// Where a row, a card or a link leads, from the box: the window, the browser, or signing in.
    pub(super) fn open_target(&mut self, target: Target, cx: &mut Context<Self>) {
        match target {
            Target::External(url) => {
                self.hide(cx);
                cx.open_url(&url);
            }
            Target::Page(path) => {
                self.hide(cx);
                crate::app::send(cx, Event::OpenPage(Some(path)));
            }
            Target::SignIn => {
                self.hide(cx);
                crate::app::send(cx, Event::SignIn);
            }
            Target::Retry | Target::Ask => {}
        }
    }

    pub fn hide(&mut self, cx: &mut Context<Self>) {
        if !self.visible {
            return;
        }
        self.visible = false;
        self.had_focus = false;
        let native = self.native;
        cx.spawn(async move |_, _| {
            if let Some(n) = native {
                os::hide(n);
            }
        })
        .detach();
    }

    /// A fresh start for a new show: no query, the recents and Folio's places. A conversation
    /// with Ask AI stays, with its answer still coming: Esc goes back to the results.
    fn reset(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.had_focus = false;
        if self.ask.is_some() {
            window.focus(&self.input.focus_handle(cx), cx);
            cx.notify();
            return;
        }
        self.searching = false;
        self.run_when_answered = None;
        self.generation += 1;
        self.input.update(cx, |input, cx| input.clear(cx));
        self.query.clear();
        self.selected = 0;
        self.show_home();
        window.focus(&self.input.focus_handle(cx), cx);
        cx.notify();
    }
}

impl Focusable for Search {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.input.focus_handle(cx)
    }
}

/// The search box's window, created once and hidden; None (logged) if the OS refuses it.
pub fn open(cx: &mut App, folio: Folio, account: Account, ai: Ai, lang: Lang, recents: Recents) -> Option<WindowHandle<Search>> {
    cx.open_window(window_options(point(px(0.), px(0.))), |window, cx| {
        // macOS draws a titled panel (its rounded corners and shadow): without its traffic lights.
        #[cfg(target_os = "macos")]
        window.set_native_titlebar_visibility(false);
        crate::app::apply_theme(is_dark(window), cx);
        cx.new(|cx| Search::new(folio, account, ai, lang, recents, window, cx))
    })
    .map_err(|e| log::error!("can't create the search box: {e:#}"))
    .ok()
}

/// A borderless, unmovable pop-up that stays out of the taskbar and the Dock, over the OS's glass
/// (Windows' acrylic, macOS's vibrancy). On macOS it's a non-activating panel that stays up
/// while another app is in front.
fn window_options(origin: gpui::Point<gpui::Pixels>) -> WindowOptions {
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds { origin, size: size(px(WIDTH), px(height())) })),
        titlebar: None,
        focus: false,
        show: false,
        kind: WindowKind::PopUp,
        is_movable: false,
        is_resizable: false,
        is_minimizable: false,
        always_on_top: cfg!(target_os = "macos"),
        window_background: WindowBackgroundAppearance::Blurred,
        app_id: Some(crate::app::APP_ID.into()),
        ..Default::default()
    }
}

pub fn is_dark(window: &Window) -> bool {
    matches!(window.appearance(), gpui::WindowAppearance::Dark | gpui::WindowAppearance::VibrantDark)
}

/// Shows the box, finished: reset, placed on the screen under the pointer, painted while
/// hidden from the compositor (Windows), then revealed and focused. A task, so no OS call happens
/// inside a gpui update.
pub async fn show(handle: WindowHandle<Search>, cx: &mut AsyncApp) {
    let prepared = handle.update(cx, |search, window, cx| {
        search.reset(window, cx);
        search.visible = true;
        search.native
    });
    let Ok(Some(n)) = prepared else { return };
    let size = (WIDTH, height());
    os::set_cloaked(n, true);
    os::place_at_cursor(n, size);
    os::show(n);
    os::ensure_placed_at_cursor(n, size);
    os::paint_now(n);
    os::set_cloaked(n, false);
    // The process that got the shortcut may take the foreground itself.
    os::take_focus(n);
}
