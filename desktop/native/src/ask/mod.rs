//! Ask AI in the search box: the parts that don't draw or talk to the model, so they are tested
//! on any platform. The engine is gpui's agent loop (search/ask.rs); the words are Folio's, from
//! `spec.json` (shared/askSpec.ts writes it: the same system prompt and read tools as Folio's Ask
//! AI); and the tools run here, against Folio's API with the desktop token, answering as the
//! site's read tools answer in the page (frontend/assistant/folioTools.ts).
//!
//! - [`Spec`]: the prompt and the tools, as Folio has them.
//! - [`run_tool`]: one tool call; the documents and spaces it found are kept in [`Found`].
//! - [`citations`]: the documents and spaces an answer links to, for its cards.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::folio::{Folio, FolioError};

// --- The spec ---------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spec {
    pub system_prompt: String,
    /// Folio's read tools, in the order Ask AI offers them.
    pub tools: Vec<ToolSpec>,
}

/// Folio's words for Ask AI, as `node scripts/export-for-desktop.ts` wrote them.
pub fn spec() -> &'static Spec {
    static SPEC: OnceLock<Spec> = OnceLock::new();
    SPEC.get_or_init(|| serde_json::from_str(include_str!("spec.json")).expect("ask/spec.json is Folio's Ask AI spec"))
}

/// The tools this engine runs (run_tool): every one of the spec's is one of these.
#[cfg(test)]
pub const TOOLS: [&str; 9] = [
    "search_documents",
    "list_documents",
    "read_document",
    "list_document_comments",
    "list_spaces",
    "get_space_tree",
    "list_document_versions",
    "get_document_version",
    "diff_document_versions",
];

// --- What the tools found -----------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Document,
    Space,
}

/// A document or space a tool found: what its card shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub kind: Kind,
    pub title: String,
    /// For a document, its space.
    pub space: Option<String>,
}

/// What this conversation's tools found, by id.
#[derive(Clone, Default)]
pub struct Found(Arc<Mutex<HashMap<String, Item>>>);

impl Found {
    pub fn get(&self, id: &str) -> Option<Item> {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).get(id).cloned()
    }

    pub fn put(&self, id: &str, item: Item) {
        if !id.is_empty() && !item.title.is_empty() {
            self.0.lock().unwrap_or_else(|p| p.into_inner()).insert(id.to_string(), item);
        }
    }

    fn document(&self, value: &Value) {
        let space = value["spaceName"].as_str().map(str::to_string);
        self.put(value["id"].as_str().unwrap_or(""), Item { kind: Kind::Document, title: value["title"].as_str().unwrap_or("").into(), space });
    }

    fn space(&self, value: &Value) {
        self.put(value["id"].as_str().unwrap_or(""), Item { kind: Kind::Space, title: value["name"].as_str().or(value["title"].as_str()).unwrap_or("").into(), space: None });
    }
}

// --- Folio's Markdown, as shared/markdown.ts reads it -------------------------------------------

/// A heading's text without its Markdown marks (shared/markdown.ts markdownText, for one line).
fn heading_text(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut chars = source.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' | '`' | '~' => {}
            '_' if !out.chars().last().is_some_and(char::is_alphanumeric) || !chars.peek().is_some_and(|n| n.is_alphanumeric()) => {}
            '!' if chars.peek() == Some(&'[') => {}
            '[' => {
                let mut text = String::new();
                let mut closed = false;
                for d in chars.by_ref() {
                    if d == ']' {
                        closed = true;
                        break;
                    }
                    text.push(d);
                }
                if closed && chars.peek() == Some(&'(') {
                    for d in chars.by_ref() {
                        if d == ')' {
                            break;
                        }
                    }
                    out.push_str(&text);
                } else {
                    out.push('[');
                    out.push_str(&text);
                    if closed {
                        out.push(']');
                    }
                }
            }
            c => out.push(c),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Heading {
    pub level: usize,
    pub text: String,
    /// 1-based.
    pub line: usize,
}

/// ATX headings outside fenced code blocks (shared/markdown.ts extractHeadings).
pub fn headings(markdown: &str) -> Vec<Heading> {
    let mut found = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    for (i, line) in markdown.lines().enumerate() {
        let trimmed = line.trim_start();
        let marker = |ch: char| trimmed.chars().take_while(|c| *c == ch).count();
        if let Some((ch, len)) = fence {
            if marker(ch) >= len && trimmed.trim_start_matches(ch).trim().is_empty() {
                fence = None;
            }
            continue;
        }
        if let Some(ch) = ['`', '~'].into_iter().find(|ch| marker(*ch) >= 3) {
            let len = marker(ch);
            // A backtick fence's info string can't hold a backtick.
            if ch == '~' || !trimmed[len..].contains('`') {
                fence = Some((ch, len));
                continue;
            }
        }
        let level = line.chars().take_while(|c| *c == '#').count();
        if !(1..=6).contains(&level) || !line[level..].starts_with([' ', '\t']) {
            continue;
        }
        let text = line[level..].trim().trim_end_matches('#').trim_end();
        let text = heading_text(text);
        if !text.is_empty() {
            found.push(Heading { level, text, line: i + 1 });
        }
    }
    found
}

/// The section under the first heading matching `query` (exactly, else containing it,
/// ignoring case), with its subsections (shared/markdown.ts extractMarkdownSection).
pub fn section(markdown: &str, query: &str) -> Option<(String, String)> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return None;
    }
    let all = headings(markdown);
    let at = all.iter().position(|h| h.text.to_lowercase() == needle).or_else(|| all.iter().position(|h| h.text.to_lowercase().contains(&needle)))?;
    let target = &all[at];
    let lines: Vec<&str> = markdown.lines().collect();
    let end = all[at + 1..].iter().find(|h| h.level <= target.level).map_or(lines.len(), |h| h.line - 1);
    Some((target.text.clone(), lines[target.line - 1..end].join("\n").trim().to_string()))
}

// --- The tools ------------------------------------------------------------------------------------

fn str_arg<'a>(args: &'a Value, name: &str) -> Option<&'a str> {
    args.get(name).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

fn int_arg(args: &Value, name: &str, default: usize, max: usize) -> usize {
    args.get(name).and_then(Value::as_u64).map_or(default, |n| (n as usize).clamp(1, max))
}

fn chars(text: &str) -> usize {
    text.chars().count()
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn path_id(id: &str) -> String {
    crate::results::encode(id)
}

/// A tool's answer when its request failed, as the site's: `{ok: false, error}` and the empty
/// list the tool would have held.
fn failed(e: FolioError, empty: Option<&str>) -> Value {
    let mut out = json!({ "ok": false, "error": e.to_string() });
    if let Some(key) = empty {
        out[key] = json!([]);
    }
    out
}

/// Runs one of Ask AI's tools with the desktop token, answering as Folio's does; the documents
/// and spaces it finds go into `found`. Err only for a call the engine shouldn't have made.
pub fn run_tool(folio: &Folio, token: &str, name: &str, args: &Value, found: &Found) -> Result<Value, String> {
    let get = |path: &str, query: &[(&str, &str)]| folio.get_value(path, Some(token), query);
    let required = |key: &str| str_arg(args, key).ok_or_else(|| format!("{key} is required"));
    Ok(match name {
        "search_documents" => {
            let query = required("query")?;
            let limit = int_arg(args, "limit", 10, 20).to_string();
            let mut params = vec![("q", query), ("limit", limit.as_str())];
            params.extend(str_arg(args, "type").map(|t| ("type", t)));
            params.extend(str_arg(args, "spaceId").map(|s| ("spaceId", s)));
            match get("/api/search", &params) {
                Err(e) => failed(e, Some("hits")),
                Ok(res) => {
                    let hits: Vec<Value> = res["hits"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|h| {
                            match h["kind"].as_str() {
                                Some("document") => found.document(h),
                                Some("space") => found.put(h["id"].as_str().unwrap_or(""), Item { kind: Kind::Space, title: h["title"].as_str().unwrap_or("").into(), space: None }),
                                _ => {}
                            }
                            let mut hit = json!({ "kind": h["kind"], "id": h["id"] });
                            for key in ["documentId", "documentTitle"] {
                                if h[key].as_str().is_some_and(|s| !s.is_empty()) {
                                    hit[key] = h[key].clone();
                                }
                            }
                            hit["title"] = h["title"].clone();
                            hit["url"] = h["url"].clone();
                            hit["spaceName"] = h["spaceName"].clone();
                            if h["headings"].as_array().is_some_and(|a| !a.is_empty()) {
                                hit["headings"] = h["headings"].clone();
                            }
                            hit["semanticMatch"] = json!(h["semanticMatch"].as_bool().unwrap_or(false));
                            hit["snippet"] = json!(h["snippet"].as_array().into_iter().flatten().filter_map(|r| r["text"].as_str()).collect::<String>());
                            hit
                        })
                        .collect();
                    let mut out = json!({ "semanticEnabled": res["semanticEnabled"] });
                    if res["degraded"] == true {
                        out["degraded"] = json!(true);
                    }
                    out["total"] = json!(hits.len());
                    out["hits"] = Value::Array(hits);
                    out
                }
            }
        }
        "list_documents" => {
            let view = str_arg(args, "view").unwrap_or("recent");
            let limit = int_arg(args, "limit", 20, 50);
            match get("/api/docs", &[("view", view)]) {
                Err(e) => failed(e, Some("documents")),
                Ok(res) => {
                    let all = res["documents"].as_array().cloned().unwrap_or_default();
                    let documents: Vec<Value> = all
                        .iter()
                        .take(limit)
                        .map(|d| {
                            found.document(d);
                            json!({
                                "id": d["id"], "url": format!("/docs/{}", d["id"].as_str().unwrap_or("")), "title": d["title"],
                                "spaceId": d["spaceId"], "spaceName": d["spaceName"], "ownerName": d["ownerName"],
                                "updatedByName": d["updatedByName"], "updatedAt": d["updatedAt"], "wordCount": d["wordCount"], "excerpt": d["excerpt"],
                            })
                        })
                        .collect();
                    json!({ "view": view, "total": all.len(), "documents": documents })
                }
            }
        }
        "read_document" => {
            let id = required("documentId")?;
            let max = args.get("maxChars").and_then(Value::as_u64).map_or(32_000, |n| (n as usize).clamp(1000, 60_000));
            match get(&format!("/api/docs/{}", path_id(id)), &[]) {
                Err(e) => failed(e, None),
                Ok(doc) => {
                    found.document(&doc);
                    let markdown = doc["markdown"].as_str().unwrap_or("");
                    let mut out = json!({
                        "id": doc["id"], "url": format!("/docs/{}", doc["id"].as_str().unwrap_or(id)), "title": doc["title"],
                        "spaceId": doc["spaceId"], "spaceName": doc["spaceName"],
                        "breadcrumbs": doc["breadcrumbs"].as_array().into_iter().flatten().map(|b| b["title"].clone()).collect::<Vec<_>>(),
                        "ownerName": doc["ownerName"], "updatedAt": doc["updatedAt"], "wordCount": doc["wordCount"],
                        "openCommentCount": doc["openCommentCount"], "versionCount": doc["versionCount"],
                        "headings": headings(markdown).into_iter().map(|h| h.text).collect::<Vec<_>>(),
                    });
                    let body = match str_arg(args, "section") {
                        Some(query) => match section(markdown, query) {
                            Some((heading, content)) => {
                                out["matchedSection"] = json!(heading);
                                content
                            }
                            None => {
                                out["sectionNotFound"] = json!(query);
                                markdown.to_string()
                            }
                        },
                        None => markdown.to_string(),
                    };
                    out["totalChars"] = json!(chars(&body));
                    out["truncated"] = json!(chars(&body) > max);
                    out["markdown"] = json!(clip(&body, max));
                    out
                }
            }
        }
        "list_document_comments" => {
            let id = required("documentId")?;
            match get(&format!("/api/docs/{}/comments", path_id(id)), &[]) {
                Err(e) => failed(e, Some("threads")),
                Ok(res) => {
                    let threads: Vec<Value> = res["threads"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|t| {
                            let messages: Vec<Value> = t["messages"].as_array().into_iter().flatten().map(|m| json!({ "authorName": m["authorName"], "body": m["body"], "createdAt": m["createdAt"] })).collect();
                            json!({ "id": t["id"], "status": t["status"], "target": t["target"], "quoteText": t["quoteText"], "createdByName": t["createdByName"], "createdAt": t["createdAt"], "messages": messages })
                        })
                        .collect();
                    json!({ "documentId": id, "url": format!("/docs/{id}"), "threads": threads })
                }
            }
        }
        "list_spaces" => match get("/api/spaces", &[]) {
            Err(e) => failed(e, Some("spaces")),
            Ok(res) => {
                let spaces: Vec<Value> = res["spaces"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|s| {
                        found.space(s);
                        json!({
                            "id": s["id"], "url": format!("/spaces/{}", s["id"].as_str().unwrap_or("")), "name": s["name"], "kind": s["kind"],
                            "description": s["description"], "orgPath": s["orgPath"], "docCount": s["docCount"], "canCreateDoc": s["canCreateDoc"],
                        })
                    })
                    .collect();
                json!({ "spaces": spaces })
            }
        },
        "get_space_tree" => {
            let id = required("spaceId")?;
            match get(&format!("/api/spaces/{}/tree", path_id(id)), &[]) {
                Err(e) => failed(e, Some("tree")),
                Ok(res) => json!({ "spaceId": id, "tree": res["tree"] }),
            }
        }
        "list_document_versions" => {
            let id = required("documentId")?;
            match get(&format!("/api/docs/{}/versions", path_id(id)), &[]) {
                Err(e) => failed(e, Some("versions")),
                Ok(res) => {
                    let versions: Vec<Value> = res["versions"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .take(20)
                        .map(|v| json!({ "id": v["id"], "versionNumber": v["versionNumber"], "label": v["label"], "isNamed": v["isNamed"], "changeSummary": v["changeSummary"], "createdByName": v["createdByName"], "createdAt": v["createdAt"] }))
                        .collect();
                    json!({ "versions": versions })
                }
            }
        }
        "get_document_version" => {
            let (id, version) = (required("documentId")?, required("versionId")?);
            match get(&format!("/api/docs/{}/versions/{}", path_id(id), path_id(version)), &[]) {
                Err(e) => failed(e, None),
                Ok(v) => json!({
                    "id": v["id"], "versionNumber": v["versionNumber"], "label": v["label"], "title": v["title"], "changeSummary": v["changeSummary"],
                    "createdByName": v["createdByName"], "createdAt": v["createdAt"], "markdown": clip(v["markdown"].as_str().unwrap_or(""), 32_000),
                }),
            }
        }
        "diff_document_versions" => {
            let id = required("documentId")?;
            let mut params = Vec::new();
            params.extend(str_arg(args, "from").map(|f| ("from", f)));
            params.extend(str_arg(args, "to").map(|t| ("to", t)));
            match get(&format!("/api/docs/{}/versions/diff", path_id(id)), &params) {
                Err(e) => failed(e, None),
                Ok(diff) => diff,
            }
        }
        other => return Err(format!("unknown tool {other}")),
    })
}

// --- What the answers cite --------------------------------------------------------------------

/// A document or space an answer links to: a card under the answer opens it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Citation {
    pub kind: Kind,
    pub id: String,
    /// Where it opens: a path of Folio's.
    pub path: String,
    /// The link's own text.
    pub text: String,
}

/// The documents and spaces `answer` links to (`[Title](/docs/<id>)`, `[Name](/spaces/<id>)`, or
/// the same at `base`), each once, in the order they come.
pub fn citations(answer: &str, base: &str) -> Vec<Citation> {
    let mut out: Vec<Citation> = Vec::new();
    let mut rest = answer;
    while let Some(open) = rest.find('[') {
        rest = &rest[open + 1..];
        let Some(close) = rest.find("](") else { break };
        let text = &rest[..close];
        let after = &rest[close + 2..];
        let Some(end) = after.find(')') else { break };
        let href = after[..end].trim();
        rest = &after[end..];
        if text.contains(['[', '\n']) {
            continue;
        }
        let href = if base.is_empty() { href } else { href.strip_prefix(base).unwrap_or(href) };
        let (kind, tail) = if let Some(tail) = href.strip_prefix("/docs/") {
            (Kind::Document, tail)
        } else if let Some(tail) = href.strip_prefix("/spaces/") {
            (Kind::Space, tail)
        } else {
            continue;
        };
        let id = tail.split(['?', '#', '/']).next().unwrap_or("");
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
            continue;
        }
        if out.iter().any(|c| c.kind == kind && c.id == id) {
            continue;
        }
        let path = match kind {
            Kind::Document => format!("/docs/{id}"),
            Kind::Space => format!("/spaces/{id}"),
        };
        out.push(Citation { kind, id: id.to_string(), path, text: text.trim().trim_matches('*').to_string() });
    }
    out
}

/// `answer` without the list items that are only a link to a page or space it cites (the cards
/// under the answer open those), as `- [Roadmap](/docs/…)`. Links in sentences stay, and so do
/// items that say more than the link.
pub fn without_cited_lists(answer: &str, base: &str) -> String {
    let only_a_citation = |line: &str| {
        let item = line.trim_start();
        let Some(rest) = ["- ", "* ", "+ "].iter().find_map(|m| item.strip_prefix(m)).or_else(|| {
            let digits = item.chars().take_while(char::is_ascii_digit).count();
            (digits > 0).then(|| item[digits..].strip_prefix(". ")).flatten()
        }) else {
            return false;
        };
        let link = rest.trim().trim_end_matches(['.', ',', ';', '。', '，', '；']).trim_matches('*').trim_matches('_');
        link.starts_with('[') && link.ends_with(')') && link.matches("](").count() == 1 && citations(link, base).len() == 1
    };
    let kept: Vec<&str> = answer.lines().filter(|line| !only_a_citation(line)).collect();
    kept.join("\n").trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_of_cited_links_give_way_to_the_cards() {
        let id = "6f1c2f9e-0000-4000-8000-000000000001";
        let answer = format!("See [the roadmap](/docs/{id}) for the plan.\n\n- [Product roadmap 2027](/docs/{id})\n* **[Engineering](/spaces/{id})**\n1. [Q3 notes](https://example.com/folio/docs/{id}).\n- [Roadmap](/docs/{id}): the plan for the year\n- [The web](https://example.org)\n");
        assert_eq!(
            without_cited_lists(&answer, "https://example.com/folio"),
            format!("See [the roadmap](/docs/{id}) for the plan.\n\n- [Roadmap](/docs/{id}): the plan for the year\n- [The web](https://example.org)")
        );
    }

    #[test]
    fn the_spec_is_folios_and_every_tool_in_it_runs_here() {
        let s = spec();
        assert!(s.system_prompt.contains("Folio"));
        let names: Vec<&str> = s.tools.iter().map(|t| t.name.as_str()).collect();
        for name in &names {
            assert!(TOOLS.contains(name), "{name} has no runner");
        }
        for name in TOOLS {
            assert!(names.contains(&name), "{name} isn't in the spec");
        }
        for tool in &s.tools {
            assert_eq!(tool.input_schema["type"], "object", "{}", tool.name);
        }
        let labelled: Vec<&str> = crate::i18n::Lang::En.t().ask_tools.iter().map(|(n, _)| *n).collect();
        assert_eq!(labelled, TOOLS);
    }

    #[test]
    fn headings_and_sections_read_as_folios_markdown_does() {
        let markdown = "# Guide\nIntro\n## Setup *fast*\nsteps\n```\n# not a heading\n```\n### Details\nmore\n## Usage\nuse it\n";
        let found: Vec<(usize, String)> = headings(markdown).into_iter().map(|h| (h.level, h.text)).collect();
        assert_eq!(found, [(1, "Guide".into()), (2, "Setup fast".into()), (3, "Details".into()), (2, "Usage".into())]);
        let (heading, content) = section(markdown, "setup").unwrap();
        assert_eq!(heading, "Setup fast");
        assert!(content.starts_with("## Setup") && content.contains("### Details") && !content.contains("Usage"));
        assert_eq!(section(markdown, "usage").unwrap().1, "## Usage\nuse it");
        assert!(section(markdown, "missing").is_none());
        assert_eq!(heading_text("[Link](/x) and `code` and snake_case"), "Link and code and snake_case");
    }

    #[test]
    fn answers_cite_documents_and_spaces() {
        let answer = "See [Roadmap](/docs/6f1c2f9e-0000-4000-8000-000000000001) in [**Engineering**](https://example.com/folio/spaces/5d053b1d-a6ad-4ffb-a56f-dc7ada50174e), \
            and [Roadmap again](/docs/6f1c2f9e-0000-4000-8000-000000000001?comment=c), [the web](https://example.org), [bad](/docs/../x).";
        let cited = citations(answer, "https://example.com/folio");
        assert_eq!(cited.len(), 2);
        assert_eq!(cited[0], Citation { kind: Kind::Document, id: "6f1c2f9e-0000-4000-8000-000000000001".into(), path: "/docs/6f1c2f9e-0000-4000-8000-000000000001".into(), text: "Roadmap".into() });
        assert_eq!((cited[1].kind.clone(), cited[1].text.as_str()), (Kind::Space, "Engineering"));
    }

    #[test]
    fn what_the_tools_find_is_kept_for_the_cards() {
        let found = Found::default();
        found.document(&json!({ "id": "d1", "title": "Roadmap", "spaceName": "Engineering" }));
        found.space(&json!({ "id": "s1", "name": "Engineering" }));
        found.document(&json!({ "id": "", "title": "no id" }));
        assert_eq!(found.get("d1").unwrap().space.as_deref(), Some("Engineering"));
        assert_eq!(found.get("s1").unwrap().kind, Kind::Space);
        assert!(found.get("").is_none());
    }
}
