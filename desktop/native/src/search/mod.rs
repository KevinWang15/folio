//! The search box: one pre-created pop-up for the life of the process, shown and hidden with OS
//! calls (window/). Empty, it lists the rows last opened from it (Recent, when there are some:
//! recents.rs) and Folio's places; typed into, Folio's search (`/api/search`), as you type. Tab
//! asks AI what's typed, here in the box (ask.rs).

mod ask;
#[cfg(captures)]
pub mod capture;
mod menu;
pub mod theme;
mod view;

use std::time::Duration;

use gpui::components::{InputEvent, InputState};
use gpui::{
    App, AppContext, AsyncApp, Bounds, Context, Entity, FocusHandle, Focusable, KeyBinding, Window, WindowBackgroundAppearance, WindowBounds,
    WindowHandle, WindowKind, WindowOptions, actions, point, px, size,
};

use crate::account::Account;
use crate::ai::Ai;
use crate::folio::{Folio, FolioError};
use crate::i18n::Lang;
use crate::list::{self, List};
use crate::recents::Recents;
use crate::results::{self, Empty, Row, Standing, Target};
use crate::window::{self as os, Native};

actions!(folio_search, [SelectNext, SelectPrev, PageDown, PageUp, RunSecondary, RunNewWindow, OpenMenu, Dismiss, AskAi]);

const CONTEXT: &str = "FolioSearch";
pub const WIDTH: f32 = 680.;
pub const INPUT_HEIGHT: f32 = 56.;
/// The list's room: what it shows before anything is typed, all in view at once: Recent's five
/// rows and Folio's four places, under their titles.
pub const LIST_HEIGHT: f32 = 2. * list::TITLE_HEIGHT + (crate::recents::MAX as f32 + 4.) * list::ROW_HEIGHT;
pub const FOOTER_HEIGHT: f32 = 48.;
pub const PAD: f32 = 8.;
/// A notice over the list (a taken shortcut) takes this much of its room.
pub const NOTICE_HEIGHT: f32 = 48.;
/// How long typing pauses before a search is sent.
const DEBOUNCE: Duration = Duration::from_millis(120);
const LIMIT: usize = 24;

/// The key held with Enter to open in the browser: Ctrl on Windows, ⌘ on macOS.
pub const SECONDARY_KEY: &str = if cfg!(target_os = "macos") { "⌘" } else { "Ctrl" };
/// The key held with Enter to open in a new window, as each platform writes it.
pub const SHIFT_KEY: &str = if cfg!(target_os = "macos") { "⇧" } else { "Shift" };
/// How long the footer says what just happened ("Link copied").
const FLASH: Duration = Duration::from_millis(1600);
/// How long the box takes to appear and to go (none when the OS asks for reduced motion).
pub const OPENING: Duration = Duration::from_millis(140);
const CLOSING: Duration = Duration::from_millis(90);

/// Where Enter opens the selected row: as it opens (the window), in a new window (Shift), or in
/// the browser (Ctrl or ⌘).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Here,
    NewWindow,
    Browser,
}

/// What the box asks of the app (app.rs does it).
pub enum Request {
    /// A page of Folio's in a window (a new one with `new_window`).
    OpenPage { path: String, new_window: bool },
    /// Sign in, or connect first while there's no server.
    SignIn,
    /// Folio refused the token.
    AccountLapsed,
}

/// Where the box's requests go: app.rs sets it.
pub struct Outbox(pub Box<dyn Fn(Request)>);

impl gpui::Global for Outbox {}

fn send(cx: &App, request: Request) {
    if let Some(outbox) = cx.try_global::<Outbox>() {
        (outbox.0)(request);
    }
}

/// The empty state's room under the rows (results.rs `Empty`).
pub const EMPTY_HEIGHT: f32 = 176.;

/// The box at its tallest: the window is placed for it, so its top stays put as it sizes to what
/// it shows (`Search::box_height`).
pub fn height() -> f32 {
    box_height(LIST_HEIGHT)
}

fn box_height(list: f32) -> f32 {
    INPUT_HEIGHT + 1. + PAD + list + PAD + FOOTER_HEIGHT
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
        KeyBinding::new("shift-enter", RunNewWindow, c),
        KeyBinding::new("shift-f10", OpenMenu, c),
        KeyBinding::new("menu", OpenMenu, c),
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
    /// Enter pressed before the answer came: how to run its first row once it does.
    run_when_answered: Option<How>,
    selected: usize,
    /// Bumped by every new query: answers to older ones are dropped.
    generation: u64,
    searching: bool,
    /// The rows last opened from the box, whose they are.
    recents: Recents,
    unread: Option<u64>,
    /// A problem to show above the list until the next show (a taken shortcut).
    pub notice: Option<String>,
    /// The context menu, while it's open.
    menu: Option<menu::Menu>,
    /// A word in the footer for a moment ("Link copied"), and which one it is.
    flash: Option<(&'static str, u64)>,
    /// The box's height the window was last given.
    fitted: f32,
    pub native: Option<Native>,
    pub visible: bool,
    /// Counts the times the box was shown: each opening animates once, and a close that started
    /// before the box was shown again leaves it shown.
    opened: u64,
    /// Fading out, before the window goes.
    closing: bool,
    /// Whether the window has been active since it was last shown.
    had_focus: bool,
    pub dark: bool,
    /// `dark`, for Ask AI's cards, which draw while the box draws.
    dark_cell: std::rc::Rc<std::cell::Cell<bool>>,
    /// Ask AI's conversation, while the box shows it (Tab asks what's typed; Esc leaves).
    ask: Option<ask::Ask>,
    /// For `--capture`: a picture of a desktop, drawn where the OS would show it blurred.
    #[cfg(captures)]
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
                // Enter picks the menu's item while it's open.
                InputEvent::Submit(_) if this.menu_pick(cx) => {}
                InputEvent::Submit(text) if this.ask.is_some() => this.ask(text.to_string(), cx),
                InputEvent::Submit(_) => this.run(How::Here, cx),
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
                #[cfg(captures)]
                if this.backdrop.is_some() {
                    return;
                }
                this.dark = is_dark(window);
                this.dark_cell.set(this.dark);
                theme::apply_theme(this.dark, cx);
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
            fitted: height(),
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
            menu: None,
            flash: None,
            native: None,
            visible: false,
            opened: 0,
            closing: false,
            had_focus: false,
            dark,
            dark_cell: std::rc::Rc::new(std::cell::Cell::new(dark)),
            ask: None,
            #[cfg(captures)]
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

    /// Where the box is in its window: at its corner, but in a capture's frame (capture.rs).
    fn origin(&self) -> f32 {
        #[cfg(captures)]
        if self.backdrop.is_some() {
            return capture::FRAME;
        }
        0.
    }

    /// The box's corners as it draws them: square, as the OS rounds the window, but in a capture.
    fn corner(&self) -> f32 {
        #[cfg(captures)]
        if self.backdrop.is_some() {
            return capture::RADIUS;
        }
        0.
    }

    /// The list's room, less a notice over it.
    fn list_height(&self) -> f32 {
        LIST_HEIGHT - if self.notice.is_some() { NOTICE_HEIGHT } else { 0. }
    }

    /// Whether the empty state shows: there's one to say, with room for it under the rows.
    fn shows_empty(&self) -> bool {
        self.empty.is_some() && self.list_height() - self.list.used(self.list_height()) >= EMPTY_HEIGHT
    }

    /// The list's part of the box, as tall as what it shows: the notice, the rows and the empty
    /// state; all of it in Ask AI.
    fn list_area(&self) -> f32 {
        if self.ask.is_some() {
            return LIST_HEIGHT;
        }
        let notice = if self.notice.is_some() { NOTICE_HEIGHT } else { 0. };
        let empty = if self.shows_empty() { EMPTY_HEIGHT } else { 0. };
        (notice + self.list.used(self.list_height()) + empty).clamp(list::ROW_HEIGHT, LIST_HEIGHT)
    }

    /// The box's height for what it shows now.
    pub fn box_height(&self) -> f32 {
        box_height(self.list_area())
    }

    /// Fits the window to the box, if it is showing and its height changed (as it draws).
    fn fit(&mut self, cx: &mut Context<Self>) {
        let height = self.box_height();
        if height == self.fitted || !self.visible {
            return;
        }
        self.fitted = height;
        if let Some(n) = self.native {
            cx.spawn(async move |_, _| {
                os::resize(n, (WIDTH, height));
                os::paint_now(n);
            })
            .detach();
        }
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
        self.close_menu(cx);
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
                    send(cx, Request::AccountLapsed);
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
                        if let Some(how) = run {
                            this.run_selected(how, cx);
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
        if self.menu_move(1, cx) || self.scroll_ask(60., cx) {
            return;
        }
        // Past the last row, back to the first, as Folio's search does.
        let next = if self.selected + 1 >= self.rows.len() { 0 } else { self.selected + 1 };
        self.move_to(next as isize, cx);
    }

    fn select_prev(&mut self, _: &SelectPrev, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu_move(-1, cx) || self.scroll_ask(-60., cx) {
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
        if !self.menu_key(results::Choice::OpenInBrowser, cx) {
            self.run(How::Browser, cx);
        }
    }

    fn run_new_window(&mut self, _: &RunNewWindow, _: &mut Window, cx: &mut Context<Self>) {
        if !self.menu_key(results::Choice::OpenInNewWindow, cx) {
            self.run(How::NewWindow, cx);
        }
    }

    /// The window asks (`search.open`): searching for `query`, as if it had been typed.
    pub fn search_for(&mut self, query: String, cx: &mut Context<Self>) {
        if self.ask.is_some() {
            self.leave_ask(cx);
        }
        self.input.update(cx, |input, cx| input.set_value(query.clone(), cx));
        self.query = query;
        self.run_when_answered = None;
        if self.query.trim().is_empty() {
            self.show_home();
            cx.notify();
        } else {
            self.search(cx);
        }
    }

    /// Says `word` in the footer for a moment.
    fn flash(&mut self, word: &'static str, cx: &mut Context<Self>) {
        let id = self.flash.map_or(0, |(_, id)| id) + 1;
        self.flash = Some((word, id));
        cx.notify();
        self.paint_soon(cx);
        cx.spawn(async move |this, cx: &mut AsyncApp| {
            cx.background_executor().timer(FLASH).await;
            this.update(cx, |this, cx| {
                if this.flash.is_some_and(|(_, shown)| shown == id) {
                    this.flash = None;
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }

    fn dismiss(&mut self, _: &Dismiss, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu.is_some() {
            self.close_menu(cx);
        } else if self.ask.is_some() {
            self.ask_escape(cx);
        } else if self.query.is_empty() {
            self.hide(cx);
        } else {
            self.input.update(cx, |input, cx| input.clear(cx));
        }
    }

    /// Tab: Ask AI what's typed (signed out, the Ask AI row says to sign in first).
    fn ask_ai(&mut self, _: &AskAi, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu.is_some() {
            self.close_menu(cx);
            return;
        }
        if self.ask.is_some() || self.query.trim().is_empty() {
            return;
        }
        if self.standing() == Standing::SignedIn {
            self.ask(self.query.clone(), cx);
        } else {
            self.hide(cx);
            send(cx, Request::SignIn);
        }
    }

    /// A click: the row clicked, whatever is on its way.
    pub(super) fn run_row(&mut self, index: usize, cx: &mut Context<Self>) {
        self.selected = index;
        self.run_selected(How::Here, cx);
    }

    /// Runs the selected row's action, `how` Enter asked. Before the rows answer what's typed, it
    /// waits for the answer and runs its first row.
    fn run(&mut self, how: How, cx: &mut Context<Self>) {
        if self.query.trim() != self.answered {
            self.run_when_answered = Some(how);
            self.search(cx);
        } else {
            self.run_selected(how, cx);
        }
    }

    fn run_selected(&mut self, how: How, cx: &mut Context<Self>) {
        let Some(row) = self.rows.get(self.selected).cloned() else { return };
        // A new window for a page of Folio's; anything else opens as it does.
        if how == How::NewWindow
            && let Some(page) = row.page()
        {
            self.recents.used(&row);
            self.open_page(page.to_string(), true, cx);
            return;
        }
        let action = if how == How::Browser { row.secondary.clone().unwrap_or_else(|| row.primary.clone()) } else { row.primary.clone() };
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
            Target::Page(path) => self.open_page(path, false, cx),
            Target::SignIn => {
                self.hide(cx);
                send(cx, Request::SignIn);
            }
            Target::Retry | Target::Ask => {}
        }
    }

    /// A page of Folio's, in a window (a new one with `new_window`).
    pub(super) fn open_page(&mut self, path: String, new_window: bool, cx: &mut Context<Self>) {
        self.hide(cx);
        send(cx, Request::OpenPage { path, new_window });
    }

    pub fn hide(&mut self, cx: &mut Context<Self>) {
        self.menu = None;
        if !self.visible {
            return;
        }
        self.visible = false;
        self.had_focus = false;
        let native = self.native;
        let fade = !cx.reduce_motion();
        self.closing = fade;
        let opened = self.opened;
        cx.notify();
        cx.spawn(async move |this, cx: &mut AsyncApp| {
            if fade {
                cx.background_executor().timer(CLOSING).await;
            }
            // Shown again meanwhile: it stays.
            let gone = this
                .update(cx, |this, _| {
                    this.closing = false;
                    !this.visible && this.opened == opened
                })
                .unwrap_or(true);
            if gone && let Some(n) = native {
                os::hide(n);
            }
        })
        .detach();
    }

    /// A fresh start for a new show: no query, the recents and Folio's places. A conversation
    /// with Ask AI stays, with its answer still coming: Esc goes back to the results.
    fn reset(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.had_focus = false;
        self.opened += 1;
        self.closing = false;
        self.menu = None;
        self.flash = None;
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
        theme::apply_theme(is_dark(window), cx);
        cx.new(|cx| Search::new(folio, account, ai, lang, recents, window, cx))
    })
    .map_err(|e| log::error!("can't create the search box: {e:#}"))
    .ok()
}

/// A borderless, unmovable pop-up that stays out of the taskbar and the Dock, over the OS's glass
/// (Windows' acrylic, macOS's vibrancy). On macOS it's a non-activating panel that stays up
/// while another app is in front.
fn window_options(origin: gpui::Point<gpui::Pixels>) -> WindowOptions {
    window_options_sized(origin, (WIDTH, height()))
}

fn window_options_sized(origin: gpui::Point<gpui::Pixels>, (width, height): (f32, f32)) -> WindowOptions {
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds { origin, size: size(px(width), px(height)) })),
        titlebar: None,
        focus: false,
        show: false,
        kind: WindowKind::PopUp,
        is_movable: false,
        is_resizable: false,
        is_minimizable: false,
        always_on_top: cfg!(target_os = "macos"),
        window_background: WindowBackgroundAppearance::Blurred,
        app_id: Some(crate::APP_ID.into()),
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
        search.fitted = search.box_height();
        search.native.map(|n| (n, search.fitted))
    });
    let Ok(Some((n, box_height))) = prepared else { return };
    // As tall as what it shows, where it would be at its tallest.
    let size = (WIDTH, box_height);
    os::set_cloaked(n, true);
    os::place_at_cursor(n, size, height());
    os::show(n);
    os::ensure_placed_at_cursor(n, size, height());
    os::paint_now(n);
    os::set_cloaked(n, false);
    // The process that got the shortcut may take the foreground itself.
    os::take_focus(n);
}
