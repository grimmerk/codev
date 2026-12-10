//! Links anywhere in a transcript line: the `link:` field.
//!
//! `extract.rs` reads what was SAID (user and assistant prose). A link the
//! user cares about is usually somewhere else: in a tool call's input (a
//! Slack MCP call carries `channel_id` + `thread_ts`, no URL at all), or in a
//! tool result. Measured over 440 transcripts (7.2 GB): of 2,577
//! (session, Slack thread) pairs, 1,410 (55 %) never had the thread's link
//! in spoken text; for GitHub pull requests and issues it was 7,224 of
//! 12,995 (56 %). See docs/transcript-search-design.md §13.
//!
//! So this module scans the RAW line bytes — every record type, every field —
//! without parsing the JSON (a tool result can be 50 MB). Only a line that
//! looks like a Slack tool call (it holds `"tool_use"` and a `_ts` key) is
//! parsed, to pair `channel_id` with its `thread_ts` / `message_ts`.
//!
//! Every value returned is a lowercased index term:
//! - `slack:<channel>/<ts>` — a Slack message or thread, from a link or a
//!   tool call (a thread link yields both the message and the thread key);
//! - `gh:<owner>/<repo>#<n>` — a GitHub pull request or issue link;
//! - the link itself without its scheme (`acme.slack.com/archives/...`).

use std::collections::BTreeSet;

use serde_json::Value;

/// More than this many distinct terms on one line (a web search result, a
/// long list of links) and the rest are dropped: such a line is rarely what
/// the user is looking for, and it would bloat the index.
pub const MAX_TERMS_PER_LINE: usize = 64;
/// A link longer than this is cut (a signed URL, a data blob).
const MAX_LINK_LEN: usize = 300;

/// Bytes that end a URL inside a JSON line: a quote ends the JSON string, a
/// backslash starts an escape (`\n`, `\"`), and the rest end it in prose or
/// Markdown (`(url)`, `<url>`, `` `url` ``).
fn ends_url(b: u8) -> bool {
    matches!(b, b'"' | b'\\' | b'\'' | b'<' | b'>' | b'`' | b')' | b']' | b'}' | b'|' | b'{' | b'^')
        || b <= b' '
        || b >= 0x7f
}

/// Every `http://` / `https://` link in the bytes, scheme removed, trailing
/// sentence punctuation trimmed, lowercased. Pure.
pub fn scan_urls(line: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = memchr::memmem::find(&line[from..], b"http") {
        let at = from + i;
        let rest = &line[at..];
        let skip = if rest.starts_with(b"https://") {
            8
        } else if rest.starts_with(b"http://") {
            7
        } else {
            from = at + 4;
            continue;
        };
        let body_start = at + skip;
        let mut end = body_start;
        while end < line.len() && !ends_url(line[end]) {
            end += 1;
        }
        from = end.max(at + 4);
        let mut body = &line[body_start..end];
        while let Some(&last) = body.last() {
            if matches!(last, b'.' | b',' | b':' | b';' | b'!' | b'?' | b'*' | b'_') {
                body = &body[..body.len() - 1];
            } else {
                break;
            }
        }
        // A host needs a dot or is localhost; `http://` alone is not a link.
        let host_end = body.iter().position(|&b| b == b'/').unwrap_or(body.len());
        let host = &body[..host_end];
        if host.is_empty() || !(host.contains(&b'.') || host.starts_with(b"localhost")) {
            continue;
        }
        let body = &body[..body.len().min(MAX_LINK_LEN)];
        if let Ok(s) = std::str::from_utf8(body) {
            out.push(s.to_ascii_lowercase());
        }
    }
    out
}

fn is_channel_id(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 7
        && b.len() <= 20
        && matches!(b[0], b'c' | b'd' | b'g' | b'C' | b'D' | b'G')
        && b.iter().all(|c| c.is_ascii_alphanumeric())
}

/// `1733812345.123456` — ten digits, a dot, six digits.
fn is_ts(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 17 && b[10] == b'.' && b.iter().enumerate().all(|(i, c)| i == 10 || c.is_ascii_digit())
}

/// `p1733812345123456` → `1733812345.123456`.
fn ts_of_p(p: &str) -> Option<String> {
    let d = p.strip_prefix('p')?;
    if d.len() == 16 && d.bytes().all(|c| c.is_ascii_digit()) {
        Some(format!("{}.{}", &d[..10], &d[10..]))
    } else {
        None
    }
}

fn query_param<'a>(url: &'a str, name: &str) -> Option<&'a str> {
    let q = url.split_once('?')?.1;
    q.split(['&', '#']).find_map(|kv| kv.strip_prefix(name).and_then(|v| v.strip_prefix('=')))
}

/// The canonical keys a (lowercased, scheme-less) link stands for. Pure.
pub fn canonical_keys(link: &str) -> Vec<String> {
    let mut out = Vec::new();
    let path_start = link.find('/').unwrap_or(link.len());
    let host = &link[..path_start];
    let path = link[path_start..].split(['?', '#']).next().unwrap_or("");
    let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if host == "slack.com" || host.ends_with(".slack.com") {
        // <team>.slack.com/archives/<channel>/p<digits>[?thread_ts=<ts>]
        if segs.len() >= 3 && segs[0] == "archives" && is_channel_id(segs[1]) {
            if let Some(ts) = ts_of_p(segs[2]) {
                out.push(format!("slack:{}/{}", segs[1], ts));
            }
            if let Some(t) = query_param(link, "thread_ts").filter(|t| is_ts(t)) {
                out.push(format!("slack:{}/{}", segs[1], t));
            }
        }
        // app.slack.com/client/<team>/<channel>/thread/<channel>-<ts>
        if segs.len() >= 5 && segs[0] == "client" && segs[3] == "thread" {
            if let Some((ch, ts)) = segs[4].split_once('-') {
                if is_channel_id(ch) && is_ts(ts) {
                    out.push(format!("slack:{ch}/{ts}"));
                }
            }
        }
    } else if host == "github.com" || host == "www.github.com" {
        if segs.len() >= 4
            && (segs[2] == "pull" || segs[2] == "issues")
            && !segs[3].is_empty()
            && segs[3].bytes().all(|c| c.is_ascii_digit())
        {
            out.push(format!("gh:{}/{}#{}", segs[0], segs[1], segs[3].trim_start_matches('0')));
        }
    }
    out
}

/// `slack:<channel>/<ts>` for every Slack tool call on the line: a tool_use
/// block whose name mentions slack and whose input has a channel and a ts.
/// Parses the line only when it can hold one. Pure.
pub fn slack_tool_keys(line: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    // The rarest needle first: most lines are rejected by it alone.
    if memchr::memmem::find(line, b"_ts\"").is_none()
        || memchr::memmem::find(line, b"\"tool_use\"").is_none()
        || memchr::memmem::find(line, b"slack").is_none()
    {
        return out;
    }
    let Ok(v) = serde_json::from_slice::<Value>(line) else { return out };
    let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) else { return out };
    for b in blocks {
        if b.get("type").and_then(Value::as_str) != Some("tool_use") {
            continue;
        }
        let name = b.get("name").and_then(Value::as_str).unwrap_or("");
        if !name.to_ascii_lowercase().contains("slack") {
            continue;
        }
        let Some(input) = b.get("input") else { continue };
        let ch = ["channel_id", "channel"].iter().find_map(|k| input.get(*k).and_then(Value::as_str));
        let Some(ch) = ch.filter(|c| is_channel_id(c)) else { continue };
        for k in ["thread_ts", "message_ts", "ts"] {
            if let Some(ts) = input.get(k).and_then(Value::as_str).filter(|t| is_ts(t)) {
                out.push(format!("slack:{}/{}", ch.to_ascii_lowercase(), ts));
            }
        }
    }
    out
}

/// Cheap reject: a line with none of these holds no link term.
pub fn may_hold_link(line: &[u8]) -> bool {
    memchr::memmem::find(line, b"http").is_some()
}

/// Every link term on one line, deduplicated, at most `MAX_TERMS_PER_LINE`,
/// canonical keys first (they are what a pasted link is matched by). Pure.
pub fn link_terms(line: &[u8]) -> Vec<String> {
    let mut keys: BTreeSet<String> = BTreeSet::new();
    let mut links: BTreeSet<String> = BTreeSet::new();
    for k in slack_tool_keys(line) {
        keys.insert(k);
    }
    if may_hold_link(line) {
        for u in scan_urls(line) {
            for k in canonical_keys(&u) {
                keys.insert(k);
            }
            links.insert(u);
        }
    }
    keys.into_iter().chain(links).take(MAX_TERMS_PER_LINE).collect()
}

/// How a `link:` value is matched.
#[derive(Debug, PartialEq, Eq)]
pub enum LinkQuery {
    /// The value IS a link or a reference: match its canonical keys exactly
    /// (a pasted Slack thread link finds the sessions that read the thread
    /// through a tool call, with no link in them).
    Keys(Vec<String>),
    /// Anything else: a substring of any link term (`slack`, `c0123abcd`,
    /// `p1733812345`).
    Substring(String),
}

/// Parse one `link:` value. Pure.
pub fn parse_link_query(raw: &str) -> LinkQuery {
    let v = raw.trim().to_ascii_lowercase();
    let body = v.strip_prefix("https://").or_else(|| v.strip_prefix("http://")).unwrap_or(&v);
    let keys = canonical_keys(body);
    if !keys.is_empty() {
        // A thread link also names its reply; the THREAD is what to find.
        let thread = query_param(body, "thread_ts").filter(|t| is_ts(t));
        if let (Some(t), true) = (thread, keys.len() > 1) {
            return LinkQuery::Keys(keys.into_iter().filter(|k| k.ends_with(t)).collect());
        }
        return LinkQuery::Keys(keys);
    }
    if let Some((c, t)) = v.strip_prefix("slack:").and_then(|r| r.split_once('/')) {
        if is_channel_id(c) && is_ts(t) {
            return LinkQuery::Keys(vec![v.clone()]);
        }
    }
    // owner/repo#12 (also gh:owner/repo#12)
    let r = v.strip_prefix("gh:").unwrap_or(&v);
    if let Some((repo, n)) = r.split_once('#') {
        let mut parts = repo.split('/');
        let (o, rp, extra) = (parts.next(), parts.next(), parts.next());
        if let (Some(o), Some(rp), None) = (o, rp, extra) {
            if !o.is_empty() && !rp.is_empty() && !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()) {
                return LinkQuery::Keys(vec![format!("gh:{o}/{rp}#{}", n.trim_start_matches('0'))]);
            }
        }
    }
    // A bare ts with a dot (`1733812345.123456`) or a `p…` id: both forms.
    if let Some(ts) = ts_of_p(&v) {
        return LinkQuery::Substring(ts);
    }
    LinkQuery::Substring(v.trim_end_matches('/').to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_are_cut_at_json_and_markdown_ends() {
        let line = br#"{"text":"see https://example.com/a/b. and [x](https://acme.slack.com/archives/C01ABCDEF/p1733812345123456)\nthen http://localhost:3000/x"}"#;
        assert_eq!(
            scan_urls(line),
            vec!["example.com/a/b", "acme.slack.com/archives/c01abcdef/p1733812345123456", "localhost:3000/x"]
        );
    }

    #[test]
    fn an_escaped_quote_ends_a_url_in_nested_json() {
        let line = br#"{"content":"{\"url\":\"https://github.com/acme/app/pull/12\"}"}"#;
        assert_eq!(scan_urls(line), vec!["github.com/acme/app/pull/12"]);
    }

    #[test]
    fn a_scheme_without_a_host_is_not_a_link() {
        assert!(scan_urls(b"\"http:// and https://x \"").is_empty());
    }

    #[test]
    fn slack_thread_link_yields_message_and_thread_keys() {
        let k = canonical_keys("acme.slack.com/archives/c01abcdef/p1733812399000200?thread_ts=1733812345.123456&cid=c01abcdef");
        assert_eq!(k, vec!["slack:c01abcdef/1733812399.000200", "slack:c01abcdef/1733812345.123456"]);
    }

    #[test]
    fn slack_client_link_yields_its_thread() {
        let k = canonical_keys("app.slack.com/client/t0123/c01abcdef/thread/c01abcdef-1733812345.123456");
        assert_eq!(k, vec!["slack:c01abcdef/1733812345.123456"]);
    }

    #[test]
    fn github_pull_and_issue_links_share_one_key() {
        assert_eq!(canonical_keys("github.com/acme/app/pull/12/files"), vec!["gh:acme/app#12"]);
        assert_eq!(canonical_keys("github.com/acme/app/issues/12#issuecomment-1"), vec!["gh:acme/app#12"]);
        assert!(canonical_keys("github.com/acme/app/blob/main/x.ts").is_empty());
        assert!(canonical_keys("notgithub.com/acme/app/pull/12").is_empty());
    }

    #[test]
    fn a_slack_tool_call_without_a_url_still_yields_its_thread() {
        let line = br#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__plugin_slack_slack__slack_read_thread","input":{"channel_id":"C01ABCDEF","message_ts":"1733812345.123456"}}]}}"#;
        assert_eq!(link_terms(line), vec!["slack:c01abcdef/1733812345.123456"]);
    }

    #[test]
    fn a_non_slack_tool_with_the_same_keys_is_ignored() {
        let line = br#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"other_tool","input":{"channel_id":"C01ABCDEF","thread_ts":"1733812345.123456","note":"slack"}}]}}"#;
        assert!(link_terms(line).is_empty());
    }

    #[test]
    fn terms_are_deduplicated_and_capped() {
        let mut s = String::from("{\"t\":\"");
        for i in 0..200 {
            s.push_str(&format!("https://example.com/{i} https://example.com/{i} "));
        }
        s.push_str("\"}");
        let t = link_terms(s.as_bytes());
        assert_eq!(t.len(), MAX_TERMS_PER_LINE);
        let uniq: BTreeSet<_> = t.iter().collect();
        assert_eq!(uniq.len(), t.len());
    }

    #[test]
    fn a_pasted_thread_link_queries_the_thread_key() {
        assert_eq!(
            parse_link_query("https://acme.slack.com/archives/C01ABCDEF/p1733812399000200?thread_ts=1733812345.123456&cid=C01ABCDEF"),
            LinkQuery::Keys(vec!["slack:c01abcdef/1733812345.123456".into()])
        );
        assert_eq!(
            parse_link_query("https://acme.slack.com/archives/C01ABCDEF/p1733812345123456"),
            LinkQuery::Keys(vec!["slack:c01abcdef/1733812345.123456".into()])
        );
    }

    #[test]
    fn references_and_fragments_parse_to_keys_or_substrings() {
        assert_eq!(parse_link_query("acme/app#12"), LinkQuery::Keys(vec!["gh:acme/app#12".into()]));
        assert_eq!(parse_link_query("https://github.com/acme/app/pull/12"), LinkQuery::Keys(vec!["gh:acme/app#12".into()]));
        assert_eq!(
            parse_link_query("slack:C01ABCDEF/1733812345.123456"),
            LinkQuery::Keys(vec!["slack:c01abcdef/1733812345.123456".into()])
        );
        assert_eq!(parse_link_query("p1733812345123456"), LinkQuery::Substring("1733812345.123456".into()));
        assert_eq!(parse_link_query("C0123ABCD"), LinkQuery::Substring("c0123abcd".into()));
        assert_eq!(parse_link_query("slack"), LinkQuery::Substring("slack".into()));
    }
}
