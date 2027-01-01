//! The Folio client against a real Folio: run with a server and a token of the desktop app's
//! permissions (docs, spaces, comments, versions, notifications, favorites and settings: read),
//! for a person with some documents:
//!
//! ```sh
//! FOLIO_LIVE_SERVER=http://127.0.0.1:3100 FOLIO_LIVE_TOKEN=flpat_… cargo test live -- --ignored --nocapture
//! ```

use serde_json::{Value, json};

use crate::ask::{self, Found, Kind};
use crate::folio::{Folio, HitKind, check_server};

fn live() -> (Folio, String) {
    let server = std::env::var("FOLIO_LIVE_SERVER").expect("FOLIO_LIVE_SERVER: the Folio to test against");
    let token = std::env::var("FOLIO_LIVE_TOKEN").expect("FOLIO_LIVE_TOKEN: an access token there");
    (Folio::new(&server), token)
}

fn tool(folio: &Folio, token: &str, name: &str, args: Value, found: &Found) -> Value {
    let answer = ask::run_tool(folio, token, name, &args, found).unwrap();
    assert_ne!(answer["ok"], json!(false), "{name} failed: {answer}");
    println!("{name}: {}", &answer.to_string().chars().take(160).collect::<String>());
    answer
}

#[test]
#[ignore]
fn live_the_client_reads_folio_with_the_desktop_token() {
    let (folio, token) = live();
    check_server(&folio.base()).expect("a Folio answers there");
    assert!(check_server("http://127.0.0.1:9").is_err());

    let user = folio.session(Some(&token)).unwrap().user.expect("the token is someone's");
    println!("signed in as {} ({})", user.name, user.username);
    assert!(folio.session(Some(&format!("flpat_{}", "0".repeat(46)))).is_err(), "a made-up token is refused");

    let unread = folio.unread(&token, crate::inbox::LIMIT).unwrap();
    println!("{} unread, newest {:?}", unread.unread_count, unread.notifications.first().map(|n| &n.href));
    assert!(unread.notifications.len() <= crate::inbox::LIMIT);
    println!("language {:?}", folio.language(&token).unwrap());

    // Search as the box does: each hit parses, and opens where Folio's search opens it.
    let spaces = folio.search(Some(&token), "a", 24).unwrap();
    println!("{} hits for \"a\"", spaces.len());
    for hit in &spaces {
        let row = crate::results::hit_row(&folio.base(), hit);
        assert!(crate::results::is_app_page(&hit.url), "{} opens in the window", hit.url);
        assert!(matches!(row.primary.1, crate::results::Target::Page(_)));
    }
    assert!(spaces.iter().any(|h| h.kind == HitKind::Document), "some document matches");
}

#[test]
#[ignore]
fn live_ask_ais_tools_answer_as_folios_do() {
    let (folio, token) = live();
    let found = Found::default();
    let spaces = tool(&folio, &token, "list_spaces", json!({}), &found);
    let space = spaces["spaces"][0]["id"].as_str().expect("a space").to_string();
    assert_eq!(found.get(&space).unwrap().kind, Kind::Space);
    let tree = tool(&folio, &token, "get_space_tree", json!({ "spaceId": space }), &found);
    assert!(tree["tree"].is_array());

    let docs = tool(&folio, &token, "list_documents", json!({ "view": "all", "limit": 5 }), &found);
    let doc = docs["documents"][0]["id"].as_str().expect("a document").to_string();
    let read = tool(&folio, &token, "read_document", json!({ "documentId": doc, "maxChars": 1000 }), &found);
    assert!(read["markdown"].is_string() && read["headings"].is_array());
    assert_eq!(read["url"], format!("/docs/{doc}"));
    if let Some(heading) = read["headings"][0].as_str() {
        let section = tool(&folio, &token, "read_document", json!({ "documentId": doc, "section": heading }), &found);
        assert_eq!(section["matchedSection"], heading);
    }
    let title = read["title"].as_str().unwrap().to_string();
    let query: String = title.split_whitespace().next().unwrap_or("a").to_string();
    let search = tool(&folio, &token, "search_documents", json!({ "query": query, "limit": 5 }), &found);
    assert!(search["hits"].is_array() && search["total"].is_number());

    let comments = tool(&folio, &token, "list_document_comments", json!({ "documentId": doc }), &found);
    assert!(comments["threads"].is_array());
    let versions = tool(&folio, &token, "list_document_versions", json!({ "documentId": doc }), &found);
    if let Some(version) = versions["versions"][0]["id"].as_str() {
        let one = tool(&folio, &token, "get_document_version", json!({ "documentId": doc, "versionId": version }), &found);
        assert!(one["markdown"].is_string());
        let diff = tool(&folio, &token, "diff_document_versions", json!({ "documentId": doc, "from": version }), &found);
        assert!(diff.is_object());
    }
    // What a failing call answers, as the site's tools do.
    let missing = ask::run_tool(&folio, &token, "read_document", &json!({ "documentId": "00000000-0000-4000-8000-000000000000" }), &found).unwrap();
    assert_eq!(missing["ok"], false);
    assert_eq!(found.get(&doc).unwrap().title, title);
}
