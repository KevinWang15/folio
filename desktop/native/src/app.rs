//! The running app: the search box, the tray or menu bar, the shortcut, the app window, OS
//! notifications, `folio:` links, and requests from the instance socket. Everything that changes
//! at run time is owned by one event loop ([`State`]); other threads and windows send it [`Event`]s.

use std::collections::HashMap;
use std::sync::mpsc;
use std::time::Duration;

use futures::StreamExt as _;
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender};
use gpui::components::Theme;
use gpui::{App, AsyncApp, SystemNotification, WindowHandle};
use serde_json::{Value, json};

use crate::account::Account;
use crate::ai::Ai;
use crate::cli::Command;
use crate::config::{self, Config, shortcut_text};
use crate::folio::{Folio, FolioError, Unread};
use crate::hotkey::{self, Hotkeys};
use crate::i18n::{Lang, fill};
use crate::inbox::{self, Inbox};
use crate::paths::Paths;
use crate::recents::Recents;
use crate::requests::{AppCall, WindowLink};
use crate::results::{NOTIFICATIONS_PAGE, SETTINGS_PAGE, Standing};
use crate::search::{self, Search};
use crate::secrets::Secrets;
use crate::shell::{Ask, Shell};
use crate::tray::{Tray, TrayCommand};
use crate::{autostart, window as os};

/// The app's identity: the macOS bundle id, and on Windows the AppUserModelID the app window
/// (desktop/shell), the Start menu shortcut and notifications share, so all of them are one app.
pub const APP_ID: &str = "io.github.kevinwang15.folio";

/// The UI font: the OS's own.
pub const FONT: &str = if cfg!(target_os = "macos") { ".SystemUIFont" } else { "Segoe UI" };

/// Everything that reaches the event loop.
pub enum Event {
    Hotkey,
    Command(Command),
    Tray(TrayCommand),
    /// From the search box: a window at this page (a new one with `new_window`).
    OpenPage { path: Option<String>, new_window: bool },
    /// The window asks for the search box, searching for this (`search.open`).
    SearchOpen(String),
    /// Sign in, or connect first while there's no server.
    SignIn,
    /// The token was set or cleared over the socket, or its owner's name arrived.
    AccountChanged,
    /// Folio refused the token.
    AccountLapsed,
    /// Notifications were read or deleted: the unread count is asked for now.
    NotificationsChanged,
    /// The unread notifications, as Folio answered for this token.
    Unread(Unread, String),
    /// The person's Folio language setting, as Folio answered for this token.
    Language(Option<String>, String),
    /// An OS notification was clicked (its tag).
    NotificationClicked(String),
    /// The window asks of the app itself (requests.rs): the answer goes back on the sender.
    Call(AppCall, std::sync::mpsc::SyncSender<Result<Value, String>>),
}

pub struct Events(pub UnboundedSender<Event>);

impl gpui::Global for Events {}

/// Sends `event` to the event loop.
pub fn send(cx: &App, event: Event) {
    let _ = cx.global::<Events>().0.unbounded_send(event);
}

/// The components' theme (the search field, Ask AI's answers: their tables, code and quotes), in
/// Folio's colors (frontend/styles/_tokens.scss): its neutral grays over the box's glass, and its
/// one blue accent.
pub fn apply_theme(dark: bool, cx: &mut App) {
    let accent: gpui::Hsla = gpui::rgb(if dark { 0x0a84ff } else { 0x0071e3 }).into();
    let over = |c: u32, a: f32| -> gpui::Hsla { gpui::rgba((c << 8) | (a * 255.).round() as u32).into() };
    let mut theme = if dark { Theme::dark() } else { Theme::light() }.with_accent(accent);
    theme.font_family = Some(FONT.into());
    theme.input_bg = gpui::transparent_black();
    theme.foreground = gpui::rgb(if dark { 0xe9eaee } else { 0x1c1e22 }).into();
    theme.muted_foreground = gpui::rgb(if dark { 0xa3a8b2 } else { 0x5d636e }).into();
    theme.surface = if dark { over(0xffffff, 0.03) } else { over(0xffffff, 0.6) };
    theme.surface_muted = if dark { over(0xffffff, 0.07) } else { over(0x101114, 0.05) };
    theme.surface_hover = if dark { over(0xffffff, 0.055) } else { over(0x101114, 0.045) };
    theme.border = if dark { over(0xffffff, 0.09) } else { over(0x101114, 0.08) };
    theme.placeholder = gpui::rgb(if dark { 0x7d828c } else { 0x80868f }).into();
    theme.caret = Some(accent);
    theme.selection = accent.opacity(if dark { 0.34 } else { 0.2 });
    Theme::set_global(theme, cx);
}

/// What the app starts with (main.rs gathers it).
pub struct Startup {
    pub config: Config,
    /// A problem with config.json, said in the search box.
    pub notice: Option<String>,
    pub paths: Paths,
    pub folio: Folio,
    pub account: Account,
    pub ai: Ai,
    pub secrets: Secrets,
    /// The app window's connection, once it attached (requests.rs).
    pub window: WindowLink,
    /// The instance socket's address (instance.rs).
    pub address: String,
    /// Started at login: stay in the tray or menu bar.
    pub background: bool,
    /// What the launch asked for besides starting (`folio open /x`).
    pub command: Option<Command>,
}

struct State {
    folio: Folio,
    secrets: Secrets,
    account: Account,
    ai: Ai,
    window: WindowLink,
    shell: Shell,
    tray: Option<Tray>,
    search: WindowHandle<Search>,
    poll: mpsc::Sender<()>,
    inbox: Inbox,
    /// Where each OS notification shown leads, by its tag.
    alerts: HashMap<String, String>,
    hotkeys: Hotkeys,
    lang: Lang,
    /// config.json as it is now, written again when Settings or Connect change it.
    config: Config,
    config_file: std::path::PathBuf,
}

pub fn run(startup: Startup, events: UnboundedSender<Event>, mut rx: UnboundedReceiver<Event>) -> anyhow::Result<()> {
    let Startup { config, notice, paths, folio, account, ai, secrets, window, address, background, command } = startup;
    // Until the person's Folio language setting arrives, the OS's.
    let lang = Lang::resolve(None);
    #[cfg(windows)]
    crate::registry::refresh(APP_ID);
    #[cfg(target_os = "macos")]
    autostart::refresh();

    let application = gpui_platform::application();
    // A menu bar app: no Dock icon, no menu bar of its own (Info.plist's LSUIElement says so too,
    // and gpui would make it a regular app when it finishes launching).
    #[cfg(target_os = "macos")]
    let application = application.with_windowing(gpui::WindowingRequest::Headless);
    let links = events.clone();
    application.on_open_urls(move |urls| {
        for url in urls {
            let _ = links.unbounded_send(Event::Command(crate::cli::from_url(&url)));
        }
    });
    application.run(move |cx| {
        cx.set_app_identity(APP_ID, "Folio");
        cx.set_global(Events(events.clone()));
        gpui::components::init_components(cx);
        search::bind_keys(cx);
        set_jump_list(lang, cx);

        let clicked = events.clone();
        cx.on_system_notification_response(move |response, _| {
            let _ = clicked.unbounded_send(Event::NotificationClicked(response.tag.to_string()));
        });

        let recents = Recents::load(paths.recents_file(), account.status().map(|s| s.username).as_deref());
        let Some(handle) = search::open(cx, folio.clone(), account.clone(), ai.clone(), lang, recents) else {
            cx.quit();
            return;
        };

        // The shortcut. Without it the app still runs (the tray, `folio toggle`) and says why.
        let (hotkeys, problem) = Hotkeys::start(&config.shortcut, events.clone());
        let notice = match problem {
            None => notice,
            Some(problem) => {
                log::warn!("the shortcut {:?}: {problem:?}", config.shortcut);
                let t = lang.t();
                Some(fill(if problem == hotkey::Problem::Invalid { t.shortcut_invalid } else { t.shortcut_taken }, shortcut_text(&config.shortcut)))
            }
        };
        let (native, dark) = handle
            .update(cx, |search, window, _| {
                search.native = os::native(window);
                search.notice = notice;
                (search.native, search.dark)
            })
            .unwrap_or((None, false));

        let tray_events = events.clone();
        let tray = Tray::new(
            lang,
            hotkeys.works().then_some(config.shortcut.as_str()),
            autostart::enabled(),
            Box::new(move |c| {
                let _ = tray_events.unbounded_send(Event::Tray(c));
            }),
        )
        .map_err(|e| log::warn!("tray: {e:#}"))
        .ok();

        check_account(&folio, &account, events.clone());
        let mut state = State {
            poll: start_poller(folio.clone(), account.clone(), events.clone()),
            shell: Shell::new(address, paths.shell_data()),
            folio,
            secrets,
            account,
            ai,
            window,
            tray,
            search: handle,
            inbox: Inbox::default(),
            alerts: HashMap::new(),
            hotkeys,
            lang,
            config_file: paths.config_file(),
            config,
        };
        state.show_account();

        // A plain start opens the app window (it's where you connect and sign in); login doesn't.
        match command {
            Some(command) => {
                let _ = events.unbounded_send(Event::Command(command));
            }
            None if !background => {
                let _ = events.unbounded_send(Event::Command(Command::Show));
            }
            None => {}
        }

        cx.spawn(async move |cx| {
            // Styled and hidden before anything else happens to it.
            if let Some(n) = native {
                os::setup(n, dark);
                os::hide(n);
            }
            while let Some(event) = rx.next().await {
                state.handle(event, cx).await;
            }
        })
        .detach();
    });
    Ok(())
}

#[cfg(windows)]
gpui::actions!(folio_jump_list, [JumpSearch, JumpNewWindow, JumpNotifications]);

/// The Windows jump list (right-clicking the window's taskbar button, or the Start menu entry):
/// Search, New Window and Notifications, which start `folio --dock-action N` (cli.rs
/// `jump_list_task`, in the same order). macOS has the menu bar item instead.
fn set_jump_list(lang: Lang, cx: &mut App) {
    #[cfg(windows)]
    {
        let t = lang.t();
        cx.set_dock_menu(vec![
            gpui::MenuItem::action(t.tray_search.trim_end_matches('…'), JumpSearch),
            gpui::MenuItem::action(t.tray_new_window, JumpNewWindow),
            gpui::MenuItem::action(t.tray_notifications, JumpNotifications),
        ]);
    }
    let _ = (lang, cx);
}

/// Checks the stored token with Folio once at startup: whose it is, and whether it still works.
fn check_account(folio: &Folio, account: &Account, events: UnboundedSender<Event>) {
    let Some(token) = account.token() else { return };
    let (folio, account) = (folio.clone(), account.clone());
    std::thread::spawn(move || match folio.session(Some(&token)) {
        Ok(session) => {
            if let Some(user) = session.user {
                account.set_name(user.name);
                let _ = events.unbounded_send(Event::AccountChanged);
            }
        }
        Err(FolioError::Unauthorized(code)) => {
            log::info!("the stored token was refused ({code})");
            if account.lapse(&token) {
                let _ = events.unbounded_send(Event::AccountLapsed);
            }
        }
        Err(e) => log::info!("checking the stored token: {e}"),
    });
}

/// Asks Folio for the unread notifications every minute (and when poked), for the tray's dot and
/// OS notifications, and for the person's language when it's poked.
fn start_poller(folio: Folio, account: Account, events: UnboundedSender<Event>) -> mpsc::Sender<()> {
    let (tx, rx) = mpsc::channel::<()>();
    let _ = std::thread::Builder::new().name("notifications".into()).spawn(move || {
        let mut poked = true;
        loop {
            if let Some(token) = account.token() {
                if poked {
                    match folio.language(&token) {
                        Ok(language) => {
                            let _ = events.unbounded_send(Event::Language(language, token.clone()));
                        }
                        Err(e) => log::debug!("the language: {e}"),
                    }
                }
                match folio.unread(&token, inbox::LIMIT) {
                    Ok(unread) => {
                        if events.unbounded_send(Event::Unread(unread, token)).is_err() {
                            return;
                        }
                    }
                    Err(FolioError::Unauthorized(_)) => {
                        if account.lapse(&token) {
                            let _ = events.unbounded_send(Event::AccountLapsed);
                        }
                    }
                    Err(e) => log::debug!("notifications: {e}"),
                }
            }
            poked = match rx.recv_timeout(Duration::from_secs(60)) {
                Ok(()) => true,
                Err(mpsc::RecvTimeoutError::Timeout) => false,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            };
        }
    });
    tx
}

impl State {
    fn search_visible(&self, cx: &mut AsyncApp) -> bool {
        self.search.update(cx, |s, _, _| s.visible).unwrap_or(false)
    }

    fn ask(&self, ask: Ask) {
        if let Err(e) = self.shell.ask(&self.window, &self.folio.base(), ask) {
            log::warn!("the app window: {e:#}");
        }
    }

    /// A page of Folio's in a window (a new one with `new_window`); Folio's files and anything
    /// else in the browser.
    fn open_page(&self, path: Option<String>, new_window: bool, cx: &mut AsyncApp) {
        match path {
            Some(path) if !crate::results::is_app_page(&path) && self.folio.connected() => {
                let url = self.folio.url(&path);
                cx.update(|cx| cx.open_url(&url));
            }
            path => self.ask(Ask::Open { path, new_window }),
        }
    }

    /// A window at `path`, or Connect while there's no server.
    fn open_at(&self, path: &str) {
        if self.folio.connected() { self.ask(Ask::Open { path: Some(path.into()), new_window: false }) } else { self.ask(Ask::Connect(None)) }
    }

    async fn show_search(&self, cx: &mut AsyncApp) {
        search::show(self.search, cx).await;
        let _ = self.poll.send(());
    }

    async fn handle(&mut self, event: Event, cx: &mut AsyncApp) {
        match event {
            Event::Hotkey | Event::Command(Command::Toggle) => {
                if self.search_visible(cx) {
                    self.search.update(cx, |s, _, cx| s.hide(cx)).ok();
                } else {
                    self.show_search(cx).await;
                }
            }
            // A click opens the window; with the dot on the icon, at the notifications it stands for.
            Event::Tray(TrayCommand::Click) if self.tray.as_ref().is_some_and(|t| t.unread() > 0) => self.open_at(NOTIFICATIONS_PAGE),
            Event::Command(Command::Search) | Event::Tray(TrayCommand::Search) => {
                if !self.search_visible(cx) {
                    self.show_search(cx).await;
                }
            }
            Event::Command(Command::Show) | Event::Tray(TrayCommand::Open | TrayCommand::Click) => self.ask(Ask::Open { path: None, new_window: false }),
            Event::Command(Command::Open(path)) => self.open_page(path, false, cx),
            Event::Command(Command::NewWindow(path)) => self.open_page(path, true, cx),
            Event::Tray(TrayCommand::NewWindow) => self.open_page(None, true, cx),
            Event::OpenPage { path, new_window } => self.open_page(path, new_window, cx),
            Event::SearchOpen(query) => {
                search::show(self.search, cx).await;
                self.search.update(cx, |s, _, cx| s.search_for(query, cx)).ok();
                let _ = self.poll.send(());
            }
            Event::Command(Command::Connect(server)) => self.ask(Ask::Connect(server)),
            Event::Tray(TrayCommand::Notifications) => self.open_at(NOTIFICATIONS_PAGE),
            // The app's settings are a section of Folio's Settings, shown only in the app window.
            Event::Tray(TrayCommand::Settings) => self.open_at(SETTINGS_PAGE),
            Event::Call(call, reply) => {
                let _ = reply.send(self.call(call, cx));
            }
            Event::SignIn | Event::Tray(TrayCommand::Account) if !self.folio.connected() => self.ask(Ask::Connect(None)),
            Event::SignIn => self.ask(Ask::SignIn),
            Event::Tray(TrayCommand::Account) if self.account.standing() == Standing::SignedIn => self.sign_out(cx),
            Event::Tray(TrayCommand::Account) => self.ask(Ask::SignIn),
            Event::Command(Command::SignOut) => self.sign_out(cx),
            // The same switch as Settings' (which reads it from the OS each time it's shown).
            Event::Tray(TrayCommand::ToggleStartAtLogin) => {
                if let Err(e) = autostart::set(!autostart::enabled()) {
                    log::warn!("start at login: {e:#}");
                }
                if let Some(t) = &self.tray {
                    t.set_start_at_login(autostart::enabled());
                }
            }
            Event::AccountChanged => self.account_changed(cx),
            Event::NotificationsChanged => {
                let _ = self.poll.send(());
            }
            Event::AccountLapsed => {
                // A signed-in window makes a new token right away.
                self.shell.token_lapsed(&self.window);
                self.account_changed(cx);
            }
            // Asked for with a token that's gone since (signed out, or in as someone else): dropped.
            Event::Unread(unread, token) if self.account.token().as_deref() == Some(token.as_str()) => self.unread(unread, cx),
            Event::Language(language, token) if self.account.token().as_deref() == Some(token.as_str()) => self.set_lang(Lang::resolve(language.as_deref()), cx),
            Event::Unread(..) | Event::Language(..) => {}
            // An OS notification opens what it is about.
            Event::NotificationClicked(tag) => {
                let href = self.alerts.get(&tag).cloned().unwrap_or_else(|| NOTIFICATIONS_PAGE.into());
                self.open_at(&href);
            }
            Event::Command(Command::Quit) | Event::Tray(TrayCommand::Quit) => {
                log::info!("quitting");
                self.shell.quit(&self.window);
                cx.update(|cx| cx.quit());
            }
        }
    }

    /// The window asks: the settings (after changing them, or while recording a shortcut), or
    /// to use a server.
    fn call(&mut self, call: AppCall, cx: &mut AsyncApp) -> Result<Value, String> {
        match call {
            AppCall::GetSettings => {}
            AppCall::Recording(true) => self.hotkeys.suspend(),
            AppCall::Recording(false) => {
                if let Some(problem) = self.hotkeys.resume() {
                    log::warn!("taking the shortcut back: {problem:?}");
                    self.show_hotkey();
                }
            }
            AppCall::SetSettings(change) => self.change_settings(&change, cx)?,
            AppCall::Server(server) => {
                let server = server.unwrap_or_default();
                log::info!("the server is now {server:?}");
                self.folio.set_base(&server);
                self.config.server = server;
                config::save(&self.config_file, &self.config).map_err(|e| format!("{e:#}"))?;
                self.search.update(cx, |s, _, cx| s.server_changed(cx)).ok();
                return Ok(json!({}));
            }
        }
        Ok(self.settings())
    }

    fn change_settings(&mut self, change: &Value, cx: &mut AsyncApp) -> Result<(), String> {
        if let Some(spec) = change.get("shortcut").and_then(Value::as_str) {
            self.hotkeys.set(spec).map_err(|problem| problem.code().to_string())?;
            self.config.shortcut = spec.to_string();
            self.show_hotkey();
            // What the box said about the shortcut at startup no longer holds.
            self.search.update(cx, |s, _, cx| s.clear_notice(cx)).ok();
        }
        if let Some(on) = change.get("notifications").and_then(Value::as_bool) {
            self.config.notifications = on;
        }
        if let Some(on) = change.get("startAtLogin").and_then(Value::as_bool) {
            autostart::set(on).map_err(|e| format!("{e:#}"))?;
            if let Some(t) = &self.tray {
                t.set_start_at_login(autostart::enabled());
            }
        }
        config::save(&self.config_file, &self.config).map_err(|e| format!("{e:#}"))
    }

    /// What Settings → Desktop app shows (`DesktopSettings`).
    fn settings(&self) -> Value {
        json!({
            "shortcut": self.config.shortcut,
            "startAtLogin": autostart::enabled(),
            "notifications": self.config.notifications,
            "server": self.config.server,
            "version": env!("CARGO_PKG_VERSION"),
        })
    }

    /// The tray's Search item shows the shortcut, while it works.
    fn show_hotkey(&mut self) {
        let works = self.hotkeys.works();
        let shortcut = self.config.shortcut.clone();
        if let Some(t) = &mut self.tray {
            t.set_hotkey(works.then_some(shortcut.as_str()));
        }
    }

    /// The person's language arrived (or changed): the menu and the box speak it.
    fn set_lang(&mut self, lang: Lang, cx: &mut AsyncApp) {
        if lang == self.lang {
            return;
        }
        self.lang = lang;
        if let Some(t) = &mut self.tray {
            t.relabel(lang);
        }
        self.search.update(cx, |s, _, cx| s.set_lang(lang, cx)).ok();
        cx.update(|cx| set_jump_list(lang, cx));
    }

    /// Signing out here signs out everywhere the app is signed in: the window revokes this
    /// computer's token with its session and ends that session; the token and the AI connection
    /// are forgotten now.
    fn sign_out(&mut self, cx: &mut AsyncApp) {
        let token = self.account.token_id();
        crate::credential::remove(&self.secrets);
        self.account.set(None, None);
        if let Err(e) = self.ai.set(&self.secrets, None) {
            log::warn!("forgetting the AI connection: {e:#}");
        }
        self.account_changed(cx);
        self.ask(Ask::SignOut(token));
    }

    /// The tray says who is signed in.
    fn show_account(&mut self) {
        let signed_in = self.account.standing() == Standing::SignedIn;
        let name = self.account.display_name().filter(|_| signed_in);
        if let Some(t) = &mut self.tray {
            t.set_account(name.as_deref());
            if !signed_in {
                t.set_unread(0);
            }
        }
    }

    fn account_changed(&mut self, cx: &mut AsyncApp) {
        self.show_account();
        if self.account.standing() != Standing::SignedIn {
            self.inbox.reset();
            self.alerts.clear();
        }
        self.search.update(cx, |s, _, cx| s.account_changed(cx)).ok();
        let _ = self.poll.send(());
    }

    /// The unread notifications: the tray's dot, and an OS notification for each that just
    /// arrived (not for those already there when the app started or someone signed in).
    fn unread(&mut self, unread: Unread, cx: &mut AsyncApp) {
        let arrived = self.inbox.update(&unread);
        let count = self.inbox.unread;
        if let Some(t) = &mut self.tray {
            t.set_unread(count);
        }
        self.search.update(cx, |s, _, cx| s.set_unread(count, cx)).ok();
        if !self.config.notifications {
            return;
        }
        for n in arrived {
            let alert = inbox::alert(&n, self.lang);
            self.alerts.insert(alert.tag.clone(), alert.href);
            let notification = SystemNotification { tag: alert.tag.into(), title: alert.title.into(), body: alert.body.into(), actions: Vec::new() };
            cx.update(|cx| cx.show_system_notification(notification));
        }
    }
}
