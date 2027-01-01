//! The app's own words, in English, Chinese and Japanese, as Folio has them where it has them
//! (frontend/i18n/zh-CN.ts, ja.ts). Which one: the person's Folio language setting
//! (`GET /api/settings`), or the OS's language when that is `system` or not known yet.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    Zh,
    Ja,
}

impl Lang {
    /// Folio's language setting (shared/locale.ts): `en`, `zh-CN`, `ja`; anything else (`system`,
    /// none) is the OS's.
    pub fn resolve(setting: Option<&str>) -> Lang {
        match setting {
            Some("en") => Lang::En,
            Some("zh-CN") => Lang::Zh,
            Some("ja") => Lang::Ja,
            _ => system(),
        }
    }

    /// The language of a BCP 47 tag (`zh-Hans-CN`, `ja-JP`), English for any other.
    #[cfg(any(test, not(windows)))]
    pub fn of_tag(tag: &str) -> Lang {
        let primary = tag.split(['-', '_']).next().unwrap_or("").to_ascii_lowercase();
        match primary.as_str() {
            "zh" => Lang::Zh,
            "ja" => Lang::Ja,
            _ => Lang::En,
        }
    }

    pub fn t(self) -> &'static Strings {
        match self {
            Lang::En => &EN,
            Lang::Zh => &ZH,
            Lang::Ja => &JA,
        }
    }
}

#[cfg(windows)]
fn system() -> Lang {
    use windows_sys::Win32::Globalization::GetUserDefaultUILanguage;
    // The primary language id: LANG_CHINESE (0x04) for zh-CN, zh-TW…, LANG_JAPANESE (0x11).
    match unsafe { GetUserDefaultUILanguage() } & 0x3ff {
        0x04 => Lang::Zh,
        0x11 => Lang::Ja,
        _ => Lang::En,
    }
}

#[cfg(target_os = "macos")]
fn system() -> Lang {
    let languages = objc2_foundation::NSLocale::preferredLanguages();
    languages.firstObject().map(|tag| Lang::of_tag(&tag.to_string())).unwrap_or(Lang::En)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn system() -> Lang {
    std::env::var("LANG").map(|l| Lang::of_tag(&l)).unwrap_or(Lang::En)
}

pub struct Strings {
    pub placeholder: &'static str,
    // The tray or menu bar.
    pub tray_open: &'static str,
    pub tray_new_window: &'static str,
    pub tray_search: &'static str,
    pub tray_notifications: &'static str,
    pub tray_notifications_unread: &'static str,
    pub tray_sign_in: &'static str,
    pub tray_sign_out: &'static str,
    pub tray_signed_in_as: &'static str,
    pub tray_start_at_login: &'static str,
    pub tray_settings: &'static str,
    pub tray_quit: &'static str,
    pub tooltip_unread: &'static str,
    // The list's sections.
    pub section_recent: &'static str,
    pub section_pages: &'static str,
    pub section_spaces: &'static str,
    pub section_comments: &'static str,
    pub section_orgs: &'static str,
    // Folio's places, and rows that aren't search results.
    pub row_home: &'static str,
    pub row_home_sub: &'static str,
    pub row_favorites: &'static str,
    pub row_favorites_sub: &'static str,
    pub row_notifications: &'static str,
    pub row_notifications_sub: &'static str,
    pub row_notifications_unread: &'static str,
    pub row_ask_page: &'static str,
    pub row_ask_page_sub: &'static str,
    pub row_sign_in: &'static str,
    pub row_sign_in_sub: &'static str,
    pub row_sign_in_again: &'static str,
    pub row_sign_in_again_sub: &'static str,
    pub row_connect: &'static str,
    pub row_connect_sub: &'static str,
    pub row_retry: &'static str,
    // What the empty part of the list says.
    pub empty_nothing_found: &'static str,
    pub empty_nothing_found_hint: &'static str,
    pub empty_offline: &'static str,
    pub empty_offline_hint: &'static str,
    pub empty_signed_out: &'static str,
    pub empty_signed_out_hint: &'static str,
    pub empty_unconnected: &'static str,
    pub empty_unconnected_hint: &'static str,
    pub searching: &'static str,
    // What Enter does.
    pub act_open: &'static str,
    pub act_open_in_browser: &'static str,
    /// The footer's word for Shift+Enter.
    pub act_new_window: &'static str,
    // The box's context menu.
    pub menu_open: &'static str,
    pub menu_open_new_window: &'static str,
    pub menu_open_in_browser: &'static str,
    pub menu_copy_link: &'static str,
    pub link_copied: &'static str,
    pub act_sign_in: &'static str,
    pub act_connect: &'static str,
    pub act_retry: &'static str,
    // Ask AI.
    pub act_ask: &'static str,
    pub row_ask: &'static str,
    pub row_ask_sub: &'static str,
    pub row_ask_signed_out_sub: &'static str,
    pub ask_placeholder: &'static str,
    pub ask_thinking: &'static str,
    pub ask_searching: &'static str,
    pub ask_using_tools: &'static str,
    pub ask_writing: &'static str,
    pub ask_stopped: &'static str,
    pub ask_send: &'static str,
    pub ask_stop: &'static str,
    pub ask_back: &'static str,
    pub ask_signed_out: &'static str,
    pub ask_no_model: &'static str,
    pub ask_connect_model: &'static str,
    pub ask_failed: &'static str,
    pub ask_try_again: &'static str,
    /// The finished steps' summary, as Folio's Ask AI words it (frontend/assistant/activity.ts).
    pub ask_steps_done: &'static str,
    pub ask_step_one: &'static str,
    pub ask_steps: &'static str,
    pub ask_steps_failed: &'static str,
    /// Tool calls, as Folio's Ask AI labels them (frontend/assistant/folioTools.ts), in its order.
    pub ask_tools: [(&'static str, &'static str); 9],
    // The shortcut.
    pub shortcut_taken: &'static str,
    pub shortcut_invalid: &'static str,
    // OS notifications, as Folio words its push alerts (backend/notifications/format.ts).
    pub note_mention: &'static str,
    pub note_comment: &'static str,
    pub note_reply: &'static str,
    pub note_share: &'static str,
    pub note_granted: &'static str,
    pub note_someone: &'static str,
    pub note_a_document: &'static str,
}

/// `{n}` in `text` replaced by `value`.
pub fn fill(text: &str, value: impl std::fmt::Display) -> String {
    text.replace("{n}", &value.to_string())
}

/// Each `{name}` in `text` replaced by its value.
pub fn fill_with(text: &str, values: &[(&str, &str)]) -> String {
    values.iter().fold(text.to_string(), |text, (name, value)| text.replace(&format!("{{{name}}}"), value))
}

static EN: Strings = Strings {
    placeholder: "Search documents, spaces and comments…",
    tray_open: "Open Folio",
    tray_new_window: "New Window",
    tray_search: "Search…",
    tray_notifications: "Notifications",
    tray_notifications_unread: "Notifications ({n} unread)",
    tray_sign_in: "Sign in…",
    tray_sign_out: "Sign out",
    tray_signed_in_as: "Signed in as {n}",
    tray_start_at_login: "Start at login",
    tray_settings: "Settings…",
    tray_quit: "Quit Folio",
    tooltip_unread: "Folio · {n} unread",
    section_recent: "Recent",
    section_pages: "Pages",
    section_spaces: "Spaces",
    section_comments: "Comments",
    section_orgs: "Organizations",
    row_home: "Home",
    row_home_sub: "Your recent, favorite and shared documents",
    row_favorites: "Favorites",
    row_favorites_sub: "The documents you starred",
    row_notifications: "Notifications",
    row_notifications_sub: "Mentions, comments and shares",
    row_notifications_unread: "{n} unread",
    row_ask_page: "Ask AI",
    row_ask_page_sub: "Ask about your documents, with your conversations",
    row_sign_in: "Sign in to Folio",
    row_sign_in_sub: "To search everything you can see, and to ask AI",
    row_sign_in_again: "Sign in again",
    row_sign_in_again_sub: "Your sign-in on this computer has ended; until then, search finds public pages only",
    row_connect: "Connect to Folio",
    row_connect_sub: "Enter your Folio server's address in the app window",
    row_retry: "Try again",
    empty_nothing_found: "Nothing matches “{n}”",
    empty_nothing_found_hint: "Try fewer or different words, in any language.",
    empty_offline: "Can't reach Folio",
    empty_offline_hint: "Check your network, then try again.",
    empty_signed_out: "Signed out, it finds public pages only",
    empty_signed_out_hint: "Sign in to search all you can see, and to find what you opened here under Recent.",
    empty_unconnected: "Not connected to a Folio yet",
    empty_unconnected_hint: "Connect in the app window, with your Folio server's address.",
    searching: "Searching…",
    act_open: "Open",
    act_open_in_browser: "Open in browser",
    act_new_window: "New window",
    menu_open: "Open",
    menu_open_new_window: "Open in New Window",
    menu_open_in_browser: "Open in Browser",
    menu_copy_link: "Copy Link",
    link_copied: "Link copied",
    act_sign_in: "Sign in",
    act_connect: "Connect",
    act_retry: "Try again",
    act_ask: "Ask AI",
    row_ask: "Ask AI: “{n}”",
    row_ask_sub: "Answers from your documents, spaces and comments",
    row_ask_signed_out_sub: "Sign in to ask",
    ask_placeholder: "Ask a follow-up…",
    ask_thinking: "Thinking…",
    ask_searching: "Searching…",
    ask_using_tools: "Working…",
    ask_writing: "Writing…",
    ask_stopped: "Stopped.",
    ask_send: "Send",
    ask_stop: "Stop",
    ask_back: "Back",
    ask_signed_out: "Sign in to Folio to ask AI.",
    ask_no_model: "Ask AI needs a model. Connect one in Ask AI, in Folio.",
    ask_connect_model: "Connect a model",
    ask_failed: "The answer stopped: {n}",
    ask_try_again: "Try again",
    ask_steps_done: "Read workspace",
    ask_step_one: "1 step",
    ask_steps: "{n} steps",
    ask_steps_failed: "some steps failed",
    ask_tools: [
        ("search_documents", "Search workspace"),
        ("list_documents", "List documents"),
        ("read_document", "Read document"),
        ("list_document_comments", "List comments"),
        ("list_spaces", "List spaces"),
        ("get_space_tree", "List space pages"),
        ("list_document_versions", "List versions"),
        ("get_document_version", "Read version"),
        ("diff_document_versions", "Diff versions"),
    ],
    shortcut_taken: "The shortcut {n} is taken by another app: choose another in Folio's Settings.",
    shortcut_invalid: "“{n}” isn't a shortcut: choose one in Folio's Settings.",
    note_mention: "{actor} mentioned you in “{doc}”",
    note_comment: "{actor} commented on “{doc}”",
    note_reply: "{actor} replied in “{doc}”",
    note_share: "{actor} shared “{doc}” with you",
    note_granted: "Granted {n} access.",
    note_someone: "Someone",
    note_a_document: "a document",
};

static ZH: Strings = Strings {
    placeholder: "搜索文档、空间和评论…",
    tray_open: "打开 Folio",
    tray_new_window: "新建窗口",
    tray_search: "搜索…",
    tray_notifications: "通知",
    tray_notifications_unread: "通知（{n} 条未读）",
    tray_sign_in: "登录…",
    tray_sign_out: "退出登录",
    tray_signed_in_as: "当前登录身份：{n}",
    tray_start_at_login: "登录时启动",
    tray_settings: "设置…",
    tray_quit: "退出 Folio",
    tooltip_unread: "Folio · {n} 条未读",
    section_recent: "最近访问",
    section_pages: "页面",
    section_spaces: "空间",
    section_comments: "评论",
    section_orgs: "组织",
    row_home: "首页",
    row_home_sub: "你最近访问、收藏和共享的文档",
    row_favorites: "收藏",
    row_favorites_sub: "你收藏的文档",
    row_notifications: "通知",
    row_notifications_sub: "提及、评论和共享",
    row_notifications_unread: "{n} 条未读",
    row_ask_page: "问 AI",
    row_ask_page_sub: "询问文档内容，并查看你的对话",
    row_sign_in: "登录 Folio",
    row_sign_in_sub: "登录后可搜索你能看到的全部内容，并可以问 AI",
    row_sign_in_again: "重新登录",
    row_sign_in_again_sub: "这台电脑上的登录已失效；重新登录之前，搜索只显示公开页面",
    row_connect: "连接到 Folio",
    row_connect_sub: "在应用窗口中输入你的 Folio 服务器地址",
    row_retry: "重试",
    empty_nothing_found: "没有匹配“{n}”的内容",
    empty_nothing_found_hint: "换个说法或少输几个词试试，用哪种语言都可以。",
    empty_offline: "无法连接 Folio",
    empty_offline_hint: "请检查网络，然后重试。",
    empty_signed_out: "未登录时只能搜到公开页面",
    empty_signed_out_hint: "登录后可搜索你能看到的全部内容，从这里打开过的内容也会出现在“最近访问”中。",
    empty_unconnected: "尚未连接到 Folio",
    empty_unconnected_hint: "在应用窗口中输入 Folio 服务器地址即可连接。",
    searching: "正在搜索…",
    act_open: "打开",
    act_open_in_browser: "在浏览器中打开",
    act_new_window: "新窗口",
    menu_open: "打开",
    menu_open_new_window: "在新窗口中打开",
    menu_open_in_browser: "在浏览器中打开",
    menu_copy_link: "复制链接",
    link_copied: "已复制链接",
    act_sign_in: "登录",
    act_connect: "连接",
    act_retry: "重试",
    act_ask: "问 AI",
    row_ask: "问 AI：“{n}”",
    row_ask_sub: "从你的文档、空间和评论中寻找答案",
    row_ask_signed_out_sub: "登录后即可提问",
    ask_placeholder: "继续追问…",
    ask_thinking: "思考中…",
    ask_searching: "正在搜索…",
    ask_using_tools: "处理中…",
    ask_writing: "正在回答…",
    ask_stopped: "已停止。",
    ask_send: "发送",
    ask_stop: "停止",
    ask_back: "返回",
    ask_signed_out: "登录 Folio 后即可问 AI。",
    ask_no_model: "问 AI 需要一个模型。请在 Folio 的“问 AI”中连接一个。",
    ask_connect_model: "连接模型",
    ask_failed: "回答中断：{n}",
    ask_try_again: "重试",
    ask_steps_done: "已读取工作区",
    ask_step_one: "1 步",
    ask_steps: "{n} 步",
    ask_steps_failed: "部分步骤失败",
    ask_tools: [
        ("search_documents", "搜索工作区"),
        ("list_documents", "列出文档"),
        ("read_document", "读取文档"),
        ("list_document_comments", "列出评论"),
        ("list_spaces", "列出空间"),
        ("get_space_tree", "列出空间页面"),
        ("list_document_versions", "列出版本"),
        ("get_document_version", "读取版本"),
        ("diff_document_versions", "比较版本"),
    ],
    shortcut_taken: "快捷键 {n} 已被其他应用占用：请在 Folio 的设置中另选一个。",
    shortcut_invalid: "“{n}”不是有效的快捷键：请在 Folio 的设置中选择一个。",
    note_mention: "{actor} 在“{doc}”中提到了你",
    note_comment: "{actor} 评论了“{doc}”",
    note_reply: "{actor} 在“{doc}”中回复了",
    note_share: "{actor} 与你共享了“{doc}”",
    note_granted: "已授予{n}权限。",
    note_someone: "有人",
    note_a_document: "一篇文档",
};

static JA: Strings = Strings {
    placeholder: "ドキュメント、スペース、コメントを検索…",
    tray_open: "Folio を開く",
    tray_new_window: "新規ウインドウ",
    tray_search: "検索…",
    tray_notifications: "通知",
    tray_notifications_unread: "通知（未読 {n} 件）",
    tray_sign_in: "ログイン…",
    tray_sign_out: "ログアウト",
    tray_signed_in_as: "ログイン中：{n}",
    tray_start_at_login: "ログイン時に起動",
    tray_settings: "設定…",
    tray_quit: "Folio を終了",
    tooltip_unread: "Folio · 未読 {n} 件",
    section_recent: "最近使った項目",
    section_pages: "ページ",
    section_spaces: "スペース",
    section_comments: "コメント",
    section_orgs: "組織",
    row_home: "ホーム",
    row_home_sub: "最近使ったドキュメント、お気に入り、共有された項目",
    row_favorites: "お気に入り",
    row_favorites_sub: "お気に入りに追加したドキュメント",
    row_notifications: "通知",
    row_notifications_sub: "メンション、コメント、共有",
    row_notifications_unread: "未読 {n} 件",
    row_ask_page: "AI に質問",
    row_ask_page_sub: "ドキュメントについて質問し、会話を振り返ります",
    row_sign_in: "Folio にログイン",
    row_sign_in_sub: "閲覧できるすべてを検索し、AI に質問できます",
    row_sign_in_again: "もう一度ログイン",
    row_sign_in_again_sub: "このコンピューターでのログインは終了しました。ログインし直すまで、公開ページだけが検索されます",
    row_connect: "Folio に接続",
    row_connect_sub: "アプリのウィンドウで Folio サーバーのアドレスを入力します",
    row_retry: "もう一度試す",
    empty_nothing_found: "「{n}」に一致するものはありません",
    empty_nothing_found_hint: "言葉を減らすか、別の言葉で試してください。どの言語でも検索できます。",
    empty_offline: "Folio に接続できません",
    empty_offline_hint: "ネットワークを確認してから、もう一度お試しください。",
    empty_signed_out: "ログインしていないため、公開ページだけが見つかります",
    empty_signed_out_hint: "ログインすると閲覧できるすべてを検索でき、ここで開いたものが「最近使った項目」に表示されます。",
    empty_unconnected: "まだ Folio に接続していません",
    empty_unconnected_hint: "アプリのウィンドウで Folio サーバーのアドレスを入力して接続します。",
    searching: "検索中…",
    act_open: "開く",
    act_open_in_browser: "ブラウザーで開く",
    act_new_window: "新規ウインドウ",
    menu_open: "開く",
    menu_open_new_window: "新しいウインドウで開く",
    menu_open_in_browser: "ブラウザーで開く",
    menu_copy_link: "リンクをコピー",
    link_copied: "リンクをコピーしました",
    act_sign_in: "ログイン",
    act_connect: "接続",
    act_retry: "もう一度試す",
    act_ask: "AI に質問",
    row_ask: "AI に質問：「{n}」",
    row_ask_sub: "ドキュメント、スペース、コメントから答えます",
    row_ask_signed_out_sub: "ログインすると質問できます",
    ask_placeholder: "続けて質問…",
    ask_thinking: "考え中…",
    ask_searching: "検索中…",
    ask_using_tools: "処理中…",
    ask_writing: "回答中…",
    ask_stopped: "停止しました。",
    ask_send: "送信",
    ask_stop: "停止",
    ask_back: "戻る",
    ask_signed_out: "AI に質問するには Folio にログインしてください。",
    ask_no_model: "AI に質問するにはモデルが必要です。Folio の「AI に質問」でモデルに接続してください。",
    ask_connect_model: "モデルに接続",
    ask_failed: "回答が中断されました：{n}",
    ask_try_again: "もう一度試す",
    ask_steps_done: "ワークスペースを読み込みました",
    ask_step_one: "1 ステップ",
    ask_steps: "{n} ステップ",
    ask_steps_failed: "一部のステップが失敗しました",
    ask_tools: [
        ("search_documents", "ワークスペースを検索"),
        ("list_documents", "ドキュメント一覧"),
        ("read_document", "ドキュメントを読む"),
        ("list_document_comments", "コメント一覧"),
        ("list_spaces", "スペース一覧"),
        ("get_space_tree", "スペース内のページ一覧"),
        ("list_document_versions", "版の一覧"),
        ("get_document_version", "版を読む"),
        ("diff_document_versions", "版を比較"),
    ],
    shortcut_taken: "ショートカット {n} は他のアプリが使用しています。Folio の設定で別のものを選んでください。",
    shortcut_invalid: "「{n}」はショートカットとして使えません。Folio の設定で選んでください。",
    note_mention: "{actor} さんが「{doc}」であなたをメンションしました",
    note_comment: "{actor} さんが「{doc}」にコメントしました",
    note_reply: "{actor} さんが「{doc}」で返信しました",
    note_share: "{actor} さんが「{doc}」をあなたと共有しました",
    note_granted: "{n} の権限が付与されました。",
    note_someone: "誰か",
    note_a_document: "ドキュメント",
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folios_setting_picks_the_language_and_system_follows_the_os() {
        assert_eq!(Lang::resolve(Some("zh-CN")), Lang::Zh);
        assert_eq!(Lang::resolve(Some("ja")), Lang::Ja);
        assert_eq!(Lang::resolve(Some("en")), Lang::En);
        assert_eq!(Lang::of_tag("zh-Hans-CN"), Lang::Zh);
        assert_eq!(Lang::of_tag("ja_JP.UTF-8"), Lang::Ja);
        assert_eq!(Lang::of_tag("de-DE"), Lang::En);
    }

    #[test]
    fn every_language_names_the_same_tools() {
        for lang in [Lang::En, Lang::Zh, Lang::Ja] {
            let names: Vec<&str> = lang.t().ask_tools.iter().map(|(name, _)| *name).collect();
            assert_eq!(names, EN.ask_tools.iter().map(|(name, _)| *name).collect::<Vec<_>>());
        }
        assert_eq!(fill_with(ZH.note_share, &[("actor", "Ada"), ("doc", "Roadmap")]), "Ada 与你共享了“Roadmap”");
    }
}
