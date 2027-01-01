//! Folio's icons (frontend/ui/icons.ts: single-path 24×24 strokes, drawn 1.8 wide with round ends,
//! as frontend/ui/Icon.tsx draws them), the ones the search box shows, as SVG documents. A test
//! checks each path is still Folio's.

use std::sync::OnceLock;

/// Each icon's name in frontend/ui/icons.ts and its path there.
pub const PATHS: [(&str, &str); 18] = [
    ("file", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h5"),
    ("book", "M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"),
    ("comment", "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"),
    ("org", "M12 3v6 M6 15v-3h12v3 M9 3h6v4H9z M3 15h6v4H3z M15 15h6v4h-6z"),
    ("home", "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"),
    ("star", "M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1z"),
    ("bell", "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9 M13.73 21a2 2 0 0 1-3.46 0"),
    ("sparkles", "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zm6 12 .9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9L18 15z"),
    ("user", "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"),
    ("globe", "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2Q4 12 12 22Q20 12 12 2"),
    ("refresh", "M23 4v6h-6 M1 20v-6h6 M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"),
    ("search", "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm10 17-4.35-4.35"),
    ("check", "M20 6 9 17l-5-5"),
    ("close", "M18 6 6 18M6 6l12 12"),
    ("chevronRight", "M9 18l6-6-6-6"),
    ("alert", "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z M12 9v4 M12 17h.01"),
    ("link", "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"),
    ("windowRestore", "M6.5 9.5h8v8h-8z M9.5 9.5v-3h8v8h-3"),
];

/// Icon `name`'s SVG document; gpui draws it in the element's text color.
pub fn svg(name: &str) -> &'static str {
    static SVGS: OnceLock<Vec<String>> = OnceLock::new();
    let svgs = SVGS.get_or_init(|| {
        PATHS
            .iter()
            .map(|(_, path)| {
                format!(
                    r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>"#
                )
            })
            .collect()
    });
    let at = PATHS.iter().position(|(n, _)| *n == name).unwrap_or_else(|| panic!("no Folio icon {name}"));
    &svgs[at]
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_icons_are_folios() {
        let icons = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../frontend/ui/icons.ts")).expect("Folio's frontend/ui/icons.ts");
        for (name, path) in super::PATHS {
            let line = format!("  {name}: '{path}',");
            assert!(icons.lines().any(|l| l == line), "{name} isn't Folio's icon any more: update glyphs.rs from frontend/ui/icons.ts");
        }
        assert!(super::svg("file").contains("M14 2H6") && super::svg("file").contains(r#"stroke-width="1.8""#));
    }
}
