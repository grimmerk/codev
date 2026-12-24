//! What a transcript line SAYS: the Rust port of `messageFromLine`
//! (`src/cli/session-transcript.ts`), whose rules are in
//! `src/cli/transcript-record.ts`. The two must agree on every line, so both
//! are tested against the same fixture file, `fixtures/extraction-cases.json`
//! — add a case there, not to one side only.
//!
//! The rule, as the TypeScript states it: string content and `text` blocks
//! only, `<system-reminder>` blocks removed; what the user typed while a turn
//! ran (an `attachment`, `queued_command`) as well; a slash or `!` command as
//! one line; nothing from tool calls, tool results, thinking, progress
//! messages or images; nothing another sender wrote; no meta, sidechain or
//! compaction-summary records.
//!
//! Records are decoded with hand-written serde visitors rather than
//! `serde_json::Value`: most of a transcript's bytes are tool results inside
//! user records, and a `Value` would allocate every one of them only to throw
//! it away. The visitors skip what they do not need (`IgnoredAny`), so a
//! 50 MB tool-result line is scanned once and never copied.
//!
//! JavaScript semantics kept on purpose (each one a way the two could drift):
//! - a duplicated key: the LAST one wins, as in `JSON.parse`;
//! - truthiness of `isSidechain` / `isMeta` / `isCompactSummary` is JS's;
//! - `\s` and `trim()` use ECMAScript's whitespace set, not Unicode's
//!   (`U+FEFF` is whitespace to JS, `U+0085` is not);
//! - a lone UTF-16 surrogate escape (`\ud800`) parses in JS and is an error to
//!   serde_json, so such a line is retried with the lone escape replaced by
//!   `�` — the same character Node writes when it encodes the string.

use std::fmt;
use std::sync::OnceLock;

use regex::Regex;
use serde::de::{self, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    /// "user" or "assistant".
    pub role: &'static str,
    /// ISO time from the record, "" when it has none.
    pub timestamp: String,
    pub text: String,
}

/// One parsed line: the message it carries (if any) plus the two facts the
/// indexer wants from the same parse.
#[derive(Debug, Default)]
pub struct Extracted {
    pub message: Option<Message>,
    /// The record's `cwd`, when it is a string.
    pub cwd: Option<String>,
    /// `forkedFrom.sessionId`: the line is a `/branch` copy of that session's.
    pub forked_from: Option<String>,
    /// The record's `timestamp`, when it is a string — kept even when the
    /// record says nothing, for the line's link document (links.rs).
    pub timestamp: Option<String>,
    /// What kind of record the line is, for which lines may hold links
    /// (`links_allowed` in index.rs): its top-level `type` when a string,
    /// `isMeta` / `isSidechain` / `isCompactSummary` (JS truthiness), `origin.kind` (`peer`:
    /// a message another session sent in), and an `attachment` record's own
    /// `attachment.type`, `attachment.commandMode` and `attachment.origin.kind`.
    pub record_type: Option<String>,
    pub is_meta: bool,
    pub is_sidechain: bool,
    pub is_compact: bool,
    pub origin_kind: Option<String>,
    pub attachment_type: Option<String>,
    pub attachment_mode: Option<String>,
    pub attachment_origin_kind: Option<String>,
}

/// ECMAScript WhiteSpace + LineTerminator — what JS `\s` and `trim()` mean.
fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\u{0B}'
            | '\u{0C}'
            | '\r'
            | ' '
            | '\u{A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `findTag`: the first `<name …>…</name>` at or after `from`, as its start,
/// its end and its inner text.
fn find_tag<'a>(text: &'a str, name: &str, from: usize) -> Option<(usize, usize, &'a str)> {
    let open_mark = format!("<{name}");
    let close_mark = format!("</{name}>");
    let mut at = from;
    loop {
        let start = at + text[at..].find(&open_mark)?;
        let after = start + open_mark.len();
        match text[after..].chars().next() {
            Some(c) if c == '>' || is_js_ws(c) => {
                let open = after + text[after..].find('>')?;
                let close = open + text[open..].find(&close_mark)?;
                return Some((start, close + close_mark.len(), &text[open + 1..close]));
            }
            _ => at = start + 1,
        }
    }
}

/// `withoutTags`: the text without any `<name>…</name>` of these names.
fn without_tags(text: &str, names: &[&str]) -> String {
    let mut out = text.to_owned();
    for name in names {
        let mut kept = String::new();
        let mut from = 0;
        while let Some((start, end, _)) = find_tag(&out, name, from) {
            kept.push_str(&out[from..start]);
            from = end;
        }
        if from > 0 {
            kept.push_str(&out[from..]);
            out = kept;
        }
    }
    out
}

fn strip_reminders(text: &str) -> String {
    js_trim(&without_tags(text, &["system-reminder"])).to_owned()
}

fn tagged<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    find_tag(text, name, 0).map(|(_, _, inner)| js_trim(inner))
}

/// `HARNESS_TAGS`: what Claude Code writes as if the user had.
const HARNESS_TAGS: &[&str] = &[
    "command-name",
    "command-message",
    "command-args",
    "local-command-stdout",
    "local-command-stderr",
    "bash-stdout",
    "bash-stderr",
    "bash-input",
    "local-command-caveat",
    "system-reminder",
];

/// The tag a text opens with, after white space (`/^\s*<([a-z-]+)[\s>]/`).
fn opening_tag(text: &str) -> Option<&str> {
    let t = text.trim_start_matches(is_js_ws).strip_prefix('<')?;
    let end = t.find(|c: char| !(c.is_ascii_lowercase() || c == '-'))?;
    let next = t[end..].chars().next()?;
    (end > 0 && (next == '>' || is_js_ws(next))).then(|| &t[..end])
}

/// `harnessPieces`, as far as a message goes: `None` when the text is not the
/// harness's, else the command it stands for, if any. The tags must be the
/// WHOLE text: a prompt that quotes one and goes on is the user speaking.
fn harness_command(text: &str) -> Option<Option<String>> {
    let open = opening_tag(text)?;
    if !HARNESS_TAGS.contains(&open) || !js_trim(&without_tags(text, HARNESS_TAGS)).is_empty() {
        return None;
    }
    match open {
        "command-name" | "command-message" => {
            let name = tagged(text, "command-name").filter(|n| !n.is_empty())?;
            let line = format!("{name} {}", tagged(text, "command-args").unwrap_or(""));
            Some(Some(js_trim(&line).to_owned()))
        }
        "bash-input" => {
            let line = format!("! {}", tagged(text, "bash-input").unwrap_or(""));
            Some(Some(js_trim(&line).to_owned()))
        }
        "local-command-stdout" | "local-command-stderr" | "bash-stdout" | "bash-stderr" | "local-command-caveat" => {
            Some(None)
        }
        _ => None,
    }
}

/// `/^\[Request interrupted by user[^\]]*\]$/`
fn is_interruption(text: &str) -> bool {
    text.strip_prefix("[Request interrupted by user")
        .and_then(|rest| rest.strip_suffix(']'))
        .is_some_and(|rest| !rest.contains(']'))
}

/// `inputPieces`, as far as a message goes: what a `user` record's or a queued
/// prompt's text says in the user's name, or nothing.
fn input_text(raw: &str, origin_kind: &str, meta: bool, turn_origin: &str, mode: &str) -> Option<String> {
    let notification = || opening_tag(raw) == Some("task-notification");
    if mode == "task-notification" || (origin_kind != "human" && notification()) {
        return None;
    }
    // Never the user unless the record says so, or says nothing (older versions).
    if (!origin_kind.is_empty() && origin_kind != "human") || meta {
        return None;
    }
    if let Some(command) = harness_command(raw) {
        return command.filter(|c| !c.is_empty());
    }
    if origin_kind.is_empty() && (turn_origin == "system" || turn_origin == "scheduled") {
        return None;
    }
    let text = strip_reminders(raw);
    (!text.is_empty() && !is_interruption(&text)).then_some(text)
}

fn lone_surrogate() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // An escaped backslash first (so `\\ud800` — literal text — is left
    // alone), then a valid pair (kept), then a lone half (replaced).
    RE.get_or_init(|| {
        Regex::new(r"(\\\\)|(\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2})|(\\u[dD][89a-fA-F][0-9a-fA-F]{2})")
            .expect("surrogate regex")
    })
}

/// JavaScript truthiness of a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(true),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

// ---------------------------------------------------------------------------
// Visitors
// ---------------------------------------------------------------------------

/// The text a `message.content` holds, as `textOf` reads it.
#[derive(Default, Clone)]
enum Content {
    /// Not a string or an array — `textOf` gives ''.
    #[default]
    Other,
    Text(String),
    /// The `text` of every `{type:'text', text:<string>}` block, in order.
    Blocks(Vec<String>),
}

impl Content {
    fn text(self) -> String {
        match self {
            Content::Other => String::new(),
            Content::Text(s) => s,
            Content::Blocks(parts) => parts.join("\n"),
        }
    }
}

/// Visitor that accepts any JSON value and keeps nothing.
macro_rules! accept_scalars {
    ($ret:expr) => {
        fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
            Ok($ret)
        }
        fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
            Ok($ret)
        }
        fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
            Ok($ret)
        }
        fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
            Ok($ret)
        }
        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok($ret)
        }
        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok($ret)
        }
    };
}

/// One element of a content array: `Some(text)` for a text block.
struct BlockSeed;

impl<'de> DeserializeSeed<'de> for BlockSeed {
    type Value = Option<String>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        d.deserialize_any(BlockVisitor)
    }
}

struct BlockVisitor;

impl<'de> Visitor<'de> for BlockVisitor {
    type Value = Option<String>;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a content block")
    }
    accept_scalars!(None);
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(None)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut is_text = false;
        let mut text: Option<String> = None;
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "type" => {
                    let v: Value = map.next_value()?;
                    is_text = v.as_str() == Some("text");
                }
                "text" => {
                    let v: Value = map.next_value()?;
                    text = match v {
                        Value::String(s) => Some(s),
                        _ => None,
                    };
                }
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(if is_text { text } else { None })
    }
}

struct ContentSeed;

impl<'de> DeserializeSeed<'de> for ContentSeed {
    type Value = Content;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        d.deserialize_any(ContentVisitor)
    }
}

struct ContentVisitor;

impl<'de> Visitor<'de> for ContentVisitor {
    type Value = Content;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("message content")
    }
    accept_scalars!(Content::Other);
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok(Content::Text(v.to_owned()))
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
        Ok(Content::Text(v))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut parts = Vec::new();
        while let Some(item) = seq.next_element_seed(BlockSeed)? {
            if let Some(t) = item {
                parts.push(t);
            }
        }
        Ok(Content::Blocks(parts))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map.next_key::<IgnoredAny>()?.is_some() {
            map.next_value::<IgnoredAny>()?;
        }
        Ok(Content::Other)
    }
}

/// `message`: `Some(content)` when it is an object, `None` otherwise.
struct MessageSeed;

impl<'de> DeserializeSeed<'de> for MessageSeed {
    type Value = Option<Content>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        d.deserialize_any(MessageVisitor)
    }
}

struct MessageVisitor;

impl<'de> Visitor<'de> for MessageVisitor {
    type Value = Option<Content>;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a message")
    }
    accept_scalars!(None);
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
    // An array is an object to JS, with no `content` — the same as no text.
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Some(Content::Other))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut content = Content::Other;
        while let Some(key) = map.next_key::<String>()? {
            if key == "content" {
                content = map.next_value_seed(ContentSeed)?;
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(Some(content))
    }
}

#[derive(Default)]
struct Record {
    ty: Option<Value>,
    sidechain: bool,
    meta: bool,
    compact: bool,
    /// `None` = no `message` key; `Some(None)` = present but not an object.
    message: Option<Option<Content>>,
    timestamp: Option<Value>,
    cwd: Option<Value>,
    forked_from: Option<Value>,
    origin_kind: Option<String>,
    turn_origin: Option<Value>,
    /// A `system` record's own.
    subtype: Option<Value>,
    content: Option<Box<serde_json::value::RawValue>>,
    attachment: Option<Attachment>,
}

/// What an `attachment` record's payload is, and says.
#[derive(Default, Clone)]
struct Attachment {
    ty: Option<Value>,
    command_mode: Option<Value>,
    origin: Option<Value>,
    timestamp: Option<Value>,
    meta: bool,
    prompt: Content,
}

struct AttachmentVisitor;

impl<'de> Visitor<'de> for AttachmentVisitor {
    type Value = Attachment;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("an attachment")
    }
    accept_scalars!(Attachment::default());
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(Attachment::default())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Attachment::default())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut a = Attachment::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "type" => a.ty = lenient(map.next_value()?),
                "commandMode" => a.command_mode = lenient(map.next_value()?),
                "origin" => a.origin = lenient(map.next_value()?),
                "timestamp" => a.timestamp = lenient(map.next_value()?),
                // A value that will not decode (`1e400`) is a number to JS, and not zero.
                "isMeta" => a.meta = lenient(map.next_value()?).map_or(true, |v| truthy(&v)),
                "prompt" => a.prompt = map.next_value_seed(ContentSeed)?,
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(a)
    }
}

/// `origin.kind` of a raw `origin` value, when it is a string; older records
/// have the kind itself.
fn origin_kind(v: Option<&Value>) -> Option<String> {
    let v = v?;
    v.as_str().or_else(|| v.get("kind")?.as_str()).map(str::to_owned)
}

fn as_string(v: Option<&Value>) -> Option<String> {
    v?.as_str().map(str::to_owned)
}

struct AttachmentSeed;

impl<'de> DeserializeSeed<'de> for AttachmentSeed {
    type Value = Attachment;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        d.deserialize_any(AttachmentVisitor)
    }
}

struct RecordVisitor;

impl<'de> Visitor<'de> for RecordVisitor {
    type Value = Record;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a transcript record")
    }
    accept_scalars!(Record::default());
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(Record::default())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Record::default())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut r = Record::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "type" => r.ty = Some(map.next_value()?),
                "isSidechain" => r.sidechain = truthy(&map.next_value::<Value>()?),
                "isMeta" => r.meta = truthy(&map.next_value::<Value>()?),
                "isCompactSummary" => r.compact = truthy(&map.next_value::<Value>()?),
                "message" => r.message = Some(map.next_value_seed(MessageSeed)?),
                "timestamp" => r.timestamp = lenient(map.next_value()?),
                "cwd" => r.cwd = lenient(map.next_value()?),
                "forkedFrom" => r.forked_from = lenient(map.next_value()?),
                "turnOrigin" => r.turn_origin = lenient(map.next_value()?),
                "subtype" => r.subtype = lenient(map.next_value()?),
                "content" => r.content = Some(map.next_value()?),
                "attachment" => r.attachment = Some(map.next_value_seed(AttachmentSeed)?),
                "origin" => r.origin_kind = origin_kind(lenient(map.next_value()?).as_ref()),
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(r)
    }
}

/// A field that is read only when it has the expected type. JSON allows a
/// number too large for an f64 (`1e400`, `Infinity` to `JSON.parse`), which
/// serde_json refuses to decode: for these fields that would drop the whole
/// record, where the TypeScript just ignores the value. So the raw text is
/// taken and decoded separately; a value that will not decode counts as
/// "not a string / not an object", as in the TypeScript.
fn lenient(raw: Box<serde_json::value::RawValue>) -> Option<Value> {
    // The raw text was only scanned: a lone surrogate in it shows here.
    serde_json::from_str(raw.get()).ok().or_else(|| serde_json::from_str(&sanitize_lone_surrogates(raw.get())).ok())
}

fn parse_record(line: &str) -> Option<Record> {
    let mut de = serde_json::Deserializer::from_str(line);
    let r = de.deserialize_any(RecordVisitor).ok()?;
    de.end().ok()?;
    Some(r)
}

/// Replace every lone surrogate escape with `�`. Pure.
pub fn sanitize_lone_surrogates(line: &str) -> String {
    lone_surrogate()
        .replace_all(line, |c: &regex::Captures| {
            if c.get(3).is_some() {
                "\\ufffd".to_string()
            } else {
                c[0].to_string()
            }
        })
        .into_owned()
}

fn message_of(r: Record) -> Extracted {
    let cwd = match &r.cwd {
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    };
    let forked_from = r
        .forked_from
        .as_ref()
        .and_then(|f| f.get("sessionId"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    let timestamp = match &r.timestamp {
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    };
    let record_type = r.ty.as_ref().and_then(|v| v.as_str()).map(str::to_owned);
    let (is_meta, is_sidechain, is_compact, origin) = (r.meta, r.sidechain, r.compact, r.origin_kind.clone());
    let att = r.attachment.clone().unwrap_or_default();
    let attachment_type = as_string(att.ty.as_ref());
    let attachment_mode = as_string(att.command_mode.as_ref());
    let attachment_origin_kind = origin_kind(att.origin.as_ref());
    let base = |message: Option<Message>| Extracted {
        message,
        cwd: cwd.clone(),
        forked_from: forked_from.clone(),
        timestamp: timestamp.clone(),
        record_type: record_type.clone(),
        is_meta,
        is_sidechain,
        is_compact,
        origin_kind: origin.clone(),
        attachment_type: attachment_type.clone(),
        attachment_mode: attachment_mode.clone(),
        attachment_origin_kind: attachment_origin_kind.clone(),
    };
    let str_of = |v: &Option<Value>| as_string(v.as_ref()).unwrap_or_default();
    let turn_origin = str_of(&r.turn_origin);
    let said = if r.sidechain {
        None
    } else {
        match record_type.as_deref() {
            Some("attachment") if attachment_type.as_deref() == Some("queued_command") => input_text(
                &att.prompt.clone().text(),
                attachment_origin_kind.as_deref().unwrap_or(""),
                att.meta,
                "",
                attachment_mode.as_deref().unwrap_or(""),
            )
            .map(|t| ("user", t)),
            Some("system") if str_of(&r.subtype) == "local_command" => r
                .content
                .and_then(lenient)
                .and_then(|v| harness_command(v.as_str().unwrap_or("")))
                .flatten()
                .map(|t| ("user", t)),
            Some("user") if !r.compact => r
                .message
                .flatten()
                .and_then(|c| input_text(&c.text(), origin.as_deref().unwrap_or(""), r.meta, &turn_origin, ""))
                .map(|t| ("user", t)),
            Some("assistant") if !r.compact && !r.meta => r
                .message
                .flatten()
                .map(|c| strip_reminders(&c.text()))
                .filter(|t| !t.is_empty())
                .map(|t| ("assistant", t)),
            _ => None,
        }
    };
    // When it was typed, not when the turn took it (`timeOfRecord`).
    let typed_at = as_string(att.timestamp.as_ref()).filter(|t| !t.is_empty());
    let message = said.map(|(role, text)| Message {
        role,
        timestamp: typed_at.or_else(|| timestamp.clone()).unwrap_or_default(),
        text,
    });
    base(message)
}

/// The same cheap reject the TypeScript does before parsing: no record we
/// want can be on a line without one of these.
pub fn may_hold_message(line: &[u8]) -> bool {
    let has = |mark: &[u8]| memchr::memmem::find(line, mark).is_some();
    has(b"\"type\":\"user\"") || has(b"\"type\":\"assistant\"") || has(b"\"queued_command\"") || has(b"\"local_command\"")
}

/// One line → what it says (plus `cwd` / `forkedFrom`). Pure.
pub fn extract_line(line: &str) -> Extracted {
    if !may_hold_message(line.as_bytes()) {
        return Extracted::default();
    }
    parse_line(line)
}

/// `extract_line` without its cheap reject: any record. Pure.
pub fn parse_line(line: &str) -> Extracted {
    match parse_record(line) {
        Some(r) => message_of(r),
        None => {
            if line.contains("\\u") {
                let fixed = sanitize_lone_surrogates(line);
                if fixed != line {
                    if let Some(r) = parse_record(&fixed) {
                        return message_of(r);
                    }
                }
            }
            Extracted::default()
        }
    }
}

/// `messageFromLine`, exactly. Pure. (The indexer calls `extract_line`,
/// which also returns `cwd` and `forkedFrom`; this is the parity surface.)
#[cfg_attr(not(test), allow(dead_code))]
pub fn message_from_line(line: &str) -> Option<Message> {
    extract_line(line).message
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        line: String,
        expect: Option<Expect>,
    }

    #[derive(serde::Deserialize, Debug, PartialEq)]
    struct Expect {
        role: String,
        timestamp: String,
        text: String,
    }

    /// The fixture the TypeScript test (`session-transcript.test.ts`) also
    /// runs: one file, two implementations, so they cannot drift apart.
    #[test]
    fn shared_fixture_cases() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../fixtures/extraction-cases.json")).unwrap();
        assert!(cases.len() >= 20, "fixture too small: {}", cases.len());
        for c in cases {
            let got = message_from_line(&c.line).map(|m| Expect {
                role: m.role.to_string(),
                timestamp: m.timestamp,
                text: m.text,
            });
            assert_eq!(got, c.expect, "case: {}", c.name);
        }
    }

    #[test]
    fn keeps_cwd_and_fork_parent_even_without_a_message() {
        let e = extract_line(
            r#"{"type":"user","isMeta":true,"cwd":"/w/app","forkedFrom":{"sessionId":"p-1","messageUuid":"m"},"message":{"content":"x"}}"#,
        );
        assert!(e.message.is_none());
        assert_eq!(e.cwd.as_deref(), Some("/w/app"));
        assert_eq!(e.forked_from.as_deref(), Some("p-1"));
    }

    #[test]
    fn a_giant_tool_result_is_skipped_without_failing() {
        let big = "A".repeat(3_000_000);
        let line = format!(
            r#"{{"type":"user","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"t","content":"{big}"}}]}}}}"#
        );
        assert!(message_from_line(&line).is_none());
    }

    #[test]
    fn sanitize_leaves_pairs_and_escaped_backslashes() {
        assert_eq!(sanitize_lone_surrogates(r#"a\ud83d\ude00b"#), r#"a\ud83d\ude00b"#);
        assert_eq!(sanitize_lone_surrogates(r#"a\\ud800b"#), r#"a\\ud800b"#);
        assert_eq!(sanitize_lone_surrogates(r#"a\ud800b"#), r#"a\ufffdb"#);
        assert_eq!(sanitize_lone_surrogates(r#"a\udc00b"#), r#"a\ufffdb"#);
    }
}
