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

/// More than this many distinct written links on one line (a web search
/// result, a long list of links) and the rest are dropped: such a line is
/// rarely what the user is looking for, and it would bloat the index.
pub const MAX_LINKS_PER_LINE: usize = 64;
/// The same for canonical keys from tool calls and links. Counted apart from
/// the written links, so a line full of keys cannot push its links out.
pub const MAX_KEYS_PER_LINE: usize = 64;
/// The message timestamps of a Slack read's result, each the key of a thread
/// someone may later paste: all of them are kept (a channel read returns a
/// few hundred at most); this bound is only against a pathological line.
pub const MAX_RESULT_KEYS_PER_LINE: usize = 5000;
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

/// The link at the start of `s` (its scheme already removed): up to the first
/// byte that ends a URL, without trailing sentence punctuation. Both sides
/// cut with it — the indexed line (`scan_urls`) and a searched value
/// (`parse_link_query`) — so a link pasted with its sentence's full stop is
/// the link the index holds. Pure.
fn url_body(s: &[u8]) -> &[u8] {
    let mut body = &s[..s.iter().position(|&b| ends_url(b)).unwrap_or(s.len())];
    while let Some((b'.' | b',' | b':' | b';' | b'!' | b'?' | b'*' | b'_', rest)) = body.split_last() {
        body = rest;
    }
    body
}

/// Every `http://` / `https://` link in the bytes (the scheme in any case),
/// scheme removed, trailing sentence punctuation trimmed, lowercased. Pure.
pub fn scan_urls(line: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = memchr::memmem::find(&line[from..], b"://") {
        let before = &line[from..from + i];
        let body_start = from + i + 3;
        from = body_start;
        let is_scheme = |s: &[u8]| before.len() >= s.len() && before[before.len() - s.len()..].eq_ignore_ascii_case(s);
        if !is_scheme(b"http") && !is_scheme(b"https") {
            continue;
        }
        let body = url_body(&line[body_start..]);
        from = body_start + body.len();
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

/// A pull request or issue number: digits with no leading zero, as GitHub
/// writes it — `#012` names nothing, so it must not be read as `#12`. The one
/// rule for links, references and `gh` commands. Pure.
fn is_gh_number(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('0') && s.bytes().all(|c| c.is_ascii_digit())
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
            && is_gh_number(segs[3])
        {
            out.push(format!("gh:{}/{}#{}", segs[0], segs[1], segs[3]));
        }
    }
    out
}

/// What the tool calls on one line say about links (`tool_calls`).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ToolCalls {
    /// Canonical keys named by the calls' inputs: `slack:<channel>/<ts>`
    /// (a Slack call with a channel and a ts) and `gh:<owner>/<repo>#<n>`
    /// (a `gh` command in any string of the input).
    pub keys: Vec<String>,
    /// `(tool_use_id, channel)` of every Slack call that names a channel:
    /// the result of that call is about that channel (`LineLinker`).
    pub slack_channels: Vec<(String, String)>,
}

/// Verbs of `gh pr` / `gh issue` that take the number as their argument.
const GH_VERBS: &[&str] = &[
    "view", "diff", "checks", "comment", "edit", "merge", "close", "reopen", "ready", "review", "checkout",
    "develop", "lock", "unlock", "pin", "unpin", "transfer", "delete", "status",
];

/// Whether a `gh pr|issue <verb>` flag stands alone (`--web`) rather than
/// taking the next token as its value (gh 2.102's help). A flag not listed
/// counts as taking one: a number after it is then not read as the pull
/// request's, which can miss a key but never makes a wrong one. The short
/// ones depend on the verb: `-c` is `--comments` for `view` and a comment's
/// text for `close`. Pure.
fn gh_flag_stands_alone(verb: &str, flag: &str) -> bool {
    if flag.starts_with("--") {
        return match flag {
            "--comment" => verb == "review",
            _ => matches!(
                flag,
                "--admin" | "--allow-escape-sequences" | "--approve" | "--auto" | "--checkout" | "--comments"
                    | "--conflict-status" | "--create-if-none" | "--delete-branch" | "--delete-last" | "--detach"
                    | "--disable-auto" | "--edit-last" | "--editor" | "--fail-fast" | "--force" | "--help" | "--list"
                    | "--merge" | "--name-only" | "--patch" | "--rebase" | "--recurse-submodules"
                    | "--remove-milestone" | "--remove-parent" | "--remove-type" | "--request-changes" | "--required"
                    | "--squash" | "--undo" | "--watch" | "--web" | "--yes"
            ),
        };
    }
    let alone = match verb {
        "view" => "cw",
        "diff" | "checks" => "w",
        "comment" => "ew",
        "merge" => "dmrs",
        "close" => "d",
        "review" => "acr",
        "checkout" => "f",
        "status" => "c",
        "develop" => "cl",
        _ => "",
    };
    // `-sd` is `-s -d`.
    flag.len() > 1 && flag[1..].chars().all(|c| alone.contains(c))
}

/// The number a `gh pr|issue <verb> …` command acts on: the first argument
/// that is a number (`12` or `#12`) and is not a flag's value. Pure.
fn gh_pr_number(seg: &str) -> Option<String> {
    let toks: Vec<&str> = seg.split_whitespace().collect();
    let at = toks.windows(3).position(|w| {
        w[0] == "gh" && (w[1] == "pr" || w[1] == "issue") && GH_VERBS.contains(&w[2])
    })?;
    let verb = toks[at + 2];
    let mut prev_flag = false;
    for t in &toks[at + 3..] {
        let t = t.trim_matches(|c| c == '\'' || c == '"');
        if t.starts_with('-') {
            // `--flag value` takes the next token; `--flag=value` and a flag
            // with no value do not.
            prev_flag = !t.contains('=') && !gh_flag_stands_alone(verb, t);
            continue;
        }
        let n = t.strip_prefix('#').unwrap_or(t);
        if !prev_flag && n.len() <= 7 && is_gh_number(n) {
            return Some(n.to_string());
        }
        prev_flag = false;
    }
    None
}

fn gh_repo_flag() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(r#"(?:--repo|-R)[=\s]+['"]?([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)"#).expect("repo regex")
    })
}

fn gh_api_path() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(r"\bgh\s+api\b[^|;&\n]*?/?repos/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/(?:pulls|issues)/([1-9]\d{0,6})\b")
            .expect("gh api regex")
    })
}

/// `gh:<owner>/<repo>#<n>` for every `gh pr|issue <verb> <n> --repo o/r`
/// (or `-R o/r`) and `gh api repos/o/r/(pulls|issues)/<n>` in a command.
/// Commands are cut at `|`, `;`, `&&` and newlines first, so a number and a
/// repo from two different commands are never paired. A `gh pr view 12` with
/// no repo is skipped: which repo it meant depends on the working directory.
/// Pure.
pub fn gh_command_keys(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    for seg in command.split(['|', ';', '\n']).flat_map(|s| s.split("&&")) {
        if !seg.contains("gh ") {
            continue;
        }
        for c in gh_api_path().captures_iter(seg) {
            out.push(format!("gh:{}/{}#{}", c[1].to_ascii_lowercase(), c[2].to_ascii_lowercase(), &c[3]));
        }
        let Some(repo) = gh_repo_flag().captures(seg) else { continue };
        if let Some(n) = gh_pr_number(seg) {
            out.push(format!(
                "gh:{}/{}#{}",
                repo[1].to_ascii_lowercase(),
                repo[2].trim_end_matches(".git").to_ascii_lowercase(),
                n
            ));
        }
    }
    out
}

fn strings_of<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
    match v {
        Value::String(s) => out.push(s),
        Value::Array(a) => a.iter().for_each(|x| strings_of(x, out)),
        Value::Object(o) => o.values().for_each(|x| strings_of(x, out)),
        _ => {}
    }
}

/// The tool calls on one line: Slack calls (channel, ts) and `gh` commands.
/// Parses the line only when it can hold one of them. Pure.
pub fn tool_calls(line: &[u8]) -> ToolCalls {
    let mut out = ToolCalls::default();
    let has = |n: &[u8]| memchr::memmem::find(line, n).is_some();
    if !has(b"\"tool_use\"") {
        return out;
    }
    let slack = has(b"slack") && has(b"channel");
    let gh = has(b"gh ");
    if !slack && !gh {
        return out;
    }
    let Ok(v) = serde_json::from_slice::<Value>(line) else { return out };
    let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) else { return out };
    for b in blocks {
        if b.get("type").and_then(Value::as_str) != Some("tool_use") {
            continue;
        }
        let Some(input) = b.get("input") else { continue };
        let name = b.get("name").and_then(Value::as_str).unwrap_or("");
        if gh {
            let mut strs = Vec::new();
            strings_of(input, &mut strs);
            for s in strs {
                out.keys.extend(gh_command_keys(s));
            }
        }
        if !slack || !name.to_ascii_lowercase().contains("slack") {
            continue;
        }
        let ch = ["channel_id", "channel"].iter().find_map(|k| input.get(*k).and_then(Value::as_str));
        let Some(ch) = ch.filter(|c| is_channel_id(c)) else { continue };
        let ch = ch.to_ascii_lowercase();
        for k in ["thread_ts", "message_ts", "ts"] {
            if let Some(ts) = input.get(k).and_then(Value::as_str).filter(|t| is_ts(t)) {
                out.keys.push(format!("slack:{ch}/{ts}"));
            }
        }
        if let Some(id) = b.get("id").and_then(Value::as_str) {
            out.slack_channels.push((id.to_string(), ch));
        }
    }
    out
}

/// Every `"tool_use_id":"<id>"` on the line (the results it carries).
fn tool_result_ids(line: &[u8]) -> Vec<&str> {
    let key = b"\"tool_use_id\":\"";
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = memchr::memmem::find(&line[from..], key) {
        let at = from + i + key.len();
        let Some(len) = memchr::memchr(b'"', &line[at..]) else { break };
        if let Ok(s) = std::str::from_utf8(&line[at..at + len]) {
            out.push(s);
        }
        from = at + len;
    }
    out
}

/// Every Slack ts (`1733812345.123456`) in the bytes, not part of a longer
/// number. Pure.
fn scan_ts(line: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(d) = memchr::memchr(b'.', &line[i..]) {
        let dot = i + d;
        i = dot + 1;
        if dot < 10 || dot + 7 > line.len() {
            continue;
        }
        let (a, b) = (&line[dot - 10..dot], &line[dot + 1..dot + 7]);
        let before_ok = dot == 10 || !line[dot - 11].is_ascii_digit();
        let after_ok = dot + 7 == line.len() || !line[dot + 7].is_ascii_digit();
        if before_ok && after_ok && a.iter().all(u8::is_ascii_digit) && b.iter().all(u8::is_ascii_digit) {
            out.push(format!("{}.{}", std::str::from_utf8(a).unwrap_or(""), std::str::from_utf8(b).unwrap_or("")));
        }
    }
    out
}

/// Calls whose result is waited for: at most this many are remembered.
const MAX_PENDING_CALLS: usize = 256;

/// Link terms line by line through one transcript, remembering the Slack
/// calls that named a channel so their RESULT's message timestamps become
/// `slack:<channel>/<ts>` keys (a channel read returns many messages, each a
/// thread someone may later paste a link to). An update that ends between a
/// call and its result hands `into_pending` to the next one (`FileState`),
/// which continues from it: a live session is updated while its calls run.
#[derive(Default)]
pub struct LineLinker {
    pending: Vec<(String, String)>,
}

impl LineLinker {
    /// Continue a transcript where an earlier read stopped.
    pub fn resume(pending: Vec<(String, String)>) -> LineLinker {
        LineLinker { pending }
    }

    /// The calls still waiting for their result: `(tool_use_id, channel)`.
    pub fn into_pending(self) -> Vec<(String, String)> {
        self.pending
    }

    pub fn terms(&mut self, line: &[u8]) -> Vec<String> {
        let mut result_keys: BTreeSet<String> = BTreeSet::new();
        let mut keys: BTreeSet<String> = BTreeSet::new();
        let mut links: BTreeSet<String> = BTreeSet::new();
        let calls = tool_calls(line);
        keys.extend(calls.keys);
        for c in calls.slack_channels {
            if self.pending.len() >= MAX_PENDING_CALLS {
                self.pending.remove(0);
            }
            self.pending.push(c);
        }
        if !self.pending.is_empty() && memchr::memmem::find(line, b"\"tool_result\"").is_some() {
            for id in tool_result_ids(line) {
                if let Some(at) = self.pending.iter().position(|(p, _)| p == id) {
                    let (_, ch) = self.pending.remove(at);
                    for ts in scan_ts(line) {
                        result_keys.insert(format!("slack:{ch}/{ts}"));
                    }
                }
            }
        }
        for u in scan_urls(line) {
            for k in canonical_keys(&u) {
                keys.insert(k);
            }
            links.insert(u);
        }
        let mut out: Vec<String> = result_keys.into_iter().take(MAX_RESULT_KEYS_PER_LINE).collect();
        let kept: BTreeSet<String> = out.iter().cloned().collect();
        out.extend(keys.into_iter().filter(|k| !kept.contains(k)).take(MAX_KEYS_PER_LINE));
        out.extend(links.into_iter().take(MAX_LINKS_PER_LINE));
        out
    }
}

/// Every link term on one line, deduplicated: a Slack read's timestamps,
/// then at most `MAX_KEYS_PER_LINE` other keys, then at most
/// `MAX_LINKS_PER_LINE` written links (keys first: they are what a pasted
/// link is matched by). Pure:
/// no memory of earlier lines (see `LineLinker`).
#[cfg_attr(not(test), allow(dead_code))]
pub fn link_terms(line: &[u8]) -> Vec<String> {
    LineLinker::default().terms(line)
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

/// Whether a value with no scheme starts with a host: `example.com/a`,
/// `localhost:3000`, not `acme/app`. Pure.
fn starts_with_host(v: &str) -> bool {
    let host = v.split(['/', '?', '#']).next().unwrap_or("");
    let name = match host.rsplit_once(':') {
        Some((name, port)) if !port.is_empty() && port.bytes().all(|c| c.is_ascii_digit()) => name,
        _ => host,
    };
    let is_label = |l: &str| !l.is_empty() && l.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-');
    name == "localhost" || (name.contains('.') && name.split('.').all(is_label))
}

/// The key of a (lowercased) reference: `slack:<channel>/<ts>`,
/// `owner/repo#12` or `gh:owner/repo#12`. Pure.
fn reference_key(v: &str) -> Option<String> {
    if let Some((c, t)) = v.strip_prefix("slack:").and_then(|r| r.split_once('/')) {
        if is_channel_id(c) && is_ts(t) {
            return Some(v.to_string());
        }
    }
    let (repo, n) = v.strip_prefix("gh:").unwrap_or(v).split_once('#')?;
    let (owner, name) = repo.split_once('/')?;
    (!owner.is_empty() && !name.is_empty() && !name.contains('/') && is_gh_number(n))
        .then(|| format!("gh:{owner}/{name}#{n}"))
}

/// A (trimmed, lowercased) `link:` value without the punctuation of the
/// sentence it was pasted with. A link (with a scheme, or starting with a
/// host) or a reference ends where an indexed link does (`url_body`); any
/// other value is a substring and is kept as typed. `trimLink` in
/// src/search-result-snippets.ts is the same rule for the Find box, and
/// `fixtures/link-value-cases.json` tests both. Pure.
fn cut_link_value(v: &str) -> &str {
    let scheme = ["https://", "http://"].iter().find(|s| v.starts_with(*s)).map_or(0, |s| s.len());
    let cut = &v[..scheme + url_body(&v.as_bytes()[scheme..]).len()];
    if scheme > 0 || starts_with_host(cut) || reference_key(cut).is_some() {
        cut
    } else {
        v
    }
}

/// Parse one `link:` value. Pure.
pub fn parse_link_query(raw: &str) -> LinkQuery {
    let lower = raw.trim().to_ascii_lowercase();
    let v = cut_link_value(&lower);
    let body = v.strip_prefix("https://").or_else(|| v.strip_prefix("http://")).unwrap_or(v);
    // Cut as the indexed links are (`scan_urls`), or a pasted link longer
    // than that would match nothing.
    let mut end = body.len().min(MAX_LINK_LEN);
    while !body.is_char_boundary(end) {
        end -= 1;
    }
    let body = &body[..end];
    let keys = canonical_keys(body);
    if !keys.is_empty() {
        // A thread link also names its reply; the THREAD is what to find.
        let thread = query_param(body, "thread_ts").filter(|t| is_ts(t));
        if let (Some(t), true) = (thread, keys.len() > 1) {
            return LinkQuery::Keys(keys.into_iter().filter(|k| k.ends_with(t)).collect());
        }
        return LinkQuery::Keys(keys);
    }
    if let Some(key) = reference_key(v) {
        return LinkQuery::Keys(vec![key]);
    }
    // A bare ts with a dot (`1733812345.123456`) or a `p…` id: both forms.
    if let Some(ts) = ts_of_p(v) {
        return LinkQuery::Substring(ts);
    }
    // Without its scheme: the indexed links have none.
    LinkQuery::Substring(body.trim_end_matches('/').to_string())
}

/// The written links among a hit's terms that the query matched: for a
/// link or reference, those whose canonical keys include one of the query's;
/// for a substring, those that contain it. Keys (`slack:` / `gh:`) are not
/// written links. Pure.
pub fn written_matches<'a>(terms: &'a [String], lq: &LinkQuery) -> Vec<&'a str> {
    terms
        .iter()
        .filter(|t| !t.starts_with("slack:") && !t.starts_with("gh:"))
        .filter(|t| match lq {
            LinkQuery::Keys(ks) => canonical_keys(t).iter().any(|k| ks.contains(k)),
            LinkQuery::Substring(s) => t.contains(s.as_str()),
        })
        .map(String::as_str)
        .collect()
}

/// The commands of a shell string, as `gh_command_keys` cuts them (at `|`,
/// `;`, `&&` and newlines), as byte ranges with surrounding blanks trimmed.
fn command_spans(s: &str) -> Vec<std::ops::Range<usize>> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let (mut start, mut i) = (0, 0);
    while i <= b.len() {
        let cut = if i == b.len() {
            Some(1)
        } else if matches!(b[i], b'|' | b';' | b'\n') {
            Some(1)
        } else if b[i..].starts_with(b"&&") {
            Some(2)
        } else {
            None
        };
        match cut {
            Some(w) => {
                let seg = &s[start..i];
                let lead = seg.len() - seg.trim_start().len();
                let trimmed = seg.trim();
                if !trimmed.is_empty() {
                    out.push(start + lead..start + lead + trimmed.len());
                }
                i += w;
                start = i;
            }
            None => i += 1,
        }
    }
    out
}

/// The text around a link hit, so a result line can show the sentence the
/// link was written in rather than the link alone: the string on the hit's
/// transcript line (a message, a queued prompt, a tool result, a command)
/// that holds what matched, with the byte range of the match in it. Looks
/// for, in order:
/// 1. a written link that matched (`written`: lowercased, scheme-less terms,
///    from `written_matches`), the scheme taken in when it was written;
/// 2. for a GitHub key, the `gh` command that names it;
/// 3. for a Slack key, its ts inside longer text (a channel read's result);
/// 4. for a substring query, the substring.
///
/// A string that is the match and next to nothing else (a `url` field, a
/// `channel_id`) says nothing the link does not, and is skipped — except a
/// command, which IS the context. None when no string qualifies or the line
/// does not parse. Pure.
pub fn link_context(line: &[u8], written: &[&str], lq: &LinkQuery) -> Option<(String, std::ops::Range<usize>)> {
    let v: Value = serde_json::from_slice(line).ok()?;
    let mut strs = Vec::new();
    strings_of(&v, &mut strs);
    // More than the match: a few characters of other text around it.
    let says_more = |s: &str, r: &std::ops::Range<usize>| s[..r.start].trim().len() + s[r.end..].trim().len() >= 3;
    // to_ascii_lowercase keeps every byte offset and char boundary.
    let lower: Vec<String> = strs.iter().map(|s| s.to_ascii_lowercase()).collect();
    let found = |needle: &str, with_scheme: bool| -> Option<(String, std::ops::Range<usize>)> {
        if needle.is_empty() {
            return None;
        }
        for (s, l) in strs.iter().zip(&lower) {
            let mut from = 0;
            while let Some(i) = l[from..].find(needle) {
                let at = from + i;
                let mut start = at;
                if with_scheme {
                    if let Some(sch) = ["https://", "http://"].iter().find(|sch| l[..at].ends_with(*sch)) {
                        start = at - sch.len();
                    }
                }
                let r = start..at + needle.len();
                if says_more(s, &r) {
                    return Some((s.to_string(), r));
                }
                from = at + needle.len();
            }
        }
        None
    };
    for w in written {
        if let Some(c) = found(w, true) {
            return Some(c);
        }
    }
    match lq {
        LinkQuery::Keys(ks) => {
            for k in ks {
                if k.starts_with("gh:") {
                    for s in &strs {
                        if !s.contains("gh ") {
                            continue;
                        }
                        for r in command_spans(s) {
                            if gh_command_keys(&s[r.clone()]).iter().any(|g| g == k) {
                                return Some((s.to_string(), r));
                            }
                        }
                    }
                } else if let Some((_, ts)) = k.strip_prefix("slack:").and_then(|r| r.split_once('/')) {
                    if let Some(c) = found(ts, false) {
                        return Some(c);
                    }
                }
            }
            None
        }
        LinkQuery::Substring(sub) => found(sub, false),
    }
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
    fn a_scheme_in_any_case_starts_a_link() {
        assert_eq!(
            scan_urls(br#"{"t":"HTTPS://GitHub.com/acme/app/pull/12 and Http://example.com/A"}"#),
            vec!["github.com/acme/app/pull/12", "example.com/a"]
        );
        assert!(scan_urls(b"ftp://example.com/a and s3://example.com/b and ://example.com").is_empty());
        assert_eq!(link_terms(b"see HTTPS://github.com/acme/app/pull/12")[0], "gh:acme/app#12");
    }

    #[test]
    fn a_link_pasted_with_its_punctuation_is_the_indexed_link() {
        let key = LinkQuery::Keys(vec!["gh:acme/app#12".into()]);
        for q in [
            "https://github.com/acme/app/pull/12.",
            "HTTPS://github.com/acme/app/pull/12),",
            "github.com/acme/app/pull/12!",
            "acme/app#12,",
        ] {
            assert_eq!(parse_link_query(q), key, "{q}");
        }
        let thread = "https://acme.slack.com/archives/C01ABCDEF/p1733812399000200?thread_ts=1733812345.123456.";
        assert_eq!(parse_link_query(thread), LinkQuery::Keys(vec!["slack:c01abcdef/1733812345.123456".into()]));
        // The same cut as the indexed side, whatever the link.
        for written in ["https://docs.example.com/a/b?x=1.", "https://docs.example.com/a/b*).", "https://docs.example.com/a/b\u{ff0c}and"] {
            let LinkQuery::Substring(q) = parse_link_query(written) else { panic!("{written}") };
            assert_eq!(scan_urls(format!("see {written}").as_bytes()), vec![q], "{written}");
        }
        // A host alone is a link too.
        assert_eq!(parse_link_query("example.com."), LinkQuery::Substring("example.com".into()));
        // A bare word being typed keeps its last character.
        assert_eq!(parse_link_query("acme_"), LinkQuery::Substring("acme_".into()));
    }

    #[test]
    fn a_link_value_is_cut_as_the_shared_cases_say() {
        // src/search-result-snippets.test.ts runs the same file on `trimLink`.
        let cases: Vec<[String; 2]> =
            serde_json::from_str(include_str!("../fixtures/link-value-cases.json")).unwrap();
        assert!(!cases.is_empty());
        for [value, cut] in &cases {
            assert_eq!(cut_link_value(value), cut, "{value}");
        }
    }

    #[test]
    fn a_number_with_a_leading_zero_names_no_pull_request() {
        assert!(canonical_keys("github.com/acme/app/pull/012").is_empty());
        assert!(canonical_keys("github.com/acme/app/pull/0").is_empty());
        assert!(matches!(parse_link_query("acme/app#012"), LinkQuery::Substring(_)));
        assert!(matches!(parse_link_query("acme/app#0"), LinkQuery::Substring(_)));
        assert!(gh_command_keys("gh pr view 012 --repo acme/app").is_empty());
        assert!(gh_command_keys("gh api repos/acme/app/pulls/012").is_empty());
        assert_eq!(parse_link_query("acme/app#120"), LinkQuery::Keys(vec!["gh:acme/app#120".into()]));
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
        assert_eq!(t.len(), MAX_LINKS_PER_LINE);
        let uniq: BTreeSet<_> = t.iter().collect();
        assert_eq!(uniq.len(), t.len());
    }

    #[test]
    fn a_pasted_link_longer_than_the_indexed_cut_still_matches() {
        let long = format!("https://example.com/a?sig={}", "x".repeat(400));
        let terms = link_terms(format!("{{\"t\":\"{long}\"}}").as_bytes());
        assert_eq!(terms.len(), 1);
        match parse_link_query(&long) {
            LinkQuery::Substring(q) => assert!(terms[0].contains(&q), "query {} not in term", q.len()),
            other => panic!("{other:?}"),
        }
        // A scheme is not part of what is matched.
        assert_eq!(parse_link_query("https://docs.example.com/page/"), LinkQuery::Substring("docs.example.com/page".into()));
    }

    #[test]
    fn a_long_channel_read_keeps_every_timestamp_and_its_links() {
        let call = serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"r1",
            "name":"mcp__slack__slack_read_channel","input":{"channel_id":"C01ABCDEF"}}]}}).to_string();
        let mut body = String::new();
        for i in 0..300 {
            body.push_str(&format!("ts 1733800{i:03}.000100 msg\n"));
        }
        // Written links after the timestamps, and sorting after `slack:`.
        body.push_str("see https://zz.example.com/a and https://acme.slack.com/archives/C01ABCDEF/p1733899999000100");
        let result = serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"r1","content":body}]}}).to_string();
        let mut l = LineLinker::default();
        assert!(l.terms(call.as_bytes()).is_empty());
        let t = l.terms(result.as_bytes());
        for i in [0, 150, 299] {
            assert!(t.contains(&format!("slack:c01abcdef/1733800{i:03}.000100")), "ts {i}");
        }
        assert!(t.contains(&"zz.example.com/a".to_string()));
        assert!(t.contains(&"acme.slack.com/archives/c01abcdef/p1733899999000100".to_string()));
        assert!(t.contains(&"slack:c01abcdef/1733899999.000100".to_string()));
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

    fn bash(cmd: &str) -> String {
        serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":cmd}}]}}).to_string()
    }

    #[test]
    fn gh_commands_with_a_repo_name_their_pull_request() {
        assert_eq!(gh_command_keys("gh pr view 12 --repo Acme/App --json title"), vec!["gh:acme/app#12"]);
        assert_eq!(gh_command_keys("gh pr view --repo acme/app 12"), vec!["gh:acme/app#12"]);
        assert_eq!(gh_command_keys("gh issue view #7 -R acme/app"), vec!["gh:acme/app#7"]);
        assert_eq!(gh_command_keys("gh pr checks 12 --repo=acme/app"), vec!["gh:acme/app#12"]);
        assert_eq!(gh_command_keys("gh api repos/acme/app/pulls/12/comments --paginate"), vec!["gh:acme/app#12"]);
        assert_eq!(gh_command_keys("gh api -X PATCH /repos/acme/app/issues/3"), vec!["gh:acme/app#3"]);
    }

    #[test]
    fn a_gh_flag_without_a_value_does_not_hide_the_number() {
        for c in [
            "gh pr view --web 12 -R acme/app",
            "gh pr view -c 12 -R acme/app",
            "gh pr merge --squash --delete-branch 12 -R acme/app",
            "gh pr merge -sd 12 -R acme/app",
            "gh pr review --comment 12 -R acme/app",
            "gh pr checks --watch --interval 30 12 -R acme/app",
        ] {
            assert_eq!(gh_command_keys(c), vec!["gh:acme/app#12"], "{c}");
        }
        // The same letters take a value under another verb, and an unknown
        // flag is taken to have one.
        for c in [
            "gh pr checks --interval 30 -R acme/app",
            "gh pr close -c 12 -R acme/app",
            "gh pr close --comment 12 -R acme/app",
            "gh issue edit -m 12 -R acme/app",
            "gh pr view --someday 12 -R acme/app",
        ] {
            assert!(gh_command_keys(c).is_empty(), "{c}");
        }
    }

    #[test]
    fn gh_commands_that_name_no_single_pull_request_give_nothing() {
        // No repo: which one depends on the working directory.
        assert!(gh_command_keys("gh pr view 12").is_empty());
        // A flag's value is not the number; `list` acts on no number.
        assert!(gh_command_keys("gh pr list --limit 30 --repo acme/app").is_empty());
        assert!(gh_command_keys("gh pr view --json number --repo acme/app").is_empty());
        // A number and a repo from two commands are not paired.
        assert!(gh_command_keys("gh pr view 12 && gh repo view --repo acme/app").is_empty());
    }

    #[test]
    fn a_bash_tool_call_running_gh_yields_its_key() {
        assert_eq!(link_terms(bash("gh pr view 12 --repo acme/app | head").as_bytes()), vec!["gh:acme/app#12"]);
        // Not a tool call: prose that mentions a command is not parsed.
        let prose = serde_json::json!({"type":"user","message":{"content":"run gh pr view 12 --repo acme/app"}}).to_string();
        assert!(link_terms(prose.as_bytes()).is_empty());
    }

    #[test]
    fn a_slack_results_timestamps_pair_with_the_channel_its_call_named() {
        let call = serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"s1",
            "name":"mcp__plugin_slack_slack__slack_read_channel","input":{"channel_id":"C01ABCDEF"}}]}}).to_string();
        let other = serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"s2",
            "name":"Bash","input":{"command":"ls"}}]}}).to_string();
        let result = |id: &str| serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":id,
            "content":"=== Message from A (ts 1733812345.123456) ===\nhi\nMessage TS: 1733899999.000100; not a ts: 11733812345.1234567"}]}}).to_string();
        let mut l = LineLinker::default();
        assert!(l.terms(call.as_bytes()).is_empty());
        assert!(l.terms(other.as_bytes()).is_empty());
        assert!(l.terms(result("s2").as_bytes()).is_empty(), "a result of another call");
        assert_eq!(
            l.terms(result("s1").as_bytes()),
            vec!["slack:c01abcdef/1733812345.123456", "slack:c01abcdef/1733899999.000100"]
        );
        // Paired once: a second result with the same id is not the call's.
        assert!(l.terms(result("s1").as_bytes()).is_empty());
        // Without the call earlier in the stream: nothing to pair with.
        assert!(link_terms(result("s1").as_bytes()).is_empty());
    }

    use serde_json::json;

    /// `link_context` with the terms the index would hold for the line.
    fn context_of(line: &str, query: &str) -> Option<(String, String)> {
        let terms = link_terms(line.as_bytes());
        let lq = parse_link_query(query);
        let written = written_matches(&terms, &lq);
        link_context(line.as_bytes(), &written, &lq).map(|(s, r)| (s[r.clone()].to_string(), s))
    }

    #[test]
    fn a_link_hit_shows_the_sentence_it_was_written_in() {
        let url = "https://Acme.slack.com/archives/C01ABCDEF/p1733812399000200?thread_ts=1733812345.123456&cid=C01ABCDEF";
        let said = format!("can you check {url} and tell me why it failed");
        let line = json!({"type":"user","cwd":"/w/acme","message":{"role":"user","content":said}}).to_string();
        // Pasted as written, scheme and case included, whichever form is searched.
        for q in [url, "acme.slack.com/archives/c01abcdef", "https://acme.slack.com/archives/C01ABCDEF/p1733812345123456"] {
            let (hit, text) = context_of(&line, q).unwrap_or_else(|| panic!("no context for {q}"));
            assert_eq!(hit, url, "{q}");
            assert_eq!(text, said);
        }
        // A queued prompt (an `attachment` record) and an assistant message too.
        let queued = json!({"type":"attachment","attachment":{"type":"queued_command","prompt":said}}).to_string();
        assert_eq!(context_of(&queued, url).unwrap().1, said);
        let md = "Done: [#12](https://github.com/acme/app/pull/12) is merged.".to_string();
        let a = json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":md}]}}).to_string();
        let (hit, text) = context_of(&a, "acme/app#12").unwrap();
        assert_eq!(hit, "https://github.com/acme/app/pull/12");
        assert_eq!(text, md);
    }

    #[test]
    fn a_link_alone_in_its_field_is_no_context() {
        let line = json!({"type":"pr-link","prUrl":"https://github.com/acme/app/pull/12"}).to_string();
        assert!(context_of(&line, "acme/app#12").is_none());
        // A Slack call names the thread in two bare fields: no sentence to show.
        let call = json!({"type":"assistant","message":{"role":"assistant","content":[
            {"type":"tool_use","id":"t1","name":"slack_read_thread","input":{"channel_id":"C01ABCDEF","message_ts":"1733812345.123456"}}]}}).to_string();
        assert!(context_of(&call, "https://acme.slack.com/archives/C01ABCDEF/p1733812345123456").is_none());
        assert!(context_of("not json", "acme/app#12").is_none());
    }

    #[test]
    fn a_gh_command_and_a_channel_read_are_their_own_context() {
        let cmd = "cd /w/acme && gh pr view 12 --repo acme/app --json title | head -5";
        let call = json!({"type":"assistant","message":{"role":"assistant","content":[
            {"type":"tool_use","id":"t1","name":"Bash","input":{"command":cmd}}]}}).to_string();
        let (hit, text) = context_of(&call, "https://github.com/acme/app/pull/12").unwrap();
        assert_eq!(hit, "gh pr view 12 --repo acme/app --json title");
        assert_eq!(text, cmd);
        // A channel read's result: the message around the ts.
        let body = "=== Message from A (ts 1733812345.123456) ===\nthe deploy failed again";
        let res = json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t1","content":body}]}}).to_string();
        let lq = parse_link_query("https://acme.slack.com/archives/C01ABCDEF/p1733812345123456");
        let (s, r) = link_context(res.as_bytes(), &[], &lq).unwrap();
        assert_eq!(&s[r], "1733812345.123456");
        // A substring that only a key holds (a channel read): found in the text.
        let read = json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t1","content":"#deploys (C01ABCDEF): the deploy failed again"}]}}).to_string();
        let (s, r) = link_context(read.as_bytes(), &[], &parse_link_query("c01abcdef")).unwrap();
        assert_eq!(&s[r], "C01ABCDEF");
        // A substring: found where it was written.
        let t = json!({"type":"user","message":{"role":"user","content":"the docs at https://docs.example.com/page say so"}}).to_string();
        assert_eq!(context_of(&t, "docs.example").unwrap().0, "https://docs.example.com/page");
    }

    #[test]
    fn command_spans_cut_like_gh_command_keys() {
        let s = " a | b;c && d\n e ";
        let got: Vec<&str> = command_spans(s).into_iter().map(|r| &s[r]).collect();
        assert_eq!(got, ["a", "b", "c", "d", "e"]);
    }
}
