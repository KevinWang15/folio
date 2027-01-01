//! Ask AI in the search box: a conversation with gpui's agent loop (`run_agent_turn`), asking the
//! person's own AI connection (the one Folio keeps for them: ai.rs), as Folio's Ask AI does from
//! the browser, with Folio's prompt and read tools (crate::ask). Tab (or the Ask AI row) asks
//! what's typed; Enter asks a follow-up; Esc stops an answer, then goes back to the results.
//!
//! Answers are Markdown; the documents and spaces an answer links to get a card under it, each
//! opening in the window. The conversation lives as long as the box shows it: it isn't saved with
//! Folio's conversations.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use gpui::components::ai::{
    AgentEvent, AgentLimits, AgentRunConfig, AiActivity, AiImageStore, AiMessage, AiMessagePart, AiMessageStatus, AiRole, ClientTool, ToolCallStatus,
    ai_tokio_handle, build_completion_model, default_providers, run_agent_turn,
};
use gpui::{
    AnyElement, AsyncApp, Context, InteractiveElement, IntoElement, ParentElement, ScrollHandle, SharedString, StatefulInteractiveElement, Styled,
    WeakEntity, div, prelude::FluentBuilder, px,
};
use serde_json::Value;

use super::Search;
use super::view;
use crate::ai::{Ai, Connection, first_listed_model};
use crate::ask::{self, Citation, Found, Kind};
use crate::folio::Folio;
use crate::i18n::fill;
use crate::results::{ASK_PAGE, Glyph, Target};

/// As Folio's Ask AI (frontend/assistant/config.ts ASK_LIMITS).
const MAX_STEPS: usize = 20;
const MAX_TOOL_CALLS: usize = 40;
const MAX_OUTPUT_TOKENS: u32 = 8192;

/// Why a question can't be asked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Problem {
    SignedOut,
    /// No AI connection: the person connects a model in Ask AI, in the window.
    NoModel,
    Failed(String),
}

/// What asking needs, worked out at the first question.
#[derive(Clone)]
struct Setup {
    token: String,
    connection: Connection,
    model: String,
}

pub struct Ask {
    /// The conversation: questions and answers, in turn.
    pub messages: Vec<AiMessage>,
    pub activity: AiActivity,
    pub problem: Option<Problem>,
    pub scroll: ScrollHandle,
    found: Found,
    setup: Option<Setup>,
    pub abort: Option<Arc<AtomicBool>>,
    /// The answers whose steps are open (by message id); a finished answer's are closed.
    open_steps: std::collections::HashSet<String>,
}

impl Ask {
    pub fn running(&self) -> bool {
        self.abort.is_some()
    }

    fn new(found: Found) -> Ask {
        Ask { messages: Vec::new(), activity: AiActivity::Thinking, problem: None, scroll: ScrollHandle::new(), found, setup: None, abort: None, open_steps: Default::default() }
    }
}

/// An agent event into the answer being written, as gpui's own Ask AI folds them.
pub fn apply(message: &mut AiMessage, event: AgentEvent) {
    match event {
        AgentEvent::TextDelta(chunk) => match message.parts.last_mut() {
            Some(AiMessagePart::Text { text }) => text.push_str(&chunk),
            _ => message.parts.push(AiMessagePart::Text { text: chunk }),
        },
        AgentEvent::ReasoningDelta(chunk) => match message.parts.last_mut() {
            Some(AiMessagePart::Reasoning { text }) => text.push_str(&chunk),
            _ => message.parts.push(AiMessagePart::Reasoning { text: chunk }),
        },
        AgentEvent::ToolCallStart { id, name, arguments } => {
            message.parts.push(AiMessagePart::ToolCall { id, name, arguments, result: None, images: Vec::new(), is_error: false, status: ToolCallStatus::Running })
        }
        AgentEvent::ToolCallFinish { id, result, images, is_error } => {
            for part in &mut message.parts {
                if let AiMessagePart::ToolCall { id: call, result: r, images: i, is_error: e, status, .. } = part
                    && *call == id
                {
                    *r = Some(result);
                    *i = images;
                    *e = is_error;
                    *status = if is_error { ToolCallStatus::Error } else { ToolCallStatus::Complete };
                    break;
                }
            }
        }
        AgentEvent::Usage(usage) => message.usage.get_or_insert_with(Default::default).add_assign(usage),
        AgentEvent::Error(error) => message.status = AiMessageStatus::Error { message: error },
        AgentEvent::Done { cancelled } => {
            if message.status == AiMessageStatus::Running {
                message.status = if cancelled { AiMessageStatus::Cancelled } else { AiMessageStatus::Complete };
            }
        }
        AgentEvent::Activity(_) => {}
    }
}

/// What asking needs: the token, the person's AI connection, and the model to ask (the first an
/// OpenAI-compatible API lists when none was chosen). Blocking: run it off the main thread.
fn set_up(folio: &Folio, token: Option<String>, ai: &Ai) -> Result<Setup, Problem> {
    let token = token.ok_or(Problem::SignedOut)?;
    let connection = ai.get().ok_or(Problem::NoModel)?;
    let model = if !connection.model.is_empty() || connection.provider().preset() != "compatible" {
        connection.model.clone()
    } else {
        let bearer = Some(connection.api_key.as_str()).filter(|k| !k.is_empty());
        let listed = folio.get_external(&format!("{}/models", connection.base_url), bearer).map_err(|e| Problem::Failed(e.to_string()))?;
        first_listed_model(&listed).ok_or_else(|| Problem::Failed(format!("{} lists no models", connection.base_url)))?
    };
    Ok(Setup { token, connection, model })
}

/// Folio's read tools, each run with the desktop token off the agent's threads (they block on
/// the server).
fn client_tools(folio: &Folio, token: &str, found: &Found) -> Vec<ClientTool> {
    ask::spec()
        .tools
        .iter()
        .map(|spec| {
            let (folio, token, found, name) = (folio.clone(), token.to_string(), found.clone(), spec.name.clone());
            // The JSON Schema keyword some providers refuse in a tool's parameters.
            let mut schema = spec.input_schema.clone();
            if let Some(object) = schema.as_object_mut() {
                object.remove("$schema");
            }
            ClientTool::async_fn(spec.name.clone(), spec.description.clone(), schema, move |args: Value| {
                let (folio, token, found, name) = (folio.clone(), token.clone(), found.clone(), name.clone());
                async move {
                    ai_tokio_handle()
                        .spawn_blocking(move || ask::run_tool(&folio, &token, &name, &args, &found))
                        .await
                        .map_err(|e| anyhow::anyhow!("{e}"))?
                        .map_err(|e| anyhow::anyhow!(e))
                }
            })
        })
        .collect()
}

/// The agent's turn for `history`, with Folio's prompt and tools.
fn run_config(setup: &Setup, folio: &Folio, found: &Found, history: Vec<AiMessage>, abort: Arc<AtomicBool>) -> anyhow::Result<AgentRunConfig> {
    let preset_id = setup.connection.provider().preset();
    let preset = default_providers().into_iter().find(|p| p.id.as_ref() == preset_id).ok_or_else(|| anyhow::anyhow!("gpui has no {preset_id} provider"))?;
    let model = build_completion_model(&preset, &setup.connection.values(&setup.model))?;
    Ok(AgentRunConfig {
        model,
        system_prompt: ask::spec().system_prompt.clone(),
        history,
        mcp_servers: Vec::new(),
        client_tools: client_tools(folio, &setup.token, found),
        workspace: None,
        script_runner: None,
        image_store: AiImageStore::in_memory(),
        accepts_images: false,
        limits: AgentLimits { max_steps: MAX_STEPS, max_tool_calls: Some(MAX_TOOL_CALLS), max_output_tokens: Some(MAX_OUTPUT_TOKENS), ..AgentLimits::default() },
        abort,
    })
}

impl Search {
    /// Asks `question`: the first in a new conversation, or a follow-up.
    pub(super) fn ask(&mut self, question: String, cx: &mut Context<Self>) {
        let question = question.trim().to_string();
        if question.is_empty() || self.ask.as_ref().is_some_and(Ask::running) {
            return;
        }
        if self.ask.is_none() {
            self.ask = Some(Ask::new(Found::default()));
            let placeholder = self.lang.t().ask_placeholder;
            self.input.update(cx, |input, cx| input.set_placeholder(placeholder, cx));
        }
        self.input.update(cx, |input, cx| input.clear(cx));
        self.query.clear();
        let abort = Arc::new(AtomicBool::new(false));
        let Some(session) = self.ask.as_mut() else { return };
        session.messages.push(AiMessage::user(question, Vec::new()));
        let history = session.messages.clone();
        session.messages.push(AiMessage::assistant_running());
        session.activity = AiActivity::Thinking;
        session.problem = None;
        session.abort = Some(abort.clone());
        session.scroll.scroll_to_bottom();
        let (setup, found) = (session.setup.clone(), session.found.clone());
        let (folio, token, ai) = (self.folio.clone(), self.account.token(), self.ai.clone());
        cx.notify();
        self.paint_soon(cx);

        cx.spawn(async move |this, cx: &mut AsyncApp| {
            let setup = match setup {
                Some(setup) => Ok(setup),
                None => {
                    let folio = folio.clone();
                    cx.background_executor().spawn(async move { set_up(&folio, token, &ai) }).await
                }
            };
            let setup = match setup {
                Ok(setup) => setup,
                Err(problem) => {
                    this.update(cx, |this, cx| this.ask_stopped(Some(problem), cx)).ok();
                    return;
                }
            };
            this.update(cx, |this, _| {
                if let Some(session) = this.ask.as_mut() {
                    session.setup = Some(setup.clone());
                }
            })
            .ok();
            let config = match run_config(&setup, &folio, &found, history, abort.clone()) {
                Ok(config) => config,
                Err(e) => {
                    this.update(cx, |this, cx| this.ask_stopped(Some(Problem::Failed(format!("{e:#}"))), cx)).ok();
                    return;
                }
            };
            let (tx, rx) = async_channel::unbounded::<AgentEvent>();
            let turn = cx.background_executor().spawn(async move { run_agent_turn(config, tx).await });
            while let Ok(event) = rx.recv().await {
                if this.update(cx, |this, cx| this.ask_event(event, cx)).is_err() {
                    abort.store(true, Ordering::Relaxed);
                    break;
                }
            }
            turn.await;
        })
        .detach();
    }

    fn ask_event(&mut self, event: AgentEvent, cx: &mut Context<Self>) {
        let Some(session) = self.ask.as_mut() else { return };
        match &event {
            AgentEvent::Activity(activity) => session.activity = activity.clone(),
            AgentEvent::TextDelta(_) => session.activity = AiActivity::Writing,
            _ => {}
        }
        let done = matches!(event, AgentEvent::Done { .. });
        if let Some(answer) = session.messages.last_mut() {
            apply(answer, event);
        }
        if done {
            session.abort = None;
            session.activity = AiActivity::Idle;
        }
        session.scroll.scroll_to_bottom();
        cx.notify();
        self.paint_soon(cx);
    }

    /// The answer couldn't start: why, in its place.
    fn ask_stopped(&mut self, problem: Option<Problem>, cx: &mut Context<Self>) {
        let Some(session) = self.ask.as_mut() else { return };
        session.abort = None;
        session.activity = AiActivity::Idle;
        session.problem = problem;
        // The question stays, for Try again; its empty answer goes.
        if session.messages.last().is_some_and(|m| m.parts.is_empty()) {
            session.messages.pop();
        }
        cx.notify();
        self.paint_soon(cx);
    }

    /// Esc: stops an answer; otherwise clears a follow-up being typed; otherwise leaves Ask AI
    /// for the results of the first question.
    pub(super) fn ask_escape(&mut self, cx: &mut Context<Self>) {
        let Some(session) = self.ask.as_ref() else { return };
        if let Some(abort) = &session.abort {
            abort.store(true, Ordering::Relaxed);
            return;
        }
        if !self.query.is_empty() {
            self.input.update(cx, |input, cx| input.clear(cx));
            return;
        }
        let first = session.messages.iter().find_map(|m| (m.role == AiRole::User).then(|| m.plain_text()));
        self.leave_ask(cx);
        if let Some(first) = first {
            self.input.update(cx, |input, cx| input.set_value(first, cx));
        }
    }

    pub(super) fn leave_ask(&mut self, cx: &mut Context<Self>) {
        if let Some(abort) = self.ask.take().and_then(|s| s.abort) {
            abort.store(true, Ordering::Relaxed);
        }
        let placeholder = self.lang.t().placeholder;
        self.input.update(cx, |input, cx| input.set_placeholder(placeholder, cx));
        cx.notify();
    }

    /// Asks the last question again (after it couldn't be answered).
    pub(super) fn ask_again(&mut self, cx: &mut Context<Self>) {
        let Some(session) = self.ask.as_mut() else { return };
        let Some(at) = session.messages.iter().rposition(|m| m.role == AiRole::User) else { return };
        let question = session.messages[at].plain_text();
        session.messages.truncate(at);
        session.setup = None;
        self.ask(question, cx);
    }

    /// A link in an answer: Folio's pages in the window, the web in the browser, anything else
    /// nowhere (as Folio's answers treat links: frontend/assistant/links.ts).
    pub(super) fn open_link(&mut self, url: &str, cx: &mut Context<Self>) {
        let target = match crate::results::page_of(&self.folio.base(), url) {
            Some(path) => Target::Page(path),
            None if url.starts_with("https://") || url.starts_with("http://") => Target::External(url.to_string()),
            None => return,
        };
        self.open_target(target, cx);
    }
}

// --- Cards ----------------------------------------------------------------------------------------

/// What a card shows.
struct Shown {
    glyph: Glyph,
    title: String,
    why: Option<String>,
    target: Target,
}

/// A cited document or space, as the tools found it (or as the link named it).
fn shown(citation: &Citation, found: &Found) -> Shown {
    let item = found.get(&citation.id);
    let title = item.as_ref().map(|i| i.title.clone()).filter(|t| !t.is_empty()).unwrap_or_else(|| citation.text.clone());
    let (glyph, why) = match citation.kind {
        Kind::Document => (Glyph::Document, item.and_then(|i| i.space)),
        Kind::Space => (Glyph::Space, None),
    };
    Shown { glyph, title, why, target: Target::Page(citation.path.clone()) }
}

/// A card: a click opens what it shows, a right-click the box's menu for it (menu.rs).
fn card_element(id: SharedString, shown: Shown, search: WeakEntity<Search>, base: &str, p: &view::Palette) -> AnyElement {
    let Shown { glyph, title, why, target } = shown;
    let hover = p.selected;
    let about = super::menu::About::target(&target, glyph.clone(), base);
    let menu_search = search.clone();
    div()
        .id(id)
        .w_full()
        .px(px(12.))
        .py(px(9.))
        .flex()
        .items_center()
        .gap(px(12.))
        .rounded(px(10.))
        .border_1()
        .border_color(p.divider)
        .bg(p.pill)
        .cursor_pointer()
        .hover(move |s| s.bg(hover))
        .on_click(move |_, _, cx| {
            let target = target.clone();
            search.update(cx, |search, cx| search.open_target(target, cx)).ok();
        })
        .on_mouse_down(gpui::MouseButton::Right, move |ev, _, cx| {
            if let Some(about) = about.clone() {
                menu_search.update(cx, |search, cx| search.open_menu(ev.position, about, cx)).ok();
            }
        })
        .child(view::tile(&glyph, 30., p))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(div().text_size(px(13.5)).font_weight(gpui::FontWeight::SEMIBOLD).text_color(p.text).truncate().child(title))
                .when_some(why, |d, why| d.child(div().text_size(px(12.5)).text_color(p.muted).truncate().child(why))),
        )
        .child(view::glyph("chevronRight", 16., p.subtle))
        .into_any_element()
}

// --- Drawing the conversation -------------------------------------------------------------------

impl Search {
    /// What a tool call did, in a line, in Folio's words for it: "Search workspace · roadmap".
    fn tool_line(&self, name: &str, arguments: &Value) -> String {
        let said = self.lang.t().ask_tools.iter().find(|(tool, _)| *tool == name).map(|(_, said)| said.to_string()).unwrap_or_else(|| gpui::components::ai::friendly_tool_label(name));
        match arguments.get("query").or(arguments.get("section")).and_then(Value::as_str) {
            Some(q) if !q.trim().is_empty() => format!("{said} · {}", q.trim()),
            _ => said,
        }
    }

    /// An answer's steps (its tool calls), quieter and smaller than the answer: each as it runs,
    /// then, once the answer is written, a line that says what they did and opens to list them, as
    /// Folio's Ask AI does.
    fn steps(&self, message: &AiMessage, running: bool, session: &Ask, p: &view::Palette, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let t = self.lang.t();
        let calls: Vec<(&String, &Value, &ToolCallStatus)> = message
            .parts
            .iter()
            .filter_map(|part| match part {
                AiMessagePart::ToolCall { name, arguments, status, .. } => Some((name, arguments, status)),
                _ => None,
            })
            .collect();
        if calls.is_empty() {
            return Vec::new();
        }
        let id = message.id.to_string();
        let open = running || session.open_steps.contains(&id);
        let mut items = Vec::new();
        if !running {
            let failed = calls.iter().any(|(_, _, status)| matches!(status, ToolCallStatus::Error | ToolCallStatus::Interrupted));
            let count = if calls.len() == 1 { t.ask_step_one.to_string() } else { fill(t.ask_steps, calls.len()) };
            let said = if failed { format!("{}; {}", t.ask_steps_done, t.ask_steps_failed) } else { t.ask_steps_done.to_string() };
            let toggled = id.clone();
            items.push(
                div()
                    .id(SharedString::from(format!("steps-{id}")))
                    .mt(px(6.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(p.faint)
                    .cursor_pointer()
                    .hover(|s| s.text_color(p.muted))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(session) = this.ask.as_mut()
                            && !session.open_steps.remove(&toggled)
                        {
                            session.open_steps.insert(toggled.clone());
                        }
                        cx.notify();
                    }))
                    .child(view::glyph("check", 12., p.faint))
                    .child(div().truncate().child(format!("{said} · {count}")))
                    .child(view::glyph("chevronRight", 12., p.faint).when(open, |g| g.with_transformation(gpui::Transformation::rotate(gpui::radians(std::f32::consts::FRAC_PI_2)))))
                    .into_any_element(),
            );
        }
        if open {
            for (name, arguments, status) in calls {
                let icon = match status {
                    ToolCallStatus::Running => gpui::icons::Icon::new(gpui::icons::LucideIcon::LoaderCircle).size(px(12.)).color(p.accent).spin().into_any_element(),
                    ToolCallStatus::Error | ToolCallStatus::Interrupted => view::glyph("close", 12., p.faint).into_any_element(),
                    ToolCallStatus::Complete => view::glyph("check", 12., p.faint).into_any_element(),
                };
                items.push(
                    div()
                        .mt(px(4.))
                        .when(!running, |d| d.pl(px(18.)))
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .text_size(px(12.))
                        .text_color(p.faint)
                        .child(icon)
                        .child(div().truncate().child(self.tool_line(name, arguments)))
                        .into_any_element(),
                );
            }
        }
        items
    }

    fn activity_label(&self, activity: &AiActivity) -> &'static str {
        let t = self.lang.t();
        match activity {
            AiActivity::SearchingTools => t.ask_searching,
            AiActivity::UsingTools => t.ask_using_tools,
            AiActivity::Writing => t.ask_writing,
            _ => t.ask_thinking,
        }
    }

    fn notice(&self, text: String, action: Option<(&'static str, Target)>, p: &view::Palette, cx: &mut Context<Self>) -> AnyElement {
        let p = *p;
        div()
            .mt(px(10.))
            .px(px(14.))
            .py(px(10.))
            .flex()
            .items_center()
            .gap(px(12.))
            .rounded(px(10.))
            .bg(p.accent_soft)
            .child(view::glyph("alert", 16., p.accent_text))
            .child(div().flex_1().min_w_0().text_size(px(13.)).text_color(p.text).child(text))
            .when_some(action, |d, (label, target)| {
                d.child(
                    div()
                        .id("ask-notice-action")
                        .flex_none()
                        .px(px(10.))
                        .py(px(5.))
                        .rounded(px(7.))
                        .bg(p.key)
                        .border_1()
                        .border_color(p.key_edge)
                        .cursor_pointer()
                        .text_size(px(12.5))
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .text_color(p.text)
                        .child(label)
                        .on_click(cx.listener(move |this, _, _, cx| match target.clone() {
                            Target::Retry => this.ask_again(cx),
                            target => this.open_target(target, cx),
                        })),
                )
            })
            .into_any_element()
    }

    /// The conversation, in the list's place.
    pub(super) fn ask_body(&self, height: f32, p: &view::Palette, cx: &mut Context<Self>) -> AnyElement {
        let Some(session) = self.ask.as_ref() else { return div().into_any_element() };
        let t = self.lang.t();
        let weak = cx.weak_entity();
        let base = self.folio.base();
        let mut items: Vec<AnyElement> = Vec::new();
        let last = session.messages.len().saturating_sub(1);
        for (i, message) in session.messages.iter().enumerate() {
            if message.role == AiRole::User {
                items.push(
                    div()
                        .mt(px(if i == 0 { 6. } else { 18. }))
                        .text_size(px(15.))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .text_color(p.text)
                        .child(message.plain_text())
                        .into_any_element(),
                );
                continue;
            }
            let running = message.status == AiMessageStatus::Running;
            items.extend(self.steps(message, running, session, p, cx));
            let written = message.plain_text();
            // Once written, a list of links to the pages its cards show gives way to the cards.
            let text = if running { written.clone() } else { ask::without_cited_lists(&written, &base) };
            if !text.trim().is_empty() {
                let open = weak.clone();
                items.push(
                    div()
                        .mt(px(8.))
                        .text_size(px(14.))
                        .text_color(p.text)
                        .child(gpui::components::ai::Markdown::new(SharedString::from(format!("answer-{}", message.id)), text.clone()).streaming(running).on_open_link(move |url, _, cx| {
                            open.update(cx, |search, cx| search.open_link(url, cx)).ok();
                        }))
                        .into_any_element(),
                );
                // What it cites, once it's written.
                if !running {
                    let cards: Vec<AnyElement> = ask::citations(&written, &base)
                        .iter()
                        .take(6)
                        .map(|c| card_element(SharedString::from(format!("card-{}-{}", message.id, c.id)), shown(c, &session.found), weak.clone(), &base, p))
                        .collect();
                    if !cards.is_empty() {
                        items.push(div().mt(px(10.)).flex().flex_col().gap(px(6.)).children(cards).into_any_element());
                    }
                }
            } else if running && i == last {
                items.push(
                    div()
                        .mt(px(8.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .text_size(px(13.))
                        .text_color(p.muted)
                        .child(gpui::icons::Icon::new(gpui::icons::LucideIcon::Sparkles).size(px(14.)).color(p.accent_text).pulse())
                        .child(self.activity_label(&session.activity))
                        .into_any_element(),
                );
            }
            match &message.status {
                AiMessageStatus::Cancelled => items.push(div().mt(px(6.)).text_size(px(12.5)).text_color(p.subtle).child(t.ask_stopped).into_any_element()),
                AiMessageStatus::Error { message: error } if i == last => items.push(self.notice(fill(t.ask_failed, error), Some((t.ask_try_again, Target::Retry)), p, cx)),
                _ => {}
            }
        }
        if let Some(problem) = &session.problem {
            let (text, action) = match problem {
                Problem::SignedOut => (t.ask_signed_out.to_string(), Some((t.act_sign_in, Target::SignIn))),
                Problem::NoModel => (t.ask_no_model.to_string(), Some((t.ask_connect_model, Target::Page(ASK_PAGE.into())))),
                Problem::Failed(e) => (fill(t.ask_failed, e), Some((t.ask_try_again, Target::Retry))),
            };
            items.push(self.notice(text, action, p, cx));
        }
        div()
            .id("ask-conversation")
            .h(px(height))
            .flex_none()
            .px(px(20.))
            .pb(px(10.))
            .flex()
            .flex_col()
            .overflow_y_scroll()
            .track_scroll(&session.scroll)
            .children(items)
            .into_any_element()
    }

    /// The footer while asking: what's happening, and what the keys do.
    pub(super) fn ask_footer(&self, p: &view::Palette) -> AnyElement {
        let Some(session) = self.ask.as_ref() else { return div().into_any_element() };
        let t = self.lang.t();
        let esc = || div().child("Esc").into_any_element();
        let status: AnyElement = if session.running() {
            div()
                .flex()
                .items_center()
                .gap(px(7.))
                .text_color(p.muted)
                .child(gpui::icons::Icon::new(gpui::icons::LucideIcon::LoaderCircle).size(px(13.)).color(p.accent).spin())
                .child(self.activity_label(&session.activity))
                .into_any_element()
        } else {
            div()
                .flex()
                .items_center()
                .gap(px(7.))
                .text_color(p.subtle)
                .child(view::glyph("sparkles", 14., p.accent_text))
                .child(t.act_ask)
                .into_any_element()
        };
        div()
            .h(px(super::FOOTER_HEIGHT))
            .flex_none()
            .px(px(16.))
            .border_t_1()
            .border_color(p.divider)
            .flex()
            .items_center()
            .gap(px(14.))
            .child(div().flex_1().min_w_0().text_size(px(12.5)).font_weight(gpui::FontWeight::MEDIUM).child(status))
            .map(|d| {
                if session.running() {
                    d.child(view::action_hint(t.ask_stop, vec![esc()], true, p))
                } else {
                    d.child(view::action_hint(t.ask_send, vec![view::enter_key(p)], true, p))
                        .child(div().w(px(1.)).h(px(16.)).bg(p.divider))
                        .child(view::action_hint(t.ask_back, vec![esc()], false, p))
                }
            })
            .into_any_element()
    }
}

/// For `--capture`: a conversation to draw, as if it had been asked.
#[cfg(captures)]
impl Search {
    pub(super) fn stage_ask(
        &mut self,
        messages: Vec<AiMessage>,
        found: Vec<(String, crate::ask::Item)>,
        running: Option<AiActivity>,
        problem: Option<Problem>,
        open_steps: Vec<String>,
        cx: &mut Context<Self>,
    ) {
        let cards = Found::default();
        for (id, item) in found {
            cards.put(&id, item);
        }
        let mut session = Ask::new(cards);
        session.messages = messages;
        session.activity = running.clone().unwrap_or_default();
        session.problem = problem;
        session.abort = running.map(|_| Arc::new(AtomicBool::new(false)));
        session.open_steps = open_steps.into_iter().collect();
        self.ask = Some(session);
        let placeholder = self.lang.t().ask_placeholder;
        self.input.update(cx, |input, cx| input.set_placeholder(placeholder, cx));
    }

    pub(super) fn set_dark(&mut self, dark: bool) {
        self.dark = dark;
        self.dark_cell.set(dark);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::components::ai::AiTokenUsage;

    #[test]
    fn events_fold_into_the_answer_as_gpui_folds_them() {
        let mut answer = AiMessage::assistant_running();
        apply(&mut answer, AgentEvent::ToolCallStart { id: "1".into(), name: "search_documents".into(), arguments: serde_json::json!({ "query": "roadmap" }) });
        apply(&mut answer, AgentEvent::TextDelta("The roadmap ".into()));
        apply(&mut answer, AgentEvent::TextDelta("is set.".into()));
        apply(&mut answer, AgentEvent::ToolCallFinish { id: "1".into(), result: serde_json::json!({ "hits": [] }), images: Vec::new(), is_error: false });
        apply(&mut answer, AgentEvent::Usage(AiTokenUsage { input_tokens: 10, output_tokens: 5 }));
        apply(&mut answer, AgentEvent::Done { cancelled: false });
        assert_eq!(answer.plain_text(), "The roadmap is set.");
        assert!(matches!(answer.parts[0], AiMessagePart::ToolCall { status: ToolCallStatus::Complete, .. }));
        assert_eq!(answer.status, AiMessageStatus::Complete);
        assert_eq!(answer.usage.map(|u| u.total()), Some(15));

        let mut stopped = AiMessage::assistant_running();
        apply(&mut stopped, AgentEvent::Done { cancelled: true });
        assert_eq!(stopped.status, AiMessageStatus::Cancelled);
        let mut failed = AiMessage::assistant_running();
        apply(&mut failed, AgentEvent::Error("budget exceeded".into()));
        apply(&mut failed, AgentEvent::Done { cancelled: false });
        assert!(matches!(failed.status, AiMessageStatus::Error { .. }));
    }

    /// A Folio that answers a search with one document, and counts the searches.
    fn fake_folio() -> (Folio, Arc<std::sync::atomic::AtomicUsize>) {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let searches = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = searches.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                reader.read_line(&mut first).unwrap();
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap_or(0) > 2 {
                    line.clear();
                }
                let body = if first.contains("/api/search") {
                    counted.fetch_add(1, Ordering::SeqCst);
                    r#"{"query":"x","semanticEnabled":false,"hits":[{"kind":"document","id":"6f1c2f9e-0000-4000-8000-000000000001","title":"Roadmap","titleHighlight":[],"snippet":[{"text":"Q3 goals","match":false}],"spaceName":"Engineering","url":"/docs/6f1c2f9e-0000-4000-8000-000000000001"}]}"#
                } else {
                    "{}"
                };
                let mut stream = stream;
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        (Folio::new(&base), searches)
    }

    #[test]
    fn the_agent_runs_folios_tools_against_the_server_and_finds_what_to_cite() {
        use gpui::components::ai::SimulatedModel;
        let (folio, searches) = fake_folio();
        let found = Found::default();
        let config = AgentRunConfig {
            model: SimulatedModel::default().into_dyn_model(),
            system_prompt: ask::spec().system_prompt.clone(),
            history: vec![AiMessage::user("search for the roadmap", Vec::new())],
            mcp_servers: Vec::new(),
            client_tools: client_tools(&folio, "flpat_test", &found),
            workspace: None,
            script_runner: None,
            image_store: AiImageStore::in_memory(),
            accepts_images: false,
            limits: AgentLimits { max_steps: MAX_STEPS, max_tool_calls: Some(MAX_TOOL_CALLS), ..AgentLimits::default() },
            abort: Arc::new(AtomicBool::new(false)),
        };
        let (tx, rx) = async_channel::unbounded::<AgentEvent>();
        let mut answer = AiMessage::assistant_running();
        ai_tokio_handle().block_on(async move {
            run_agent_turn(config, tx).await;
            while let Ok(event) = rx.recv().await {
                apply(&mut answer, event);
            }
            assert_eq!(answer.status, AiMessageStatus::Complete, "{answer:?}");
            let searched = answer.parts.iter().any(|part| matches!(part, AiMessagePart::ToolCall { name, status: ToolCallStatus::Complete, .. } if name == "search_documents"));
            assert!(searched, "the model searched: {answer:?}");
        });
        assert!(searches.load(Ordering::SeqCst) >= 1);
        assert_eq!(found.get("6f1c2f9e-0000-4000-8000-000000000001").map(|i| i.title), Some("Roadmap".into()));
    }

    /// The whole of asking against a real Folio and an OpenAI-compatible API (Folio's
    /// dev/mock-gateway will do): the connection as `ai.set` keeps it, its first listed model,
    /// Folio's tools over the token, an answer.
    ///
    /// ```sh
    /// FOLIO_LIVE_SERVER=http://127.0.0.1:3100 FOLIO_LIVE_TOKEN=flpat_… FOLIO_LIVE_AI=http://127.0.0.1:3111/v1 \
    ///   cargo test live -- --ignored
    /// ```
    #[test]
    #[ignore]
    fn live_the_box_asks_the_persons_model_with_folios_tools() {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is needed"));
        let folio = Folio::new(&var("FOLIO_LIVE_SERVER"));
        let dir = std::env::temp_dir().join(format!("folio-live-ai-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ai = Ai::default();
        let connection = Connection::from_params(&serde_json::json!({ "providerId": "compatible", "baseUrl": var("FOLIO_LIVE_AI"), "apiKey": "any", "model": "" })).unwrap();
        ai.set(&crate::secrets::Secrets::in_file(dir.join("credential.json")), Some(connection)).unwrap();
        let setup = set_up(&folio, Some(var("FOLIO_LIVE_TOKEN")), &ai).unwrap_or_else(|p| panic!("{p:?}"));
        assert!(!setup.model.is_empty(), "a listed model");
        let found = Found::default();
        let question = AiMessage::user("roadmap", Vec::new());
        let config = run_config(&setup, &folio, &found, vec![question], Arc::new(AtomicBool::new(false))).unwrap();
        let (tx, rx) = async_channel::unbounded::<AgentEvent>();
        let mut answer = AiMessage::assistant_running();
        ai_tokio_handle().block_on(async {
            run_agent_turn(config, tx).await;
            while let Ok(event) = rx.recv().await {
                apply(&mut answer, event);
            }
        });
        println!("{} answered: {}", setup.model, answer.plain_text());
        assert_eq!(answer.status, AiMessageStatus::Complete, "{answer:?}");
        assert!(answer.parts.iter().any(|p| matches!(p, AiMessagePart::ToolCall { name, status: ToolCallStatus::Complete, .. } if name == "search_documents")));
        assert!(!answer.plain_text().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_cited_document_shows_as_the_tools_found_it() {
        let found = Found::default();
        found.put("d1", crate::ask::Item { kind: Kind::Document, title: "Roadmap 2027".into(), space: Some("Engineering".into()) });
        let cited = Citation { kind: Kind::Document, id: "d1".into(), path: "/docs/d1".into(), text: "the roadmap".into() };
        let s = shown(&cited, &found);
        assert_eq!((s.title.as_str(), s.why.as_deref()), ("Roadmap 2027", Some("Engineering")));
        assert_eq!(s.target, Target::Page("/docs/d1".into()));
        let unknown = Citation { kind: Kind::Space, id: "s9".into(), path: "/spaces/s9".into(), text: "Design".into() };
        assert_eq!(shown(&unknown, &found).title, "Design");
    }
}
