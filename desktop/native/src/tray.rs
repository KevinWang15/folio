//! The tray icon (Windows) or menu bar item (macOS) and its menu, with `tray-icon`. A click opens
//! the app window; the menu has the rest. The icon gets a dot while there are unread
//! notifications: red on Windows; on macOS, where the item is a template image that follows the
//! menu bar's light or dark look, in the template's own color.

use anyhow::{Context as _, Result};
use tray_icon::menu::accelerator::Accelerator;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

use crate::i18n::{Lang, fill};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayCommand {
    /// The icon was clicked: Notifications while there are unread ones, else the app window.
    Click,
    Search,
    Open,
    NewWindow,
    Notifications,
    /// Sign in, or sign out when signed in.
    Account,
    ToggleStartAtLogin,
    Settings,
    Quit,
}

pub type OnCommand = Box<dyn Fn(TrayCommand) + Send + Sync + 'static>;

#[cfg(windows)]
const ICONS: (&[u8], &[u8]) = (include_bytes!("../assets/tray.png"), include_bytes!("../assets/tray-unread.png"));
#[cfg(target_os = "macos")]
const ICONS: (&[u8], &[u8]) = (include_bytes!("../assets/tray-template.png"), include_bytes!("../assets/tray-template-unread.png"));

fn icon(png: &[u8]) -> Result<Icon> {
    let image = image::load_from_memory_with_format(png, image::ImageFormat::Png).context("decoding the tray icon")?.into_rgba8();
    let (w, h) = image.dimensions();
    Ok(Icon::from_rgba(image.into_raw(), w, h)?)
}

pub struct Tray {
    tray: TrayIcon,
    lang: Lang,
    name: Option<String>,
    hotkey: Option<String>,
    who: MenuItem,
    open: MenuItem,
    new_window: MenuItem,
    search: MenuItem,
    notifications: MenuItem,
    account: MenuItem,
    start_at_login: CheckMenuItem,
    settings: MenuItem,
    quit: MenuItem,
    icons: (Icon, Icon),
    unread: u64,
}

impl Tray {
    /// Call on the main thread (its messages arrive through gpui's run loop).
    /// The menu: who is signed in; then where to go (the window, a new window, the search box,
    /// Notifications);
    /// then the app's settings (starting at login at hand, the rest in Settings) and the account;
    /// then quitting. `hotkey` is the search shortcut in `global-hotkey` syntax, while it works.
    pub fn new(lang: Lang, hotkey: Option<&str>, start_at_login: bool, on_command: OnCommand) -> Result<Self> {
        let on_command = std::sync::Arc::new(on_command);
        let who = MenuItem::with_id("who", "Folio", false, None);
        let open = MenuItem::with_id("open", "", true, None);
        let new_window = MenuItem::with_id("newWindow", "", true, None);
        let search = MenuItem::with_id("search", "", true, None);
        let notifications = MenuItem::with_id("notifications", "", false, None);
        let account = MenuItem::with_id("account", "", true, None);
        let start = CheckMenuItem::with_id("startAtLogin", "", true, start_at_login, None);
        let settings = MenuItem::with_id("settings", "", true, None);
        let quit = MenuItem::with_id("quit", "", true, None);
        let menu = Menu::new();
        menu.append_items(&[
            &who,
            &PredefinedMenuItem::separator(),
            &open,
            &new_window,
            &search,
            &notifications,
            &PredefinedMenuItem::separator(),
            &start,
            &settings,
            &account,
            &PredefinedMenuItem::separator(),
            &quit,
        ])?;
        let menu_cb = on_command.clone();
        MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
            let command = match event.id.0.as_str() {
                "open" => TrayCommand::Open,
                "newWindow" => TrayCommand::NewWindow,
                "search" => TrayCommand::Search,
                "notifications" => TrayCommand::Notifications,
                "account" => TrayCommand::Account,
                "startAtLogin" => TrayCommand::ToggleStartAtLogin,
                "settings" => TrayCommand::Settings,
                "quit" => TrayCommand::Quit,
                _ => return,
            };
            menu_cb(command);
        }));
        TrayIconEvent::set_event_handler(Some(move |event: TrayIconEvent| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                on_command(TrayCommand::Click);
            }
        }));
        let icons = (icon(ICONS.0)?, icon(ICONS.1)?);
        let builder = TrayIconBuilder::new().with_menu(Box::new(menu)).with_menu_on_left_click(false).with_tooltip("Folio");
        #[cfg(target_os = "macos")]
        let builder = builder.with_icon_templated(icons.0.clone());
        #[cfg(not(target_os = "macos"))]
        let builder = builder.with_icon(icons.0.clone());
        let tray = builder.build()?;
        let mut this = Tray {
            tray,
            lang,
            name: None,
            hotkey: hotkey.map(str::to_string),
            who,
            open,
            new_window,
            search,
            notifications,
            account,
            start_at_login: start,
            settings,
            quit,
            icons,
            unread: 0,
        };
        this.relabel(lang);
        Ok(this)
    }

    /// Every item's words in `lang` (the person's Folio language arrived).
    pub fn relabel(&mut self, lang: Lang) {
        self.lang = lang;
        let t = lang.t();
        self.open.set_text(t.tray_open);
        self.new_window.set_text(t.tray_new_window);
        self.start_at_login.set_text(t.tray_start_at_login);
        self.settings.set_text(t.tray_settings);
        self.quit.set_text(t.tray_quit);
        self.set_hotkey(self.hotkey.clone().as_deref());
        self.set_account(self.name.clone().as_deref());
        let unread = std::mem::replace(&mut self.unread, u64::MAX);
        self.set_unread(unread);
    }

    /// Who is signed in (their name), or nobody.
    pub fn set_account(&mut self, name: Option<&str>) {
        let t = self.lang.t();
        self.name = name.map(str::to_string);
        match name {
            Some(name) => {
                self.who.set_text(fill(t.tray_signed_in_as, name));
                self.account.set_text(t.tray_sign_out);
            }
            None => {
                self.who.set_text("Folio");
                self.account.set_text(t.tray_sign_in);
            }
        }
        self.notifications.set_enabled(name.is_some());
    }

    pub fn set_unread(&mut self, unread: u64) {
        if unread == self.unread {
            return;
        }
        self.unread = unread;
        let t = self.lang.t();
        let icon = if unread > 0 { &self.icons.1 } else { &self.icons.0 };
        #[cfg(target_os = "macos")]
        let _ = self.tray.set_icon_templated(Some(icon.clone()));
        #[cfg(not(target_os = "macos"))]
        let _ = self.tray.set_icon(Some(icon.clone()));
        let tooltip = if unread > 0 { fill(t.tooltip_unread, unread) } else { "Folio".into() };
        let _ = self.tray.set_tooltip(Some(tooltip));
        self.notifications.set_text(if unread > 0 { fill(t.tray_notifications_unread, unread) } else { t.tray_notifications.into() });
    }

    pub fn set_start_at_login(&self, on: bool) {
        self.start_at_login.set_checked(on);
    }

    /// How many unread notifications the icon's dot stands for.
    pub fn unread(&self) -> u64 {
        self.unread
    }

    /// The shortcut Search shows, as the OS's menus show one, or none while it doesn't work.
    pub fn set_hotkey(&mut self, hotkey: Option<&str>) {
        self.hotkey = hotkey.map(str::to_string);
        self.search.set_text(self.lang.t().tray_search);
        let accelerator = hotkey.and_then(|spec| spec.parse::<Accelerator>().ok());
        let _ = self.search.set_accelerator(accelerator);
    }
}
