//! The index itself: schema, incremental update, search, stats.
//!
//! Layout of `--index <dir>` (created 0700 — it holds private text):
//!   <dir>/update.lock   held by a running `update`; a second one exits at once
//!   <dir>/checked-at    epoch ms of the last `update` that found nothing to do
//!   <dir>/tantivy/      the tantivy index; its commit payload is the per-file
//!                       state below, so documents and the state that says
//!                       which bytes they came from are committed atomically
//!                       — a crash can lose work, never duplicate or skip it.
//!
//! One document per spoken message (see `extract.rs` for what counts).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tantivy::collector::{Collector, SegmentCollector};
use tantivy::columnar::{Column, StrColumn};
use tantivy::query::{BooleanQuery, Occur, PhraseQuery, Query, RegexQuery, TermQuery};
use tantivy::schema::{
    Field, IndexRecordOption, Schema, TextFieldIndexing, TextOptions, Value as _, FAST, STORED, STRING,
};
use tantivy::snippet::SnippetGenerator;
use tantivy::tokenizer::TextAnalyzer;
use tantivy::{DocAddress, DocId, Index, IndexWriter, Score, SegmentOrdinal, SegmentReader, TantivyDocument, Term};

use crate::extract::{extract_line, may_hold_message, parse_line, Extracted};
use crate::links::{canonical_keys, link_context, parse_link_query, written_matches, LineLinker, LinkQuery};
use crate::time::parse_iso_ms;
use crate::tokenizer::{tokenize_counting_dropped, CodevTokenizer};

/// Bump when the schema, the tokenizer or the extraction rules change: an
/// index built under another version is rebuilt from scratch.
pub const SCHEMA_VERSION: u32 = 8;
const TOKENIZER: &str = "codev";

pub type Res<T> = Result<T, String>;

fn err<E: std::fmt::Display>(context: &str) -> impl Fn(E) -> String + '_ {
    move |e| format!("{context}: {e}")
}

#[derive(Clone, Copy)]
struct Fields {
    path: Field,
    session_id: Field,
    account: Field,
    project: Field,
    role: Field,
    ts: Field,
    ts_iso: Field,
    offset: Field,
    text: Field,
    links: Field,
    links_key: Field,
}

fn build_schema() -> (Schema, Fields) {
    let mut b = Schema::builder();
    let text_opts = TextOptions::default()
        .set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer(TOKENIZER)
                .set_index_option(IndexRecordOption::WithFreqsAndPositions),
        )
        .set_stored();
    let f = Fields {
        // The transcript's absolute path: what an update deletes by.
        path: b.add_text_field("path", STRING),
        session_id: b.add_text_field("session_id", STRING | STORED | FAST),
        account: b.add_text_field("account", STRING | STORED),
        project: b.add_text_field("project", STORED),
        role: b.add_text_field("role", STRING | STORED),
        ts: b.add_i64_field("ts", FAST | STORED),
        ts_iso: b.add_text_field("ts_iso", STORED),
        // Byte offset of the line in its transcript, for a later "jump to".
        // FAST too: link hits are listed in line order (`BySession`).
        offset: b.add_u64_field("offset", FAST | STORED),
        text: b.add_text_field("text", text_opts),
        // Link terms of the line (links.rs), each one whole and lowercased;
        // a document holds either `text` (a message) or `links`.
        links: b.add_text_field("links", STRING | STORED),
        // A link document's identity (`link_line_key`): repeats of one line
        // are counted once.
        links_key: b.add_u64_field("links_key", FAST),
    };
    (b.build(), f)
}

fn fields_of(schema: &Schema) -> Res<Fields> {
    let g = |n: &str| schema.get_field(n).map_err(|e| format!("schema: {e}"));
    Ok(Fields {
        path: g("path")?,
        session_id: g("session_id")?,
        account: g("account")?,
        project: g("project")?,
        role: g("role")?,
        ts: g("ts")?,
        ts_iso: g("ts_iso")?,
        offset: g("offset")?,
        text: g("text")?,
        links: g("links")?,
        links_key: g("links_key")?,
    })
}

// ---------------------------------------------------------------------------
// State (the commit payload)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub schema: u32,
    pub updated_at: i64,
    /// False when the last update stopped at its time limit with work left.
    pub complete: bool,
    pub roots: BTreeMap<String, String>,
    pub files: BTreeMap<String, FileState>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileState {
    /// Bytes seen through end of file on the last read.
    pub size: u64,
    pub mtime_ms: i64,
    pub ino: u64,
    /// Byte offset just past the last COMPLETE line indexed.
    pub offset: u64,
    /// FNV-1a of the `tail_len` bytes before `offset`: if they changed, the
    /// file was rewritten rather than appended to, and is indexed again.
    pub tail_len: u32,
    pub tail_hash: u64,
    pub session_id: String,
    pub account: String,
    pub project: String,
    pub messages: u64,
    /// Read from the transcript archive (`--archive`): the transcript itself
    /// is gone. `size` is then the archived copy's uncompressed size, and
    /// `mtime_ms` / `ino` are the archive file's.
    #[serde(default, skip_serializing_if = "is_false")]
    pub archived: bool,
    /// Sessions whose `/branch` copies this file's documents left out because
    /// the source transcript held them. Only true while that transcript is on
    /// disk: once it is not, this file is indexed again with its copies.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fork_parents: Vec<String>,
    /// Slack calls read before `offset` whose result was not there yet
    /// (`LineLinker`): `(tool_use_id, channel)`. The result is in the bytes
    /// the next update reads, its call is not.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_calls: Vec<(String, String)>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn iso(ms: i64) -> Value {
    if ms <= 0 {
        return Value::Null;
    }
    // civil_from_days (Hinnant), UTC.
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    Value::String(format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000
    ))
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

/// Create `dir` (and parents) and make it owner-only.
pub fn ensure_private_dir(dir: &Path) -> Res<()> {
    fs::create_dir_all(dir).map_err(err("create index dir"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(err("chmod index dir"))?;
    }
    Ok(())
}

fn tantivy_dir(index_dir: &Path) -> PathBuf {
    index_dir.join("tantivy")
}

fn register(index: &Index) {
    index.tokenizers().register(TOKENIZER, TextAnalyzer::from(CodevTokenizer));
}

fn read_state(index: &Index) -> Res<Option<State>> {
    let metas = index.load_metas().map_err(err("read index meta"))?;
    Ok(metas.payload.as_deref().and_then(|p| serde_json::from_str(p).ok()))
}

/// Open the index for writing, (re)creating it when it is missing or was
/// built under another `SCHEMA_VERSION`.
fn open_for_update(index_dir: &Path) -> Res<(Index, State, bool)> {
    let tdir = tantivy_dir(index_dir);
    if tdir.join("meta.json").exists() {
        if let Ok(index) = Index::open_in_dir(&tdir) {
            register(&index);
            if let Some(state) = read_state(&index)? {
                if state.schema == SCHEMA_VERSION {
                    return Ok((index, state, false));
                }
            } else if index.load_metas().map(|m| m.segments.is_empty()).unwrap_or(false) {
                // Created but never committed: nothing to lose.
                return Ok((index, State { schema: SCHEMA_VERSION, ..State::default() }, false));
            }
        }
        fs::remove_dir_all(&tdir).map_err(err("remove outdated index"))?;
    }
    ensure_private_dir(&tdir)?;
    let (schema, _) = build_schema();
    let index = Index::create_in_dir(&tdir, schema).map_err(err("create index"))?;
    register(&index);
    Ok((index, State { schema: SCHEMA_VERSION, ..State::default() }, true))
}

fn open_for_read(index_dir: &Path) -> Res<(Index, State)> {
    let tdir = tantivy_dir(index_dir);
    if !tdir.join("meta.json").exists() {
        return Err("no index yet — run `codev-index update` first".into());
    }
    let index = Index::open_in_dir(&tdir).map_err(err("open index"))?;
    register(&index);
    let state = read_state(&index)?.unwrap_or_default();
    if state.schema != SCHEMA_VERSION && !state.files.is_empty() {
        return Err(format!(
            "index was built by schema {} (this binary is {SCHEMA_VERSION}) — run update to rebuild",
            state.schema
        ));
    }
    Ok((index, state))
}

/// The state and a searcher over the SAME commit. Opening a reader reads the
/// index's metadata again, so an update that commits between reading the
/// state and opening the reader would pair one commit's state with another
/// commit's documents. The commit stamp is read before and after the reader
/// opens; if it moved, try again (a few times — updates commit seconds apart).
fn open_snapshot(index_dir: &Path) -> Res<(Index, State, tantivy::Searcher)> {
    let (index, _) = open_for_read(index_dir)?;
    let mut tries = 0;
    loop {
        tries += 1;
        let metas = index.load_metas().map_err(err("read index meta"))?;
        let searcher = index.reader().map_err(err("open reader"))?.searcher();
        let after = index.load_metas().map_err(err("read index meta"))?.opstamp;
        if metas.opstamp == after || tries >= 3 {
            let state: State =
                metas.payload.as_deref().and_then(|p| serde_json::from_str(p).ok()).unwrap_or_default();
            return Ok((index, state, searcher));
        }
    }
}

fn read_checked_at(index_dir: &Path) -> i64 {
    fs::read_to_string(index_dir.join("checked-at")).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

pub struct UpdateOpts {
    pub index_dir: PathBuf,
    /// (account label, that account's `projects` directory)
    pub roots: Vec<(String, PathBuf)>,
    /// (account label, that account's directory in the transcript archive:
    /// `<slug>/<sessionId>.jsonl.zst`). A transcript Claude Code deleted is
    /// kept in the index while its archived copy exists.
    pub archives: Vec<(String, PathBuf)>,
    pub max_seconds: Option<f64>,
    pub threads: usize,
}

struct Candidate {
    /// The transcript's path, also for an archived one (where it was, and
    /// where a restore puts it back): documents are deleted by it.
    path: String,
    account: String,
    session_id: String,
    size: u64,
    mtime_ms: i64,
    ino: u64,
    /// Set when the transcript is gone and this is its archived copy.
    archive: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    New,
    Append,
    Reindex,
}

struct Work<'a> {
    c: &'a Candidate,
    kind: Kind,
    prev: Option<FileState>,
}

struct Outcome {
    path: String,
    state: FileState,
    kind: Kind,
    added: u64,
    links_added: u64,
    fork_skipped: u64,
    bytes_read: u64,
}

fn stat_ino(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        0
    }
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Paths a walk could not list (a directory it could not read, an entry it
/// could not stat), as prefixes of the transcript paths under them: what the
/// index holds there is neither confirmed nor deleted this run.
#[derive(Default)]
struct Unscanned(Vec<PathBuf>);

impl Unscanned {
    /// The entries of `dir`, or None when it cannot be listed. A directory
    /// that does not exist is simply empty; any other error, or an entry the
    /// listing could not read, leaves `covers` unscanned.
    fn list(&mut self, dir: &Path, covers: &Path) -> Option<Vec<fs::DirEntry>> {
        let rd = match fs::read_dir(dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
            Err(_) => {
                self.0.push(covers.to_path_buf());
                return None;
            }
        };
        let mut out = Vec::new();
        for entry in rd {
            match entry {
                Ok(e) => out.push(e),
                Err(_) => {
                    self.0.push(covers.to_path_buf());
                    return None;
                }
            }
        }
        Some(out)
    }
    /// `fs::metadata`, noting `covers` when it fails for a reason other than
    /// the file having just gone.
    fn stat(&mut self, p: &Path, covers: &Path) -> Option<fs::Metadata> {
        match fs::metadata(p) {
            Ok(m) => Some(m),
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    self.0.push(covers.to_path_buf());
                }
                None
            }
        }
    }
    fn covers(&self, path: &str) -> bool {
        self.0.iter().any(|pre| Path::new(path).starts_with(pre))
    }
}

/// `<projects>/<slug>/<sessionId>.jsonl` — one level of slug directories.
/// Sub-agent transcripts (`<slug>/<sessionId>/subagents/…`) are sidechain
/// traffic and are not walked.
fn walk(roots: &[(String, PathBuf)], unscanned: &mut Unscanned) -> Vec<Candidate> {
    let mut out = Vec::new();
    for (label, root) in roots {
        let Some(slugs) = unscanned.list(root, root) else { continue };
        for slug in slugs {
            let slug_path = slug.path();
            match slug.file_type() {
                Ok(t) if t.is_dir() => {}
                Ok(_) => continue,
                Err(_) => {
                    unscanned.0.push(slug_path);
                    continue;
                }
            }
            let Some(files) = unscanned.list(&slug_path, &slug_path) else { continue };
            for f in files {
                let p = f.path();
                if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                    continue;
                }
                let Some(meta) = unscanned.stat(&p, &p) else { continue };
                if !meta.is_file() {
                    continue;
                }
                let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else { continue };
                out.push(Candidate {
                    path: p.to_string_lossy().into_owned(),
                    account: label.clone(),
                    session_id: stem.to_string(),
                    size: meta.len(),
                    mtime_ms: mtime_ms(&meta),
                    ino: stat_ino(&meta),
                    archive: None,
                });
            }
        }
    }
    out
}

pub const ARCHIVE_SUFFIX: &str = ".jsonl.zst";

/// The archived copies (`<archive>/<slug>/<sessionId>.jsonl.zst`) of
/// transcripts that are not on disk, as candidates at the transcript's own
/// path. `size` is the uncompressed size the zstd frame header records, or
/// `u64::MAX` when it records none (never equal to an indexed size, so such
/// a copy is read again rather than trusted).
fn walk_archives(
    roots: &[(String, PathBuf)],
    archives: &[(String, PathBuf)],
    on_disk: &HashSet<String>,
    unscanned: &mut Unscanned,
) -> Vec<Candidate> {
    let mut out = Vec::new();
    for (label, archive) in archives {
        // An archive with no root of the same label has nowhere to map to.
        let Some((_, root)) = roots.iter().find(|(l, _)| l == label) else { continue };
        // A copy that cannot be listed may still exist: what it would keep
        // is left alone, under the transcript paths it maps to.
        let Some(slugs) = unscanned.list(archive, root) else { continue };
        for slug in slugs {
            let covers = root.join(slug.file_name());
            match slug.file_type() {
                Ok(t) if t.is_dir() => {}
                Ok(_) => continue, // account.json
                Err(_) => {
                    unscanned.0.push(covers);
                    continue;
                }
            }
            let Some(files) = unscanned.list(&slug.path(), &covers) else { continue };
            for f in files {
                let name = f.file_name();
                let Some(name) = name.to_str() else { continue };
                let Some(sid) = name.strip_suffix(ARCHIVE_SUFFIX) else { continue };
                if sid.is_empty() || sid.contains('.') {
                    continue; // not a session id
                }
                let path = covers.join(format!("{sid}.jsonl")).to_string_lossy().into_owned();
                if on_disk.contains(&path) {
                    continue; // the transcript itself is read
                }
                let zst = f.path();
                let Some(meta) = unscanned.stat(&zst, Path::new(&path)) else { continue };
                if !meta.is_file() {
                    continue;
                }
                out.push(Candidate {
                    path,
                    account: label.clone(),
                    session_id: sid.to_string(),
                    size: zstd_content_size(&zst).unwrap_or(u64::MAX),
                    mtime_ms: mtime_ms(&meta),
                    ino: stat_ino(&meta),
                    archive: Some(zst.to_string_lossy().into_owned()),
                });
            }
        }
    }
    out
}

/// The uncompressed size a zstd frame header records (Frame_Content_Size,
/// RFC 8878 §3.1.1.1), or None when it records none or `head` is not a zstd
/// frame. The archiver pledges the size, so its files always record it; the
/// same parse is `zstdContentSize` in src/cli/transcript-archive.ts.
pub fn zstd_frame_content_size(head: &[u8]) -> Option<u64> {
    if head.len() < 6 || head[..4] != [0x28, 0xb5, 0x2f, 0xfd] {
        return None;
    }
    let fhd = head[4];
    let fcs_flag = fhd >> 6;
    let single_segment = (fhd >> 5) & 1 == 1;
    let dict_id_bytes = [0usize, 1, 2, 4][(fhd & 3) as usize];
    let pos = 5 + usize::from(!single_segment) + dict_id_bytes;
    let fcs_bytes = [usize::from(single_segment), 2, 4, 8][fcs_flag as usize];
    if fcs_bytes == 0 || head.len() < pos + fcs_bytes {
        return None;
    }
    let b = &head[pos..pos + fcs_bytes];
    Some(match fcs_bytes {
        1 => b[0] as u64,
        2 => u16::from_le_bytes([b[0], b[1]]) as u64 + 256,
        4 => u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as u64,
        _ => u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]),
    })
}

fn zstd_content_size(p: &Path) -> Option<u64> {
    let mut head = [0u8; 18];
    let mut f = File::open(p).ok()?;
    let mut n = 0;
    while n < head.len() {
        match f.read(&mut head[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(_) => return None,
        }
    }
    zstd_frame_content_size(&head[..n])
}

fn tail_matches(path: &str, prev: &FileState) -> bool {
    if prev.tail_len == 0 {
        return prev.offset == 0;
    }
    let Ok(mut f) = File::open(path) else { return false };
    let start = prev.offset - prev.tail_len as u64;
    if f.seek(SeekFrom::Start(start)).is_err() {
        return false;
    }
    let mut buf = vec![0u8; prev.tail_len as usize];
    f.read_exact(&mut buf).is_ok() && fnv1a(&buf) == prev.tail_hash
}

// The last complete line, or its last 4 KB: a line carries its own uuid and
// timestamp, so two different lines practically never share it. (A fixed
// 64-byte tail did not do: every line of a transcript ends in the same
// `sessionId` / `version` / `gitBranch` keys.)
const TAIL_BYTES: usize = 4096;

/// Index one file from its recorded offset (or from 0), adding documents
/// through the shared writer. Stops at the last complete line.
fn index_file(
    writer: &IndexWriter,
    f: Fields,
    w: &Work,
    disk_ids: &HashSet<String>,
) -> Res<Outcome> {
    let c = w.c;
    let mut kind = w.kind;
    let path_term = Term::from_field_text(f.path, &c.path);
    let mut prev = w.prev.clone();
    if kind == Kind::Append && !prev.as_ref().map(|p| tail_matches(&c.path, p)).unwrap_or(false) {
        kind = Kind::Reindex;
    }
    if kind == Kind::Reindex {
        writer.delete_term(path_term.clone());
        prev = None;
    }
    let start = prev.as_ref().map(|p| p.offset).unwrap_or(0);
    let mut project = prev.as_ref().map(|p| p.project.clone()).unwrap_or_default();
    let mut messages = prev.as_ref().map(|p| p.messages).unwrap_or(0);
    let (mut tail_len, mut tail_hash) = prev.as_ref().map(|p| (p.tail_len, p.tail_hash)).unwrap_or((0, 0));
    let mut fork_parents = prev.as_ref().map(|p| p.fork_parents.clone()).unwrap_or_default();

    let (mut reader, meta): (Box<dyn BufRead>, fs::Metadata) = match &c.archive {
        None => {
            let file = File::open(&c.path).map_err(err("open transcript"))?;
            let meta = file.metadata().map_err(err("stat transcript"))?;
            let mut reader = BufReader::with_capacity(1 << 20, file);
            reader.seek(SeekFrom::Start(start)).map_err(err("seek transcript"))?;
            (Box::new(reader), meta)
        }
        Some(zst) => {
            // An archived copy is always read whole (New or Reindex).
            debug_assert_eq!(start, 0);
            let file = File::open(zst).map_err(err("open archived transcript"))?;
            let meta = file.metadata().map_err(err("stat archived transcript"))?;
            let dec = zstd::stream::read::Decoder::new(file).map_err(err("read archived transcript"))?;
            (Box::new(BufReader::with_capacity(1 << 20, dec)), meta)
        }
    };
    let mut pos = start;
    let mut seen = start;
    let mut buf: Vec<u8> = Vec::with_capacity(1 << 16);
    let mut linker = LineLinker::resume(prev.as_ref().map(|p| p.pending_calls.clone()).unwrap_or_default());
    let (mut added, mut links_added, mut fork_skipped) = (0u64, 0u64, 0u64);
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).map_err(err("read transcript"))?;
        if n == 0 {
            break;
        }
        seen += n as u64;
        let ended = buf.last() == Some(&b'\n');
        if !ended && c.archive.is_none() {
            break; // a line still being written: read it again next time
        }
        // (An archived copy is finished: its last line may simply lack a
        // newline, and is read like any other.)
        let line_offset = pos;
        pos += n as u64;
        let tail = &buf[buf.len().saturating_sub(TAIL_BYTES)..];
        tail_len = tail.len() as u32;
        tail_hash = fnv1a(tail);
        let line = if ended { &buf[..buf.len() - 1] } else { &buf[..] };
        // Links come from the WHOLE line of a conversation record — tool
        // inputs and results too (links.rs) — and from a prompt queued while
        // Claude was busy; a message only from what was said (extract.rs).
        if !may_hold_message(line) {
            continue;
        }
        let e = parse_line(&String::from_utf8_lossy(line));
        let links = if links_allowed(&e) { linker.terms(line) } else { Vec::new() };
        if project.is_empty() {
            if let Some(cwd) = &e.cwd {
                project = cwd.clone();
            }
        }
        if e.message.is_none() && links.is_empty() {
            continue;
        }
        // A /branch copy of a session whose transcript is on disk: that
        // session's own documents hold this line. (Not an archived copy:
        // it can predate the line, so it is no evidence of holding it.)
        if let Some(parent) = &e.forked_from {
            if parent != &c.session_id && disk_ids.contains(parent) {
                if !fork_parents.contains(parent) {
                    fork_parents.push(parent.clone());
                }
                if e.message.is_some() {
                    fork_skipped += 1;
                }
                continue;
            }
        }
        let base = |role: &str, timestamp: &str| {
            let mut doc = TantivyDocument::default();
            doc.add_text(f.path, &c.path);
            doc.add_text(f.session_id, &c.session_id);
            doc.add_text(f.account, &c.account);
            doc.add_text(f.project, &project);
            doc.add_text(f.role, role);
            doc.add_i64(f.ts, parse_iso_ms(timestamp).unwrap_or(0));
            doc.add_text(f.ts_iso, timestamp);
            doc.add_u64(f.offset, line_offset);
            doc
        };
        if let Some(m) = &e.message {
            let mut doc = base(m.role, &m.timestamp);
            doc.add_text(f.text, &m.text);
            writer.add_document(doc).map_err(err("add document"))?;
            added += 1;
        }
        if !links.is_empty() {
            // The message's own time where there is one: a queued prompt was
            // typed earlier than its line was written.
            let timestamp = e
                .message
                .as_ref()
                .map(|m| m.timestamp.clone())
                .filter(|t| !t.is_empty())
                .or_else(|| e.timestamp.clone())
                .or_else(|| timestamp_of_line(line))
                .unwrap_or_default();
            let role = link_role(line, &e);
            let mut doc = base(role, &timestamp);
            for l in &links {
                doc.add_text(f.links, l);
            }
            doc.add_u64(f.links_key, link_line_key(role, &links, e.message.as_ref().map(|m| m.text.as_str())));
            writer.add_document(doc).map_err(err("add document"))?;
            links_added += 1;
        }
    }
    messages += added;
    Ok(Outcome {
        path: c.path.clone(),
        state: FileState {
            size: seen,
            mtime_ms: mtime_ms(&meta),
            ino: c.ino,
            offset: pos,
            tail_len,
            tail_hash,
            session_id: c.session_id.clone(),
            account: c.account.clone(),
            project,
            messages,
            archived: c.archive.is_some(),
            fork_parents,
            pending_calls: linker.into_pending(),
        },
        kind,
        added,
        links_added,
        fork_skipped,
        bytes_read: seen - start,
    })
}

/// Which records may hold links: the conversation — user and assistant
/// records, their tool calls and tool results included — and a prompt queued
/// while Claude was busy (an `attachment` of type `queued_command`). Everything else
/// is left out on purpose: the loaded CLAUDE.md and memory (`instructions`,
/// `nested_memory`), skill and tool listings, MCP instructions, the API
/// request copy (`api-request-*`), `last-prompt`, `pr-link`, and `isMeta`
/// and compact-summary user records. Most of them are in nearly every
/// transcript, so a link written in CLAUDE.md matched every session. A
/// subagent's records (`isSidechain`) are left out as they are from messages
/// (extract.rs). One kind of `isMeta` record is kept: a message another
/// session sent in (`origin.kind` `peer`), which is how a session is often
/// handed a link; skill bodies and other injected text stay out. Pure.
fn links_allowed(e: &Extracted) -> bool {
    if e.is_sidechain || e.is_compact {
        return false;
    }
    match e.record_type.as_deref() {
        Some("user") => !e.is_meta || e.origin_kind.as_deref() == Some("peer"),
        Some("assistant") => !e.is_meta,
        Some("attachment") => e.attachment_type.as_deref() == Some("queued_command"),
        // A slash command you typed, stored by Claude Code as its own record.
        Some("system") => e.message.is_some(),
        _ => false,
    }
}

/// Where a link line came from (`links_allowed` lines only): `peer` for a
/// message another session sent (directly, or queued), `user` for what you
/// said (extract.rs decides), typed, queued or a command, and `other` for what
/// anyone else put there: a task notification, a plugin, a schedule. Pure.
fn link_role(line: &[u8], e: &Extracted) -> &'static str {
    let has = |n: &[u8]| memchr::memmem::find(line, n).is_some();
    match e.record_type.as_deref() {
        Some("user") if e.origin_kind.as_deref() == Some("peer") => "peer",
        Some("user") if has(b"\"type\":\"tool_result\"") => "tool_result",
        Some("attachment")
            if e.attachment_origin_kind.as_deref() == Some("peer")
                && e.attachment_mode.as_deref() != Some("task-notification") =>
        {
            "peer"
        }
        Some("user" | "attachment" | "system") if e.message.is_some() => "user",
        Some("assistant") if has(b"\"type\":\"tool_use\"") => "tool_use",
        Some("assistant") => "assistant",
        _ => "other",
    }
}

/// One link line's identity, so a session's repeats of the same line (the
/// same link in the same words, a tool re-run with the same result's links)
/// count once: its role, its link terms and, for a message, its text. Pure.
fn link_line_key(role: &str, terms: &[String], text: Option<&str>) -> u64 {
    let mut b: Vec<u8> = Vec::new();
    b.extend_from_slice(role.as_bytes());
    for t in terms {
        b.push(0);
        b.extend_from_slice(t.as_bytes());
    }
    b.push(1);
    b.extend_from_slice(text.unwrap_or("").as_bytes());
    fnv1a(&b)
}

/// The record's `timestamp`, read from the bytes of a line that is not
/// parsed: the LAST unescaped `"timestamp":"` key (Claude Code writes the
/// record's own one after its payload). Pure.
fn timestamp_of_line(line: &[u8]) -> Option<String> {
    let key = b"\"timestamp\":\"";
    let at = memchr::memmem::rfind(line, key)? + key.len();
    let end = at + memchr::memchr(b'"', &line[at..])?;
    let v = std::str::from_utf8(&line[at..end]).ok()?;
    (v.len() <= 40).then(|| v.to_string())
}

/// A file lock held for the life of the value.
pub struct UpdateLock(#[allow(dead_code)] File);

pub fn try_lock(index_dir: &Path) -> Res<Option<UpdateLock>> {
    ensure_private_dir(index_dir)?;
    let f = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(index_dir.join("update.lock"))
        .map_err(err("open lock file"))?;
    match f.try_lock() {
        Ok(()) => Ok(Some(UpdateLock(f))),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(e)) => Err(format!("lock: {e}")),
    }
}

/// Batches of about BATCH_BYTES to read, each committed with the state of
/// exactly the files it finished — so an interrupted build keeps its work.
const BATCH_BYTES: u64 = 1_000_000_000;

/// The end (exclusive) of the batch that starts at `i`: at least one item,
/// then items while the bytes to read stay under BATCH_BYTES. An archived
/// copy whose size is unknown (`u64::MAX`) ends its batch.
fn batch_end(work: &[Work], i: usize) -> usize {
    let mut j = i;
    let mut batch_bytes = 0u64;
    while j < work.len() && (j == i || batch_bytes < BATCH_BYTES) {
        let w = &work[j];
        let to_read = w.c.size - w.prev.as_ref().map(|p| p.offset.min(w.c.size)).unwrap_or(0);
        batch_bytes = batch_bytes.saturating_add(to_read);
        j += 1;
    }
    j
}

/// Candidates in order, each path once (the first one wins): the same root
/// given twice must not index a transcript twice.
fn dedupe(candidates: &mut Vec<Candidate>) {
    let mut seen = HashSet::new();
    candidates.retain(|c| seen.insert(c.path.clone()));
}

pub fn update(opts: &UpdateOpts) -> Res<Value> {
    let t0 = Instant::now();
    let Some(_lock) = try_lock(&opts.index_dir)? else {
        return Ok(json!({ "ok": true, "locked": true }));
    };
    let (index, mut state, created) = open_for_update(&opts.index_dir)?;
    let f = fields_of(&index.schema())?;
    let mut unscanned = Unscanned::default();
    let mut candidates = walk(&opts.roots, &mut unscanned);
    dedupe(&mut candidates);
    let n_disk = candidates.len();
    if !opts.archives.is_empty() {
        let on_disk: HashSet<String> = candidates.iter().map(|c| c.path.clone()).collect();
        candidates.extend(walk_archives(&opts.roots, &opts.archives, &on_disk, &mut unscanned));
        dedupe(&mut candidates);
    }
    // Sessions whose transcript is on disk: the only sources a /branch copy
    // may be left out for.
    let disk_ids: HashSet<String> =
        candidates.iter().filter(|c| c.archive.is_none()).map(|c| c.session_id.clone()).collect();
    let present: HashSet<&str> = candidates.iter().map(|c| c.path.as_str()).collect();
    // Gone from disk and, with --archive, from the archive too — as far as a
    // complete listing can tell: under a directory that could not be read,
    // nothing is deleted.
    let deleted: Vec<String> = state
        .files
        .keys()
        .filter(|p| !present.contains(String::as_str(p)) && !unscanned.covers(p))
        .cloned()
        .collect();

    let mut work: Vec<Work> = Vec::new();
    let mut unchanged = 0usize;
    let mut kept = 0usize;
    for c in &candidates {
        // Left out /branch copies whose source is no longer on disk: this
        // file's documents are the only place left for them.
        if let Some(p) = state.files.get(&c.path) {
            if p.fork_parents.iter().any(|s| !disk_ids.contains(s)) {
                work.push(Work { c, kind: Kind::Reindex, prev: Some(p.clone()) });
                continue;
            }
        }
        if c.archive.is_some() {
            // The transcript is gone; its archived copy is read whole, or not
            // at all when the index already holds exactly its bytes.
            match state.files.get_mut(&c.path) {
                None => work.push(Work { c, kind: Kind::New, prev: None }),
                Some(p) if p.archived && p.ino == c.ino && p.mtime_ms == c.mtime_ms && p.size == c.size => {
                    unchanged += 1
                }
                Some(p)
                    if !p.archived
                        && p.size == c.size
                        && p.offset == p.size
                        && p.mtime_ms.div_euclid(1000) == c.mtime_ms.div_euclid(1000) =>
                {
                    // Indexed from the transcript as it was when archived: the
                    // archiver gives the copy its source's mtime (to the
                    // second), so the same size AND mtime is the same version
                    // — and every line of it was read. Keep the documents,
                    // remember the copy.
                    p.archived = true;
                    p.ino = c.ino;
                    p.mtime_ms = c.mtime_ms;
                    kept += 1;
                }
                Some(p) => work.push(Work { c, kind: Kind::Reindex, prev: Some(p.clone()) }),
            }
            continue;
        }
        match state.files.get(&c.path) {
            None => work.push(Work { c, kind: Kind::New, prev: None }),
            Some(p) => {
                if p.archived || p.ino != c.ino || c.size < p.offset {
                    work.push(Work { c, kind: Kind::Reindex, prev: Some(p.clone()) });
                } else if c.size == p.size && c.mtime_ms == p.mtime_ms {
                    unchanged += 1;
                } else if c.size == p.size {
                    // Same size, new mtime: nothing was appended, so bytes
                    // were changed in place — anywhere, not only in the tail
                    // the append check compares.
                    work.push(Work { c, kind: Kind::Reindex, prev: Some(p.clone()) });
                } else {
                    work.push(Work { c, kind: Kind::Append, prev: Some(p.clone()) });
                }
            }
        }
    }
    // Newest first: a run cut short by --max-seconds leaves the oldest
    // sessions for next time, not the ones being worked on.
    work.sort_by(|a, b| b.c.mtime_ms.cmp(&a.c.mtime_ms));
    let roots_now: BTreeMap<String, String> =
        opts.roots.iter().map(|(l, p)| (l.clone(), p.to_string_lossy().into_owned())).collect();

    // (Not when the last run stopped short: its work may have gone since, and
    // the commit below is what records that nothing is left.)
    if work.is_empty()
        && deleted.is_empty()
        && kept == 0
        && !created
        && state.roots == roots_now
        && state.complete
    {
        // Nothing to commit; remember that the index was checked.
        let _ = fs::write(opts.index_dir.join("checked-at"), now_ms().to_string());
        return Ok(json!({
            "ok": true, "locked": false, "complete": state.complete,
            "files": {
                "total": candidates.len(), "archived": candidates.len() - n_disk, "unchanged": unchanged,
                "new": 0, "appended": 0, "reindexed": 0, "deleted": 0, "keptFromArchive": 0,
                "unscanned": unscanned.0.len(),
            },
            "messagesAdded": 0, "linkDocsAdded": 0, "bytesRead": 0, "commits": 0,
            "tookMs": t0.elapsed().as_millis() as u64,
        }));
    }

    let threads = opts.threads.max(1);
    let budget = (threads * 64_000_000).clamp(64_000_000, 512_000_000);
    let mut writer: IndexWriter =
        index.writer_with_num_threads(threads, budget).map_err(err("open index writer"))?;
    for p in &deleted {
        writer.delete_term(Term::from_field_text(f.path, p));
        state.files.remove(p);
    }
    state.roots = roots_now;

    // A time too large to add to the clock is no limit at all.
    let deadline = opts
        .max_seconds
        .and_then(|s| std::time::Duration::try_from_secs_f64(s).ok())
        .and_then(|d| t0.checked_add(d));
    let stopped = AtomicBool::new(false);
    let (mut n_new, mut n_app, mut n_re) = (0usize, 0usize, 0usize);
    let (mut added, mut links_added, mut forks, mut bytes) = (0u64, 0u64, 0u64, 0u64);
    let mut commits = 0usize;
    let mut failures: Vec<Value> = Vec::new();
    let mut remaining = work.len();

    let mut i = 0;
    while i < work.len() && !stopped.load(Ordering::Relaxed) {
        let j = batch_end(&work, i);
        let batch = &work[i..j];
        let next = AtomicUsize::new(0);
        let results: Mutex<Vec<Result<Outcome, (String, String)>>> = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            for _ in 0..threads.min(batch.len()) {
                s.spawn(|| loop {
                    if let Some(d) = deadline {
                        if Instant::now() >= d {
                            stopped.store(true, Ordering::Relaxed);
                            return;
                        }
                    }
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    let Some(w) = batch.get(k) else { return };
                    let r = index_file(&writer, f, w, &disk_ids).map_err(|e| {
                        // Whatever it added before failing goes too.
                        writer.delete_term(Term::from_field_text(f.path, &w.c.path));
                        (w.c.path.clone(), e)
                    });
                    results.lock().unwrap().push(r);
                });
            }
        });
        for r in results.into_inner().unwrap() {
            remaining -= 1;
            match r {
                Ok(o) => {
                    match o.kind {
                        Kind::New => n_new += 1,
                        Kind::Append => n_app += 1,
                        Kind::Reindex => n_re += 1,
                    }
                    added += o.added;
                    links_added += o.links_added;
                    forks += o.fork_skipped;
                    bytes += o.bytes_read;
                    state.files.insert(o.path, o.state);
                }
                Err((path, e)) => {
                    // Not recorded: tried again from scratch next run.
                    state.files.remove(&path);
                    failures.push(json!({ "path": path, "error": e }));
                }
            }
        }
        i = j;
        state.updated_at = now_ms();
        state.complete = remaining == 0;
        let payload = serde_json::to_string(&state).map_err(err("encode state"))?;
        let mut prepared = writer.prepare_commit().map_err(err("prepare commit"))?;
        prepared.set_payload(&payload);
        prepared.commit().map_err(err("commit"))?;
        commits += 1;
    }
    if commits == 0 {
        // Only deletions, kept files or a root change: still commit them.
        state.updated_at = now_ms();
        state.complete = true;
        let payload = serde_json::to_string(&state).map_err(err("encode state"))?;
        let mut prepared = writer.prepare_commit().map_err(err("prepare commit"))?;
        prepared.set_payload(&payload);
        prepared.commit().map_err(err("commit"))?;
        commits = 1;
    }
    writer.wait_merging_threads().map_err(err("merge"))?;
    let _ = fs::write(opts.index_dir.join("checked-at"), now_ms().to_string());
    Ok(json!({
        "ok": true, "locked": false, "complete": state.complete,
        "files": {
            "total": candidates.len(), "archived": candidates.len() - n_disk, "unchanged": unchanged,
            "new": n_new, "appended": n_app, "reindexed": n_re, "deleted": deleted.len(),
            "keptFromArchive": kept, "remaining": remaining, "failed": failures.len(),
            "unscanned": unscanned.0.len(),
        },
        "failures": failures,
        "messagesAdded": added, "linkDocsAdded": links_added, "forkCopiesSkipped": forks, "bytesRead": bytes, "commits": commits,
        "tookMs": t0.elapsed().as_millis() as u64,
    }))
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/// Split on whitespace, honouring double quotes; each clause is one AND term.
pub fn query_clauses(q: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for ch in q.chars() {
        if ch == '"' {
            quoted = !quoted;
            if !quoted && !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        if !quoted && ch.is_whitespace() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        cur.push(ch);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Every clause must hold. A clause that tokenizes to one token is a term; to
/// several (a quoted phrase, `session_id`, a CJK run) a phrase of them, at
/// the positions the tokenizer gave them (gaps included, as in the text).
/// Also returns the clauses holding a word too long to be indexed: such a
/// clause can match nothing, so neither can the query.
fn build_query(text: Field, q: &str) -> (Option<Box<dyn Query>>, Vec<String>) {
    let mut subs: Vec<(Occur, Box<dyn Query>)> = Vec::new();
    let mut unsearchable = Vec::new();
    for clause in query_clauses(q) {
        let (toks, dropped) = tokenize_counting_dropped(&clause);
        if dropped > 0 {
            unsearchable.push(clause);
            continue;
        }
        let first = toks.first().map(|t| t.position).unwrap_or(0);
        let terms: Vec<(usize, Term)> =
            toks.iter().map(|t| (t.position - first, Term::from_field_text(text, &t.text))).collect();
        match terms.len() {
            0 => {} // punctuation only
            1 => subs.push((
                Occur::Must,
                Box::new(TermQuery::new(terms[0].1.clone(), IndexRecordOption::WithFreqs)),
            )),
            _ => subs.push((Occur::Must, Box::new(PhraseQuery::new_with_offset(terms)))),
        }
    }
    if subs.is_empty() || !unsearchable.is_empty() {
        (None, unsearchable)
    } else {
        (Some(Box::new(BooleanQuery::new(subs))), unsearchable)
    }
}

/// One kept hit: its score, address and line offset, and for a link line
/// its `links_key`.
#[derive(Clone, Copy)]
struct Hit {
    score: Score,
    addr: DocAddress,
    offset: u64,
    key: Option<u64>,
}

#[derive(Clone)]
struct Agg {
    best: Score,
    hits: u32,
    top: Vec<Hit>,
    first_ts: i64,
    last_ts: i64,
    /// Link parts only (`BySession::links`): the `links_key` of every line
    /// counted, so a repeated line counts once; `top` is kept in line order.
    seen: Option<HashSet<u64>>,
}

impl Agg {
    fn new(links: bool) -> Agg {
        Agg { best: 0.0, hits: 0, top: Vec::new(), first_ts: 0, last_ts: 0, seen: links.then(HashSet::new) }
    }
    fn add(&mut self, hit: Hit, ts: i64, keep: usize) {
        if let (Some(seen), Some(k)) = (self.seen.as_mut(), hit.key) {
            if !seen.insert(k) {
                return;
            }
        }
        self.hits += 1;
        if hit.score > self.best {
            self.best = hit.score;
        }
        if ts > 0 {
            self.first_ts = if self.first_ts == 0 { ts } else { self.first_ts.min(ts) };
            self.last_ts = self.last_ts.max(ts);
        }
        self.top.push(hit);
        if self.top.len() > keep * 4 {
            self.trim(keep);
        }
    }
    /// Keep the best `keep` hits: by score for text, the earliest lines for
    /// links (every link hit scores alike), a repeated line listed once (the
    /// same line from two segments, `merge`).
    fn trim(&mut self, keep: usize) {
        if self.seen.is_some() {
            self.top.sort_by_key(|h| (h.offset, h.addr));
            let mut listed = HashSet::new();
            self.top.retain(|h| h.key.map_or(true, |k| listed.insert(k)));
        } else {
            self.top.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        }
        self.top.truncate(keep);
    }
    fn merge(&mut self, o: Agg, keep: usize) {
        match (self.seen.as_mut(), o.seen) {
            (Some(mine), Some(theirs)) => {
                mine.extend(theirs);
                self.hits = mine.len() as u32;
            }
            _ => self.hits += o.hits,
        }
        self.best = self.best.max(o.best);
        if o.first_ts > 0 {
            self.first_ts = if self.first_ts == 0 { o.first_ts } else { self.first_ts.min(o.first_ts) };
        }
        self.last_ts = self.last_ts.max(o.last_ts);
        self.top.extend(o.top);
        self.trim(keep);
    }
}

/// Groups every matching message by session: best score, hit count, the top
/// few messages and the time span of the hits. For a `link:` part (`links`),
/// repeated identical lines count once and the earliest lines are kept.
struct BySession {
    keep: usize,
    links: bool,
}

struct BySessionSegment {
    segment: SegmentOrdinal,
    keep: usize,
    links: bool,
    sids: Option<StrColumn>,
    ts: Column<i64>,
    offsets: Column<u64>,
    keys: Option<Column<u64>>,
    aggs: HashMap<u64, Agg>,
}

impl Collector for BySession {
    type Fruit = HashMap<String, Agg>;
    type Child = BySessionSegment;
    fn for_segment(&self, segment: SegmentOrdinal, reader: &SegmentReader) -> tantivy::Result<BySessionSegment> {
        let ff = reader.fast_fields();
        Ok(BySessionSegment {
            segment,
            keep: self.keep,
            links: self.links,
            sids: ff.str("session_id")?,
            ts: ff.i64("ts")?,
            offsets: ff.u64("offset")?,
            keys: if self.links { Some(ff.u64("links_key")?) } else { None },
            aggs: HashMap::new(),
        })
    }
    fn requires_scoring(&self) -> bool {
        true
    }
    fn merge_fruits(&self, fruits: Vec<HashMap<String, Agg>>) -> tantivy::Result<HashMap<String, Agg>> {
        let mut out: HashMap<String, Agg> = HashMap::new();
        for fruit in fruits {
            for (sid, a) in fruit {
                match out.get_mut(&sid) {
                    Some(e) => e.merge(a, self.keep),
                    None => {
                        let mut a = a;
                        a.trim(self.keep);
                        out.insert(sid, a);
                    }
                }
            }
        }
        Ok(out)
    }
}

impl SegmentCollector for BySessionSegment {
    type Fruit = HashMap<String, Agg>;
    fn collect(&mut self, doc: DocId, score: Score) {
        let Some(sids) = &self.sids else { return };
        let Some(ord) = sids.term_ords(doc).next() else { return };
        let ts = self.ts.first(doc).unwrap_or(0);
        let offset = self.offsets.first(doc).unwrap_or(0);
        let key = self.keys.as_ref().and_then(|k| k.first(doc));
        let (keep, links) = (self.keep, self.links);
        self.aggs.entry(ord).or_insert_with(|| Agg::new(links)).add(
            Hit { score, addr: DocAddress::new(self.segment, doc), offset, key },
            ts,
            keep,
        );
    }
    fn harvest(self) -> HashMap<String, Agg> {
        let mut out = HashMap::new();
        let Some(sids) = &self.sids else { return out };
        for (ord, a) in self.aggs {
            let mut s = String::new();
            if sids.ord_to_str(ord, &mut s).unwrap_or(false) {
                out.insert(s, a);
            }
        }
        out
    }
}

/// A window of the message around its densest cluster of highlights, with
/// whitespace collapsed and highlight ranges in UTF-16 code units (what a
/// JavaScript string index counts) relative to the returned text.
pub fn make_snippet(text: &str, highlights: &[std::ops::Range<usize>], before: usize, width: usize) -> (String, Vec<[usize; 2]>) {
    let mut hl: Vec<std::ops::Range<usize>> = highlights.to_vec();
    hl.sort_by_key(|r| (r.start, r.end));
    // Merge overlaps (CJK bigrams overlap by one character).
    let mut merged: Vec<std::ops::Range<usize>> = Vec::new();
    for r in hl {
        match merged.last_mut() {
            Some(last) if r.start <= last.end => last.end = last.end.max(r.end),
            _ => merged.push(r),
        }
    }
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let char_at = |byte: usize| chars.partition_point(|(b, _)| *b < byte);
    // Anchor on the highlight whose window — the one rendered below, starting
    // `before` characters ahead of it — shows the most highlights whole.
    let mut anchor = 0usize;
    let mut best = 0usize;
    for r in merged.iter().take(200) {
        let start_c = char_at(r.start);
        let (lo, hi) = (start_c.saturating_sub(before), start_c.saturating_sub(before) + width);
        let count = merged.iter().filter(|o| char_at(o.start) >= lo && char_at(o.end) <= hi).count();
        if count > best {
            best = count;
            anchor = start_c;
        }
    }
    let from = anchor.saturating_sub(before);
    let to = (from + width).min(chars.len());
    let from_byte = chars.get(from).map(|c| c.0).unwrap_or(text.len());
    let to_byte = chars.get(to).map(|c| c.0).unwrap_or(text.len());
    let mut out = String::new();
    let mut out16 = 0usize;
    // byte offset in `text` -> UTF-16 offset in `out`
    let mut map: Vec<(usize, usize)> = Vec::new();
    if from > 0 {
        out.push('…');
        out16 += 1;
    }
    let mut prev_space = from > 0;
    for &(b, c) in &chars[from..to] {
        map.push((b, out16));
        if c.is_whitespace() {
            if prev_space {
                continue;
            }
            out.push(' ');
            out16 += 1;
            prev_space = true;
        } else {
            out.push(c);
            out16 += c.len_utf16();
            prev_space = false;
        }
    }
    map.push((to_byte, out16));
    let at16 = |byte: usize| -> usize {
        let k = map.partition_point(|(b, _)| *b < byte);
        map.get(k).map(|m| m.1).unwrap_or(out16)
    };
    let ranges: Vec<[usize; 2]> = merged
        .iter()
        .filter(|r| r.start >= from_byte && r.end <= to_byte)
        .map(|r| [at16(r.start), at16(r.end)])
        .filter(|r| r[1] > r[0])
        .collect();
    let trimmed_end = out.trim_end().len();
    out.truncate(trimmed_end);
    let len16: usize = out.encode_utf16().count();
    if to < chars.len() {
        out.push('…');
    }
    let ranges = ranges.into_iter().map(|[a, b]| [a.min(len16), b.min(len16)]).filter(|r| r[1] > r[0]).collect();
    (out, ranges)
}

pub struct SearchOpts {
    pub index_dir: PathBuf,
    pub query: String,
    /// `link:` values (links.rs): each one must match a link somewhere in
    /// the session — ANDed with each other and with `query`, per SESSION
    /// (a message and a link are different documents).
    pub links: Vec<String>,
    pub limit: usize,
    pub snippets: usize,
}

/// One `link:` value as a query on the `links` field. `None` when it can
/// match nothing (an empty value).
fn link_query(links: Field, lq: &LinkQuery) -> Res<Option<Box<dyn Query>>> {
    Ok(match lq {
        LinkQuery::Keys(ks) => {
            let subs: Vec<(Occur, Box<dyn Query>)> = ks
                .iter()
                .map(|k| {
                    let q: Box<dyn Query> =
                        Box::new(TermQuery::new(Term::from_field_text(links, k), IndexRecordOption::Basic));
                    (Occur::Should, q)
                })
                .collect();
            if subs.is_empty() {
                None
            } else {
                Some(Box::new(BooleanQuery::new(subs)))
            }
        }
        LinkQuery::Substring(s) if s.is_empty() => None,
        // The term dictionary of `links` is small next to `text`'s (one term
        // per distinct link), so a substring automaton over it is cheap.
        LinkQuery::Substring(s) => Some(Box::new(
            RegexQuery::from_pattern(&format!(".*{}.*", regex::escape(s)), links).map_err(err("link query"))?,
        )),
    })
}

/// The link terms of one document that a `link:` value matched, and where
/// (byte = UTF-16 offsets: link terms are ASCII).
///
/// For an exact (key) query the link as it was written is shown when the
/// line has one — `github.com/acme/app/pull/12/files` says more than
/// `gh:acme/app#12` — and the key itself only when it came from a tool call.
fn link_snippet(terms: &[String], lq: &LinkQuery) -> (String, Vec<[usize; 2]>) {
    let mut text = String::new();
    let mut hl = Vec::new();
    let mut shown = 0;
    let written: Vec<&String> = match lq {
        LinkQuery::Keys(ks) => terms
            .iter()
            .filter(|t| !t.starts_with("slack:") && !t.starts_with("gh:"))
            .filter(|t| canonical_keys(t).iter().any(|k| ks.contains(k)))
            .collect(),
        LinkQuery::Substring(_) => Vec::new(),
    };
    for t in terms {
        let at = match lq {
            LinkQuery::Keys(_) if !written.is_empty() => written.contains(&t).then_some((0, t.len())),
            LinkQuery::Keys(ks) => ks.iter().any(|k| k == t).then_some((0, t.len())),
            LinkQuery::Substring(s) => t.find(s.as_str()).map(|i| (i, i + s.len())),
        };
        let Some((a, b)) = at else { continue };
        if shown == 3 {
            text.push_str("  …");
            break;
        }
        if shown > 0 {
            text.push_str("  ");
        }
        let base = text.len();
        text.push_str(t);
        hl.push([base + a, base + b]);
        shown += 1;
    }
    (text, hl)
}

/// The longest transcript line read back for a link hit's context
/// (`link_context`); a longer one (a big tool result) shows the link alone.
const MAX_CONTEXT_LINE: u64 = 512 * 1024;

/// The transcript line at `offset`, or None when it cannot be read whole
/// within `MAX_CONTEXT_LINE`. The file may have changed since it was
/// indexed: the caller checks that the line still holds the link.
fn read_line_at(path: &str, offset: u64) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = Vec::new();
    BufReader::new(file.take(MAX_CONTEXT_LINE + 1)).read_until(b'\n', &mut buf).ok()?;
    if buf.last() == Some(&b'\n') {
        buf.pop();
    } else if buf.len() as u64 > MAX_CONTEXT_LINE {
        return None;
    }
    Some(buf)
}

enum Part {
    Text(Box<dyn Query>),
    /// The query, what it was parsed from, and the value as it was given.
    Link(Box<dyn Query>, LinkQuery, String),
}

pub fn search(opts: &SearchOpts) -> Res<Value> {
    let t0 = Instant::now();
    let (index, state, searcher) = open_snapshot(&opts.index_dir)?;
    let f = fields_of(&index.schema())?;
    let freshness = json!({
        "indexUpdatedAt": iso(state.updated_at),
        "indexCheckedAt": iso(read_checked_at(&opts.index_dir).max(state.updated_at)),
        "indexComplete": state.complete,
    });
    let empty = |unsearchable: &[String]| {
        let mut v = json!({ "query": opts.query, "totalSessions": 0, "totalHits": 0, "sessions": [], "tookMs": 0 });
        if !unsearchable.is_empty() {
            // Not indexed (see tokenizer.rs), so no message can hold it.
            v["unsearchable"] = json!(unsearchable);
        }
        v
    };
    let mut parts: Vec<Part> = Vec::new();
    if !opts.query.trim().is_empty() || opts.links.is_empty() {
        let (query, unsearchable) = build_query(f.text, &opts.query);
        let Some(query) = query else {
            let mut v = empty(&unsearchable);
            merge_into(&mut v, freshness);
            return Ok(v);
        };
        parts.push(Part::Text(query));
    }
    for l in &opts.links {
        let lq = parse_link_query(l);
        let Some(q) = link_query(f.links, &lq)? else {
            let mut v = empty(&[]);
            merge_into(&mut v, freshness);
            return Ok(v);
        };
        parts.push(Part::Link(q, lq, l.clone()));
    }
    let keep = opts.snippets.max(1);
    // Each part grouped by session, then only the sessions every part found.
    let mut per_part: Vec<HashMap<String, Agg>> = Vec::new();
    for p in &parts {
        let q = match p {
            Part::Text(q) | Part::Link(q, ..) => q.as_ref(),
        };
        let links = matches!(p, Part::Link(..));
        per_part.push(searcher.search(q, &BySession { keep, links }).map_err(err("search"))?);
    }
    let mut combined: Vec<(String, Agg, Vec<Agg>)> = Vec::new();
    if let Some((first, rest)) = per_part.split_first() {
        for (sid, a) in first {
            let mut each = vec![a.clone()];
            for other in rest {
                match other.get(sid) {
                    Some(o) => each.push(o.clone()),
                    None => break,
                }
            }
            if each.len() != per_part.len() {
                continue;
            }
            let mut total = Agg::new(false);
            for e in &each {
                total.best += e.best;
                total.hits += e.hits;
                if e.first_ts > 0 {
                    total.first_ts = if total.first_ts == 0 { e.first_ts } else { total.first_ts.min(e.first_ts) };
                }
                total.last_ts = total.last_ts.max(e.last_ts);
            }
            combined.push((sid.clone(), total, each));
        }
    }
    let total_hits: u64 = combined.iter().map(|c| c.1.hits as u64).sum();
    let total_sessions = combined.len();
    combined.sort_by(|a, b| {
        b.1.best.partial_cmp(&a.1.best).unwrap_or(std::cmp::Ordering::Equal).then(b.1.last_ts.cmp(&a.1.last_ts))
    });
    combined.truncate(opts.limit);
    let mut gen = match parts.iter().find_map(|p| if let Part::Text(q) = p { Some(q) } else { None }) {
        Some(q) => {
            let mut g = SnippetGenerator::create(&searcher, q.as_ref(), f.text).map_err(err("snippets"))?;
            g.set_max_num_chars(usize::MAX / 2);
            Some(g)
        }
        None => None,
    };
    // Where each session's transcript is, to read a link hit's line back for
    // the words around the link. An archived session's key is its transcript
    // path, which is gone (until a resume restores it): its archived copy is
    // never decompressed for this, so its link lines show the link alone.
    let transcripts: HashMap<(&str, &str), &str> = state
        .files
        .iter()
        .map(|(p, fs)| ((fs.session_id.as_str(), fs.account.as_str()), p.as_str()))
        .collect();
    // With a text part and link parts, the snippets are shared between them.
    let per = if parts.len() > 1 { opts.snippets.div_ceil(parts.len()).max(1) } else { opts.snippets };
    let mut sessions = Vec::new();
    for (sid, a, each) in combined {
        let mut snippets = Vec::new();
        // The session's account and project, from its best hit — read even
        // when no snippets are asked for (`--snippets 0`).
        let (mut account, mut project) = (String::new(), String::new());
        if let Some(Hit { addr, .. }) = each.first().and_then(|e| e.top.first()) {
            let doc: TantivyDocument = searcher.doc(*addr).map_err(err("load document"))?;
            let get = |fld: Field| doc.get_first(fld).and_then(|v| v.as_str()).unwrap_or("").to_string();
            account = get(f.account);
            project = get(f.project);
        }
        if opts.snippets > 0 {
            for (part, agg) in parts.iter().zip(each.iter()) {
                let mut top = agg.top.clone();
                if matches!(part, Part::Link(..)) {
                    // All link hits score alike: the earliest line first.
                    top.sort_by_key(|h| (h.offset, h.addr));
                } else {
                    top.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
                }
                for Hit { score, addr, .. } in top.iter().take(per) {
                    let doc: TantivyDocument = searcher.doc(*addr).map_err(err("load document"))?;
                    let get = |fld: Field| doc.get_first(fld).and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let offset = doc.get_first(f.offset).and_then(|v| v.as_u64()).unwrap_or(0);
                    let mut context = None;
                    let (field, snip, hl) = match part {
                        Part::Text(_) => {
                            let text = get(f.text);
                            let Some(g) = gen.as_mut() else { continue };
                            let sn = g.snippet(&text);
                            let ranges: Vec<std::ops::Range<usize>> = sn
                                .highlighted()
                                .iter()
                                .map(|r| r.start + sn.fragment_range().start..r.end + sn.fragment_range().start)
                                .collect();
                            let (snip, hl) = make_snippet(&text, &ranges, 60, 240);
                            ("text", snip, hl)
                        }
                        Part::Link(_, lq, _) => {
                            let terms: Vec<String> =
                                doc.get_all(f.links).filter_map(|v| v.as_str().map(str::to_string)).collect();
                            let (snip, hl) = link_snippet(&terms, lq);
                            // The sentence the link was in, when the line has one.
                            context = transcripts
                                .get(&(sid.as_str(), get(f.account).as_str()))
                                .and_then(|p| read_line_at(p, offset))
                                .and_then(|line| link_context(&line, &written_matches(&terms, lq), lq))
                                .map(|(text, r)| make_snippet(&text, &[r], 80, 240));
                            ("link", snip, hl)
                        }
                    };
                    let mut sn = json!({
                        "field": field,
                        "role": get(f.role),
                        "timestamp": get(f.ts_iso),
                        "offset": offset,
                        "score": score,
                        "text": snip,
                        "highlights": hl,
                    });
                    if let Part::Link(_, _, value) = part {
                        // Which of several `link:` values this line answers.
                        sn["link"] = json!(value);
                    }
                    if let Some((text, highlights)) = context {
                        sn["context"] = json!({ "text": text, "highlights": highlights });
                    }
                    snippets.push(sn);
                }
            }
        }
        // Hits per kind: "3 messages said it" and "2,000 lines hold a
        // github.com link" are different counts, and the row shows the one
        // its line is about.
        let mut by_field = serde_json::Map::new();
        for (part, agg) in parts.iter().zip(each.iter()) {
            let k = if matches!(part, Part::Text(_)) { "text" } else { "link" };
            let n = by_field.get(k).and_then(|v| v.as_u64()).unwrap_or(0) + agg.hits as u64;
            by_field.insert(k.into(), json!(n));
        }
        sessions.push(json!({
            "sessionId": sid,
            "account": account,
            "project": project,
            "score": a.best,
            "hits": a.hits,
            "hitsByField": by_field,
            "firstHitAt": iso(a.first_ts),
            "lastHitAt": iso(a.last_ts),
            "snippets": snippets,
        }));
    }
    let mut v = json!({
        "query": opts.query,
        "links": opts.links,
        "totalSessions": total_sessions,
        "totalHits": total_hits,
        "sessions": sessions,
        "tookMs": t0.elapsed().as_millis() as u64,
    });
    merge_into(&mut v, freshness);
    Ok(v)
}

fn merge_into(v: &mut Value, extra: Value) {
    if let (Some(o), Value::Object(e)) = (v.as_object_mut(), extra) {
        o.extend(e);
    }
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

fn dir_size(p: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(p) else { return 0 };
    rd.flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => dir_size(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}

pub fn stats(index_dir: &Path) -> Res<Value> {
    let (_, state, searcher) = open_snapshot(index_dir)?;
    let sessions: HashSet<&str> = state.files.values().map(|s| s.session_id.as_str()).collect();
    Ok(json!({
        "indexDir": index_dir.to_string_lossy(),
        "schema": state.schema,
        "files": state.files.len(),
        "sessions": sessions.len(),
        // Message documents; the rest are link documents (links.rs).
        "messages": state.files.values().map(|s| s.messages).sum::<u64>(),
        "linkDocuments": searcher.num_docs().saturating_sub(state.files.values().map(|s| s.messages).sum::<u64>()),
        "segments": searcher.segment_readers().len(),
        "bytesIndexed": state.files.values().map(|s| s.offset).sum::<u64>(),
        "indexBytes": dir_size(&tantivy_dir(index_dir)),
        "indexUpdatedAt": iso(state.updated_at),
        "indexCheckedAt": iso(read_checked_at(index_dir).max(state.updated_at)),
        "indexComplete": state.complete,
        "roots": state.roots,
    }))
}

// ---------------------------------------------------------------------------
// Extract only (a measurement aid: what Node does, without an index)
// ---------------------------------------------------------------------------

pub fn extract_only(roots: &[(String, PathBuf)], threads: usize) -> Res<Value> {
    let t0 = Instant::now();
    let mut candidates = walk(roots, &mut Unscanned::default());
    dedupe(&mut candidates);
    let next = AtomicUsize::new(0);
    let totals = Mutex::new((0u64, 0u64, 0u64, 0u64)); // lines, messages, text bytes, file bytes
    std::thread::scope(|s| {
        for _ in 0..threads.clamp(1, candidates.len().max(1)) {
            s.spawn(|| {
                let mut buf = Vec::new();
                let mut local = (0u64, 0u64, 0u64, 0u64);
                loop {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    let Some(c) = candidates.get(k) else { break };
                    let Ok(file) = File::open(&c.path) else { continue };
                    let mut r = BufReader::with_capacity(1 << 20, file);
                    loop {
                        buf.clear();
                        match r.read_until(b'\n', &mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                local.3 += n as u64;
                                local.0 += 1;
                                let line = if buf.last() == Some(&b'\n') { &buf[..buf.len() - 1] } else { &buf[..] };
                                if !may_hold_message(line) {
                                    continue;
                                }
                                if let Some(m) = extract_line(&String::from_utf8_lossy(line)).message {
                                    local.1 += 1;
                                    local.2 += m.text.len() as u64;
                                }
                            }
                        }
                    }
                }
                let mut t = totals.lock().unwrap();
                t.0 += local.0;
                t.1 += local.1;
                t.2 += local.2;
                t.3 += local.3;
            });
        }
    });
    let t = totals.into_inner().unwrap();
    Ok(json!({
        "files": candidates.len(), "lines": t.0, "messages": t.1, "textBytes": t.2, "fileBytes": t.3,
        "threads": threads, "tookMs": t0.elapsed().as_millis() as u64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn tmp(name: &str) -> Tmp {
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!(
            "codev-index-test-{}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed),
            name
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }

    fn user(text: &str) -> String {
        json!({"type":"user","cwd":"/w/acme","timestamp":"2026-11-01T10:00:00.000Z","message":{"role":"user","content":text}}).to_string()
    }
    fn assistant(text: &str) -> String {
        json!({"type":"assistant","cwd":"/w/acme","timestamp":"2026-11-02T10:00:00.000Z","message":{"role":"assistant","content":[{"type":"text","text":text}]}}).to_string()
    }
    fn forked(text: &str, parent: &str) -> String {
        json!({"type":"user","forkedFrom":{"sessionId":parent,"messageUuid":"m"},"timestamp":"2026-11-01T10:00:00.000Z","message":{"content":text}}).to_string()
    }

    struct Env {
        t: Tmp,
    }
    impl Env {
        fn new(name: &str) -> Env {
            let t = tmp(name);
            fs::create_dir_all(t.0.join("projects/-w-acme")).unwrap();
            Env { t }
        }
        fn file(&self, sid: &str) -> PathBuf {
            self.t.0.join("projects/-w-acme").join(format!("{sid}.jsonl"))
        }
        fn write(&self, sid: &str, body: &str) {
            fs::write(self.file(sid), body).unwrap();
        }
        fn append(&self, sid: &str, body: &str) {
            let mut f = fs::OpenOptions::new().append(true).open(self.file(sid)).unwrap();
            f.write_all(body.as_bytes()).unwrap();
        }
        fn index_dir(&self) -> PathBuf {
            self.t.0.join("index")
        }
        fn archived(&self, sid: &str) -> PathBuf {
            self.t.0.join("archive/main/-w-acme").join(format!("{sid}{ARCHIVE_SUFFIX}"))
        }
        /// Archive the transcript as CodeV does: one frame recording its
        /// size, the file given the transcript's mtime.
        fn archive(&self, sid: &str) {
            let bytes = fs::read(self.file(sid)).unwrap();
            let mtime = fs::metadata(self.file(sid)).unwrap().modified().unwrap();
            fs::create_dir_all(self.archived(sid).parent().unwrap()).unwrap();
            fs::write(self.archived(sid), zstd::bulk::compress(&bytes, 3).unwrap()).unwrap();
            File::options().write(true).open(self.archived(sid)).unwrap().set_modified(mtime).unwrap();
        }
        /// Move the transcript's mtime, as any write would (whatever the
        /// clock's granularity).
        fn touch(&self, sid: &str, secs: u64) {
            let f = File::options().write(true).open(self.file(sid)).unwrap();
            f.set_modified(SystemTime::now() + std::time::Duration::from_secs(secs)).unwrap();
        }
        fn messages(&self) -> u64 {
            stats(&self.index_dir()).unwrap()["messages"].as_u64().unwrap()
        }
        fn update_with(&self, max_seconds: Option<f64>) -> Value {
            update(&UpdateOpts {
                index_dir: self.index_dir(),
                roots: vec![("main".into(), self.t.0.join("projects"))],
                archives: vec![("main".into(), self.t.0.join("archive/main"))],
                max_seconds,
                threads: 2,
            })
            .unwrap()
        }
        fn update(&self) -> Value {
            self.update_with(None)
        }
        fn search(&self, q: &str) -> Value {
            search(&SearchOpts { index_dir: self.index_dir(), query: q.into(), links: vec![], limit: 10, snippets: 3 }).unwrap()
        }
        fn sessions(&self, q: &str) -> Vec<String> {
            self.search(q)["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s["sessionId"].as_str().unwrap().to_string())
                .collect()
        }
    }

    fn lines(ls: &[String]) -> String {
        ls.iter().map(|l| format!("{l}\n")).collect()
    }

    #[test]
    fn indexes_finds_and_groups_by_session_in_english_and_chinese() {
        let e = Env::new("basic");
        e.write("s1", &lines(&[user("please fix the billing retry"), assistant("Fixed the billing retry loop."), user("把上限改成 50")]));
        e.write("s2", &lines(&[user("unrelated work on the tokenizer")]));
        let r = e.update();
        assert_eq!(r["files"]["new"], 2);
        assert_eq!(r["messagesAdded"], 4);
        let s = e.search("billing");
        assert_eq!(s["totalSessions"], 1);
        assert_eq!(s["sessions"][0]["sessionId"], "s1");
        assert_eq!(s["sessions"][0]["hits"], 2);
        assert_eq!(s["sessions"][0]["account"], "main");
        assert_eq!(s["sessions"][0]["project"], "/w/acme");
        // Chinese: a two-character query, and a longer run as a phrase.
        assert_eq!(e.sessions("上限"), ["s1"]);
        assert_eq!(e.sessions("上限改成"), ["s1"]);
        assert!(e.sessions("上改").is_empty());
        // Every word must hold.
        assert!(e.sessions("billing tokenizer").is_empty());
        // The highlight points at the word, in UTF-16 units of the snippet.
        let sn = &e.search("上限")["sessions"][0]["snippets"][0];
        let text: Vec<u16> = sn["text"].as_str().unwrap().encode_utf16().collect();
        let h = &sn["highlights"][0];
        let (a, b) = (h[0].as_u64().unwrap() as usize, h[1].as_u64().unwrap() as usize);
        assert_eq!(String::from_utf16(&text[a..b]).unwrap(), "上限");
    }

    #[test]
    fn finds_what_was_typed_while_a_turn_ran_and_commands_as_typed() {
        let e = Env::new("midturn");
        let q = |text: &str, origin: &str| {
            json!({"type":"attachment","timestamp":"2026-11-05T10:00:00.000Z",
                "attachment":{"type":"queued_command","prompt":text,"commandMode":"prompt","origin":{"kind":origin}}})
            .to_string()
        };
        e.write("s1", &lines(&[user("start"), q("also rename the flamingo", "human")]));
        e.write("s2", &lines(&[user("start"), q("a peer says flamingo", "peer")]));
        e.write("s3", &lines(&[user("<command-name>/review</command-name><command-args>flamingo</command-args>")]));
        e.update();
        let mut found = e.sessions("flamingo");
        found.sort();
        assert_eq!(found, ["s1", "s3"]);
        assert_eq!(e.sessions("\"review flamingo\""), ["s3"]);
        assert!(e.sessions("command").is_empty());
    }

    #[test]
    fn a_links_role_is_yours_only_for_what_you_said() {
        let e = Env::new("link-roles");
        let at = "2026-11-05T10:00:00.000Z";
        let url = "https://example.com/role";
        let rec = |v: Value| lines(&[v.to_string()]);
        e.write("command", &rec(json!({"type":"system","subtype":"local_command","timestamp":at,
            "content":format!("<command-name>/review</command-name><command-args>{url}</command-args>")})));
        e.write("typed", &rec(json!({"type":"user","timestamp":at,"message":{"content":format!("see {url}")}})));
        e.write("queued", &rec(json!({"type":"attachment","timestamp":at,"attachment":{"type":"queued_command",
            "prompt":format!("see {url}"),"timestamp":"2026-11-05T09:00:00.000Z"}})));
        e.write("plugin", &rec(json!({"type":"user","timestamp":at,"origin":{"kind":"plugin"},"message":{"content":format!("see {url}")}})));
        e.write("schedule", &rec(json!({"type":"user","timestamp":at,"turnOrigin":"scheduled","message":{"content":format!("see {url}")}})));
        e.write("output", &rec(json!({"type":"user","timestamp":at,"message":{"content":format!("<local-command-stdout>{url}</local-command-stdout>")}})));
        e.update();
        let found = e.link_search("", &["example.com/role"]);
        let mut roles: Vec<(String, String, String)> = found["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                let sn = &s["snippets"][0];
                let text = |k: &str| sn[k].as_str().unwrap_or("").to_string();
                (s["sessionId"].as_str().unwrap().to_string(), text("role"), text("timestamp"))
            })
            .collect();
        roles.sort();
        let want = [
            ("command", "user", at),
            ("output", "other", at),
            ("plugin", "other", at),
            ("queued", "user", "2026-11-05T09:00:00.000Z"),
            ("schedule", "other", at),
            ("typed", "user", at),
        ];
        assert_eq!(roles, want.map(|(a, b, c)| (a.to_string(), b.to_string(), c.to_string())));
    }

    #[test]
    fn a_quoted_phrase_needs_its_words_adjacent() {
        let e = Env::new("phrase");
        e.write("s1", &lines(&[user("retry the billing job")]));
        e.write("s2", &lines(&[user("the billing retry failed")]));
        e.update();
        let mut both = e.sessions("billing retry");
        both.sort();
        assert_eq!(both, ["s1", "s2"]);
        assert_eq!(e.sessions("\"billing retry\""), ["s2"]);
        // An identifier is a phrase of its parts.
        e.write("s3", &lines(&[user("rename session_id everywhere")]));
        e.update();
        assert_eq!(e.sessions("session_id"), ["s3"]);
    }

    #[test]
    fn a_second_run_with_nothing_new_reads_nothing() {
        let e = Env::new("noop");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        let r = e.update();
        assert_eq!(r["files"]["unchanged"], 1);
        assert_eq!(r["messagesAdded"], 0);
        assert_eq!(r["commits"], 0);
    }

    #[test]
    fn appended_lines_are_indexed_once_and_a_partial_line_waits() {
        let e = Env::new("append");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        let tail = assistant("bravo zulu");
        let (head, rest) = tail.split_at(20);
        e.append("s1", head);
        let r = e.update();
        assert_eq!(r["messagesAdded"], 0, "a line without its newline is not read");
        assert!(e.sessions("bravo").is_empty());
        e.append("s1", &format!("{rest}\n"));
        let r = e.update();
        assert_eq!(r["files"]["appended"], 1);
        assert_eq!(r["messagesAdded"], 1);
        assert_eq!(e.search("bravo")["sessions"][0]["hits"], 1);
        assert_eq!(e.search("alpha")["sessions"][0]["hits"], 1, "old lines not indexed twice");
    }

    #[test]
    fn a_shrunk_or_rewritten_file_is_indexed_again() {
        let e = Env::new("rewrite");
        e.write("s1", &lines(&[user("alpha one"), user("alpha two")]));
        e.update();
        // Shrunk.
        e.write("s1", &lines(&[user("bravo")]));
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert!(e.sessions("alpha").is_empty());
        assert_eq!(e.sessions("bravo"), ["s1"]);
        // Same length, different bytes: the tail check catches it.
        let before = fs::metadata(e.file("s1")).unwrap().len();
        e.write("s1", &lines(&[user("delta")]));
        assert_eq!(fs::metadata(e.file("s1")).unwrap().len(), before);
        // mtime granularity: make sure it moved.
        let f = File::options().write(true).open(e.file("s1")).unwrap();
        f.set_modified(SystemTime::now() + std::time::Duration::from_secs(5)).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert!(e.sessions("bravo").is_empty());
        assert_eq!(e.sessions("delta"), ["s1"]);
    }

    #[test]
    fn a_deleted_transcript_leaves_the_index() {
        let e = Env::new("delete");
        e.write("s1", &lines(&[user("alpha")]));
        e.write("s2", &lines(&[user("alpha")]));
        e.update();
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["deleted"], 1);
        assert_eq!(e.sessions("alpha"), ["s2"]);
        assert_eq!(stats(&e.index_dir()).unwrap()["files"], 1);
    }

    #[test]
    fn a_deleted_transcript_with_an_archived_copy_stays_until_the_copy_goes() {
        let e = Env::new("archive-keep");
        e.write("s1", &lines(&[user("alpha"), assistant("bravo")]));
        e.write("s2", &lines(&[user("alpha")]));
        e.update();
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["keptFromArchive"], 1);
        assert_eq!(r["files"]["deleted"], 0);
        assert_eq!(r["bytesRead"], 0, "kept, not read again");
        let mut found = e.sessions("alpha");
        found.sort();
        assert_eq!(found, ["s1", "s2"]);
        assert_eq!(e.messages(), 3);
        // Nothing changed since: nothing to commit.
        let r = e.update();
        assert_eq!(r["commits"], 0);
        assert_eq!(r["files"]["unchanged"], 2);
        // The copy is deleted too: so is its text.
        fs::remove_file(e.archived("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["deleted"], 1);
        assert_eq!(e.sessions("alpha"), ["s2"]);
        assert_eq!(e.messages(), 1);
    }

    #[test]
    fn without_the_archive_option_a_deleted_transcript_still_leaves() {
        let e = Env::new("archive-off");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        let r = update(&UpdateOpts {
            index_dir: e.index_dir(),
            roots: vec![("main".into(), e.t.0.join("projects"))],
            archives: vec![],
            max_seconds: None,
            threads: 1,
        })
        .unwrap();
        assert_eq!(r["files"]["deleted"], 1);
        assert!(e.sessions("alpha").is_empty());
    }

    #[test]
    fn an_archived_copy_never_indexed_is_read_from_the_archive() {
        let e = Env::new("archive-new");
        e.write("old", &lines(&[user("charlie words"), assistant("delta")]));
        e.archive("old");
        fs::remove_file(e.file("old")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["archived"], 1);
        assert_eq!(r["files"]["new"], 1);
        assert_eq!(r["messagesAdded"], 2);
        let s = e.search("charlie");
        assert_eq!(s["sessions"][0]["sessionId"], "old");
        assert_eq!(s["sessions"][0]["account"], "main");
        // Read once: the next run finds it unchanged.
        let r = e.update();
        assert_eq!(r["commits"], 0);
        assert_eq!(r["files"]["unchanged"], 1);
    }

    #[test]
    fn an_archived_copy_holding_other_bytes_is_read_again_whole() {
        let e = Env::new("archive-other");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        // More was written after the last update, then archived, then deleted.
        e.append("s1", &lines(&[assistant("bravo")]));
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert_eq!(r["files"]["keptFromArchive"], 0);
        assert_eq!(e.sessions("bravo"), ["s1"]);
        assert_eq!(e.messages(), 2, "read again, not appended twice");
    }

    #[test]
    fn a_copy_that_records_no_size_is_read_rather_than_trusted() {
        let e = Env::new("archive-nosize");
        let body = lines(&[user("alpha")]);
        e.write("s1", &body);
        e.update();
        // A streamed frame with no pledged size: the header has no size.
        let mut enc = zstd::stream::write::Encoder::new(Vec::new(), 3).unwrap();
        enc.include_contentsize(false).unwrap();
        enc.write_all(body.as_bytes()).unwrap();
        let z = enc.finish().unwrap();
        assert_eq!(zstd_frame_content_size(&z[..18.min(z.len())]), None);
        fs::create_dir_all(e.archived("s1").parent().unwrap()).unwrap();
        fs::write(e.archived("s1"), z).unwrap();
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert_eq!(e.sessions("alpha"), ["s1"]);
        assert_eq!(e.messages(), 1);
    }

    #[test]
    fn a_restored_transcript_is_read_from_disk_again_once() {
        let e = Env::new("archive-restore");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        e.archive("s1");
        let body = fs::read(e.file("s1")).unwrap();
        fs::remove_file(e.file("s1")).unwrap();
        e.update();
        // CodeV's resume puts the transcript back at its path.
        fs::write(e.file("s1"), &body).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert_eq!(r["files"]["archived"], 0, "on disk: the copy is not a candidate");
        assert_eq!(e.messages(), 1);
        assert_eq!(e.update()["commits"], 0);
    }

    #[test]
    fn an_archive_whose_label_has_no_root_is_ignored() {
        let e = Env::new("archive-label");
        e.write("s1", &lines(&[user("alpha")]));
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        let none = walk_archives(
            &[("other".into(), e.t.0.join("projects"))],
            &[("main".into(), e.t.0.join("archive/main"))],
            &HashSet::new(),
            &mut Unscanned::default(),
        );
        assert!(none.is_empty());
        let some = walk_archives(
            &[("main".into(), e.t.0.join("projects"))],
            &[("main".into(), e.t.0.join("archive/main"))],
            &HashSet::new(),
            &mut Unscanned::default(),
        );
        assert_eq!(some.len(), 1);
        assert_eq!(some[0].path, e.file("s1").to_string_lossy());
    }

    #[test]
    fn the_frame_header_size_matches_the_bytes() {
        for n in [0usize, 1, 255, 256, 300, 65_791, 65_792, 70_000, 5_000_000] {
            let z = zstd::bulk::compress(&vec![b'a'; n], 3).unwrap();
            assert_eq!(zstd_frame_content_size(&z[..18.min(z.len())]), Some(n as u64), "{n} bytes");
        }
        assert_eq!(zstd_frame_content_size(b"{\"type\":\"user\"}"), None);
        assert_eq!(zstd_frame_content_size(&[0x28, 0xb5, 0x2f]), None);
    }

    #[test]
    fn a_branch_copy_is_skipped_only_while_its_source_is_on_disk() {
        let e = Env::new("fork");
        e.write("parent", &lines(&[user("original words")]));
        e.write("child", &lines(&[forked("original words", "parent"), user("child words")]));
        let r = e.update();
        assert_eq!(r["forkCopiesSkipped"], 1);
        assert_eq!(e.sessions("original"), ["parent"]);
        assert_eq!(e.sessions("child"), ["child"]);
        // A copy whose source is gone is the only copy left: keep it.
        e.write("orphan", &lines(&[forked("lonely words", "gone")]));
        e.update();
        assert_eq!(e.sessions("lonely"), ["orphan"]);
    }

    #[test]
    fn a_second_update_while_one_runs_exits_at_once() {
        let e = Env::new("lock");
        e.write("s1", &lines(&[user("alpha")]));
        let held = try_lock(&e.index_dir()).unwrap().expect("first lock");
        let r = e.update();
        assert_eq!(r["locked"], true);
        drop(held);
        assert_eq!(e.update()["locked"], false);
    }

    #[test]
    fn a_time_limited_run_commits_what_it_did_and_the_next_one_finishes() {
        let e = Env::new("deadline");
        e.write("s1", &lines(&[user("alpha")]));
        e.write("s2", &lines(&[user("alpha")]));
        let r = e.update_with(Some(0.0));
        assert_eq!(r["complete"], false);
        assert_eq!(stats(&e.index_dir()).unwrap()["indexComplete"], false);
        let r = e.update();
        assert_eq!(r["complete"], true);
        assert_eq!(e.search("alpha")["totalSessions"], 2);
    }

    #[test]
    fn the_index_directory_is_owner_only() {
        let e = Env::new("perm");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(e.index_dir()).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
        }
    }

    #[test]
    fn snippet_window_collapses_whitespace_and_keeps_offsets() {
        let text = format!("{}\n\nthe  needle here", "x ".repeat(200));
        let at = text.find("needle").unwrap();
        let (s, hl) = make_snippet(&text, &[at..at + 6], 10, 40);
        assert!(s.starts_with('…'));
        let u: Vec<u16> = s.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u[hl[0][0]..hl[0][1]]).unwrap(), "needle");
        assert!(!s.contains("  "));
    }

    // --- Incremental-update correctness (a local review, 2026-12) ---

    #[test]
    fn a_same_size_rewrite_that_keeps_the_last_line_is_indexed_again() {
        let e = Env::new("same-size");
        let last = assistant("unchanged last line");
        e.write("s1", &lines(&[user("alpha"), last.clone()]));
        e.update();
        // An earlier line changes, same length; the last line is identical,
        // so the tail check alone would call it an append of nothing.
        e.write("s1", &lines(&[user("bravo"), last]));
        e.touch("s1", 5);
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert!(e.sessions("alpha").is_empty());
        assert_eq!(e.sessions("bravo"), ["s1"]);
        assert_eq!(e.messages(), 2);
    }

    #[test]
    fn an_archive_of_a_rewritten_transcript_is_read_not_kept() {
        let e = Env::new("archive-rewrite");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        // Rewritten with the same length after the last update, then
        // archived (the copy holds the new text) and deleted.
        e.write("s1", &lines(&[user("bravo")]));
        e.touch("s1", 5);
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["keptFromArchive"], 0);
        assert_eq!(r["files"]["reindexed"], 1);
        assert!(e.sessions("alpha").is_empty());
        assert_eq!(e.sessions("bravo"), ["s1"]);
    }

    #[test]
    fn a_final_record_without_a_newline_is_read_from_an_archive() {
        let e = Env::new("archive-eof");
        // Live: the unterminated line is still being written, and waits.
        e.write("s1", &format!("{}\n{}", user("alpha"), user("omega")));
        e.update();
        assert!(e.sessions("omega").is_empty());
        // Archived like that: the copy is finished, so its last line counts
        // (and the documents from the transcript are not simply kept).
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["keptFromArchive"], 0);
        assert_eq!(e.sessions("omega"), ["s1"]);
        assert_eq!(e.messages(), 2);
        // Never indexed before: read whole, last line included.
        e.write("s2", &user("lonely"));
        e.archive("s2");
        fs::remove_file(e.file("s2")).unwrap();
        e.update();
        assert_eq!(e.sessions("lonely"), ["s2"]);
        assert_eq!(e.update()["commits"], 0, "and not read again");
    }

    #[test]
    fn a_cut_short_run_whose_work_disappeared_still_ends_complete() {
        let e = Env::new("deadline-gone");
        e.write("s1", &lines(&[user("alpha")]));
        let r = e.update_with(Some(0.0));
        assert_eq!(r["complete"], false);
        fs::remove_file(e.file("s1")).unwrap();
        let r = e.update();
        assert_eq!(r["complete"], true);
        assert_eq!(stats(&e.index_dir()).unwrap()["indexComplete"], true);
        // And from then on nothing is committed.
        assert_eq!(e.update()["commits"], 0);
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_directory_deletes_nothing_under_it() {
        use std::os::unix::fs::PermissionsExt;
        let e = Env::new("unreadable");
        e.write("s1", &lines(&[user("alpha")]));
        fs::create_dir_all(e.t.0.join("projects/-w-other")).unwrap();
        fs::write(e.t.0.join("projects/-w-other/s2.jsonl"), lines(&[user("alpha")])).unwrap();
        e.update();
        let slug = e.t.0.join("projects/-w-acme");
        fs::set_permissions(&slug, fs::Permissions::from_mode(0o000)).unwrap();
        let r = e.update();
        fs::set_permissions(&slug, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(r["files"]["deleted"], 0, "not listed is not deleted");
        assert_eq!(r["files"]["unscanned"], 1);
        let mut found = e.sessions("alpha");
        found.sort();
        assert_eq!(found, ["s1", "s2"]);
        // A directory that does not exist is empty, not unscanned.
        fs::remove_dir_all(e.t.0.join("projects/-w-other")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["deleted"], 1);
        assert_eq!(r["files"]["unscanned"], 0);
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_archive_keeps_what_its_copies_kept() {
        use std::os::unix::fs::PermissionsExt;
        let e = Env::new("archive-unreadable");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        e.update();
        let dir = e.t.0.join("archive/main");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
        let r = e.update();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(r["files"]["deleted"], 0);
        assert_eq!(e.sessions("alpha"), ["s1"]);
    }

    #[test]
    fn the_same_root_twice_indexes_each_transcript_once() {
        let e = Env::new("dup-root");
        e.write("s1", &lines(&[user("alpha")]));
        let root = ("main".to_string(), e.t.0.join("projects"));
        let r = update(&UpdateOpts {
            index_dir: e.index_dir(),
            roots: vec![root.clone(), root],
            archives: vec![],
            max_seconds: None,
            threads: 2,
        })
        .unwrap();
        assert_eq!(r["files"]["new"], 1);
        assert_eq!(e.messages(), 1);
        assert_eq!(e.search("alpha")["sessions"][0]["hits"], 1);
    }

    #[test]
    fn a_branch_copy_is_indexed_again_once_its_source_leaves_the_disk() {
        let e = Env::new("fork-gone");
        e.write("parent", &lines(&[user("original words")]));
        e.write("child", &lines(&[forked("original words", "parent"), user("child words")]));
        assert_eq!(e.update()["forkCopiesSkipped"], 1);
        // The source is deleted (no archived copy): the child's copy is the
        // only one left and must become searchable.
        fs::remove_file(e.file("parent")).unwrap();
        let r = e.update();
        assert_eq!(r["files"]["reindexed"], 1);
        assert_eq!(e.sessions("original"), ["child"]);
        assert_eq!(e.update()["commits"], 0, "and then it is stable");
    }

    #[test]
    fn an_archived_source_does_not_stand_in_for_a_branch_copy() {
        let e = Env::new("fork-archived");
        // The source's archived copy predates the message the branch copied.
        e.write("parent", &lines(&[user("early words")]));
        e.archive("parent");
        fs::remove_file(e.file("parent")).unwrap();
        e.write("child", &lines(&[forked("late words", "parent")]));
        let r = e.update();
        assert_eq!(r["forkCopiesSkipped"], 0);
        assert_eq!(e.sessions("late"), ["child"]);
    }

    // --- Query semantics ---

    #[test]
    fn a_cjk_phrase_does_not_join_two_separate_runs() {
        let e = Env::new("cjk-runs");
        e.write("apart", &lines(&[user("上限，限值")]));
        e.write("run", &lines(&[user("上限值")]));
        e.update();
        assert_eq!(e.sessions("上限值"), ["run"]);
        // Each run still found on its own.
        let mut both = e.sessions("限值");
        both.sort();
        assert_eq!(both, ["apart", "run"]);
        // A query with the same punctuation finds the same text.
        assert_eq!(e.sessions("\"上限，限值\""), ["apart"]);
    }

    #[test]
    fn a_word_too_long_to_index_still_separates_a_phrase() {
        let e = Env::new("long-gap");
        let junk = "a".repeat(65);
        e.write("s1", &lines(&[user(&format!("billing {junk} retry"))]));
        e.update();
        assert!(e.sessions("\"billing retry\"").is_empty());
        assert_eq!(e.sessions("billing retry"), ["s1"], "both words are there");
    }

    #[test]
    fn a_query_word_too_long_to_index_matches_nothing() {
        let e = Env::new("long-query");
        e.write("s1", &lines(&[user("the needle is here")]));
        e.update();
        let long = "b".repeat(65);
        let s = e.search(&format!("needle {long}"));
        assert_eq!(s["totalSessions"], 0, "every word must hold, and this one cannot");
        assert_eq!(s["unsearchable"][0], long);
        // Punctuation alone is no word, and is not that.
        let s = e.search("needle --");
        assert_eq!(s["totalSessions"], 1);
        assert!(s.get("unsearchable").is_none());
    }

    #[test]
    fn a_session_keeps_its_account_and_project_with_no_snippets() {
        let e = Env::new("no-snippets");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        let s = search(&SearchOpts { index_dir: e.index_dir(), query: "alpha".into(), links: vec![], limit: 10, snippets: 0 }).unwrap();
        let hit = &s["sessions"][0];
        assert_eq!(hit["account"], "main");
        assert_eq!(hit["project"], "/w/acme");
        assert_eq!(hit["snippets"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn the_snippet_shows_the_window_that_holds_the_most_highlights() {
        // Highlights at characters 300, 495 and 500; a 240-wide window that
        // starts 60 before its anchor. Anchored at 300 it shows [240, 480):
        // one. Anchored at 495 it shows [435, 675): two.
        let text = "x".repeat(600);
        let (s, hl) = make_snippet(&text, &[300..304, 495..499, 500..504], 60, 240);
        assert_eq!(hl.len(), 2, "{s}");
    }

    #[test]
    fn a_time_limit_too_large_for_the_clock_is_no_limit() {
        let e = Env::new("huge-deadline");
        e.write("s1", &lines(&[user("alpha")]));
        let r = e.update_with(Some(1e300));
        assert_eq!(r["complete"], true);
        assert_eq!(e.sessions("alpha"), ["s1"]);
    }

    #[test]
    fn an_archive_with_no_recorded_size_ends_its_batch() {
        let mk = |sid: &str, size: u64, archive: bool| Candidate {
            path: format!("/p/{sid}.jsonl"),
            account: "main".into(),
            session_id: sid.into(),
            size,
            mtime_ms: 0,
            ino: 0,
            archive: archive.then(|| format!("/a/{sid}.jsonl.zst")),
        };
        let cs = [mk("a", 10, false), mk("b", u64::MAX, true), mk("c", 10, false)];
        let work: Vec<Work> = cs.iter().map(|c| Work { c, kind: Kind::New, prev: None }).collect();
        assert_eq!(batch_end(&work, 0), 2, "a size that is not known is as much as a batch holds");
        assert_eq!(batch_end(&work, 2), 3);
    }

    // --- link: (links.rs) -------------------------------------------------

    const THREAD_URL: &str = "https://acme.slack.com/archives/C01ABCDEF/p1733812399000200?thread_ts=1733812345.123456&cid=C01ABCDEF";

    fn slack_tool_call(channel: &str, ts: &str) -> String {
        json!({"type":"assistant","timestamp":"2026-11-03T10:00:00.000Z","message":{"role":"assistant","content":[
            {"type":"tool_use","id":"t1","name":"mcp__plugin_slack_slack__slack_read_thread","input":{"channel_id":channel,"message_ts":ts}}]}}).to_string()
    }
    fn tool_result(text: &str) -> String {
        json!({"type":"user","timestamp":"2026-11-04T10:00:00.000Z","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t1","content":text}]}}).to_string()
    }
    fn attachment(text: &str) -> String {
        json!({"type":"attachment","timestamp":"2026-11-05T10:00:00.000Z","attachment":{"content":text}}).to_string()
    }
    fn queued(text: &str) -> String {
        json!({"type":"attachment","timestamp":"2026-11-05T10:00:00.000Z","attachment":{"type":"queued_command","prompt":text}}).to_string()
    }

    impl Env {
        fn link_search(&self, q: &str, links: &[&str]) -> Value {
            search(&SearchOpts {
                index_dir: self.index_dir(),
                query: q.into(),
                links: links.iter().map(|s| s.to_string()).collect(),
                limit: 10,
                snippets: 3,
            })
            .unwrap()
        }
        fn link_sessions(&self, q: &str, links: &[&str]) -> Vec<String> {
            let mut v: Vec<String> = self.link_search(q, links)["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s["sessionId"].as_str().unwrap().to_string())
                .collect();
            v.sort();
            v
        }
    }

    #[test]
    fn a_pasted_thread_link_finds_the_session_that_only_called_the_slack_tool() {
        let e = Env::new("link-mcp");
        e.write("s1", &lines(&[user("summarise that thread"), slack_tool_call("C01ABCDEF", "1733812345.123456")]));
        e.write("s2", &lines(&[user(&format!("look at {THREAD_URL}"))]));
        e.write("s3", &lines(&[slack_tool_call("C01ABCDEF", "1733899999.000001")]));
        e.update();
        assert_eq!(e.link_sessions("", &[THREAD_URL]), ["s1", "s2"]);
        let r = e.link_search("", &[THREAD_URL]);
        let sn = &r["sessions"][0]["snippets"][0];
        assert_eq!(sn["field"], "link");
        assert_eq!(sn["text"], "slack:c01abcdef/1733812345.123456");
        assert_eq!(sn["highlights"], json!([[0, 33]]));
        // Where the link was written, the written link is shown, not the key.
        let by_sid = |sid: &str| {
            r["sessions"].as_array().unwrap().iter().find(|x| x["sessionId"] == sid).unwrap()["snippets"][0].clone()
        };
        assert_eq!(by_sid("s1")["role"], "tool_use");
        assert_eq!(by_sid("s1")["text"], "slack:c01abcdef/1733812345.123456");
        assert_eq!(by_sid("s2")["text"], THREAD_URL[8..].to_ascii_lowercase());
    }

    #[test]
    fn a_link_hit_carries_the_words_around_it() {
        let e = Env::new("link-context");
        let said = format!("why did this fail? {THREAD_URL} please look");
        e.write("s1", &lines(&[user("first"), user(&said), slack_tool_call("C01ABCDEF", "1733812345.123456")]));
        e.update();
        let r = e.link_search("", &[THREAD_URL]);
        let sns = r["sessions"][0]["snippets"].as_array().unwrap().clone();
        let spoken = sns.iter().find(|s| s["role"] == "user").unwrap();
        // The link terms stay in `text`; `context` is the sentence, the link
        // (as written, scheme included) highlighted.
        assert_eq!(spoken["text"], THREAD_URL[8..].to_ascii_lowercase());
        let c = &spoken["context"];
        assert_eq!(c["text"], said);
        let h = c["highlights"].as_array().unwrap();
        assert_eq!(h.len(), 1);
        let (a, b) = (h[0][0].as_u64().unwrap() as usize, h[0][1].as_u64().unwrap() as usize);
        assert_eq!(&said[a..b], THREAD_URL, "ASCII text: UTF-16 and byte offsets agree");
        // A Slack call with two bare fields has no sentence: no context.
        let call = sns.iter().find(|s| s["role"] == "tool_use").unwrap();
        assert!(call.get("context").is_none());
        // A transcript only in the archive is not read back.
        e.archive("s1");
        fs::remove_file(e.file("s1")).unwrap();
        e.update();
        let r = e.link_search("", &[THREAD_URL]);
        assert!(r["sessions"][0]["snippets"].as_array().unwrap().iter().all(|s| s.get("context").is_none()));
    }

    #[test]
    fn links_in_tool_results_and_queued_prompts_are_found_by_substring() {
        let e = Env::new("link-anywhere");
        e.write("s1", &lines(&[tool_result("see https://github.com/acme/app/pull/12 for details")]));
        e.write("s2", &lines(&[queued("and look at https://docs.example.com/page too")]));
        e.write("s3", &lines(&[user("no links here")]));
        e.update();
        assert_eq!(e.link_sessions("", &["acme/app#12"]), ["s1"]);
        assert_eq!(e.link_sessions("", &["github.com/acme"]), ["s1"]);
        assert_eq!(e.link_sessions("", &["docs.example"]), ["s2"]);
        assert!(e.link_sessions("", &["acme/app#1"]).is_empty(), "a reference matches its number exactly");
        // A prompt queued while Claude was busy is yours.
        let sn = &e.link_search("", &["docs.example"])["sessions"][0]["snippets"][0];
        assert_eq!(sn["role"], "user");
        assert_eq!(sn["timestamp"], "2026-11-05T10:00:00.000Z");
    }

    #[test]
    fn links_in_loaded_instructions_and_other_records_match_no_session() {
        // What nearly every transcript carries: the loaded CLAUDE.md and
        // memory, the API request copy, the last prompt, a skill body
        // (isMeta), a compact summary, a pr-link record. A link written in
        // CLAUDE.md must not match every session.
        let doc = "https://github.com/acme/rules/pull/7";
        let instructions = json!({"type":"attachment","timestamp":"2026-11-05T10:00:00.000Z",
            "attachment":{"type":"instructions","files":[{"path":"CLAUDE.md","content":format!("rules: see {doc} first")}]}}).to_string();
        let memory = json!({"type":"attachment","attachment":{"type":"nested_memory","content":format!("memo {doc}")}}).to_string();
        // The request copy holds the conversation's own records, nested.
        let blob = json!({"type":"api-request-blob","messages":[{"type":"user","message":{"role":"user","content":format!("system {doc}")}}]}).to_string();
        let last = json!({"type":"last-prompt","lastPrompt":format!("about {doc}")}).to_string();
        let meta = json!({"type":"user","isMeta":true,"message":{"role":"user","content":format!("skill body {doc}")}}).to_string();
        let compact = json!({"type":"user","isCompactSummary":true,"message":{"role":"user","content":format!("summary {doc}")}}).to_string();
        let pr = json!({"type":"pr-link","prUrl":doc}).to_string();
        let others = [instructions, memory, blob, last, meta, compact, pr, attachment(doc)];
        let e = Env::new("link-not-config");
        e.write("cfg", &lines(&others));
        let mut with_user: Vec<String> = others.to_vec();
        with_user.push(user("can you review https://github.com/acme/rules/pull/7 today?"));
        e.write("said", &lines(&with_user));
        e.update();
        assert_eq!(e.link_sessions("", &["https://github.com/acme/rules/pull/7"]), ["said"]);
        assert_eq!(e.link_sessions("", &["acme/rules"]), ["said"]);
        let r = e.link_search("", &["acme/rules#7"]);
        let sns = r["sessions"][0]["snippets"].as_array().unwrap();
        assert_eq!(sns.len(), 1, "only the user line: {sns:?}");
        assert_eq!(sns[0]["role"], "user");
        assert_eq!(r["sessions"][0]["hits"], 1);
    }

    #[test]
    fn a_message_from_another_session_keeps_its_links_a_skill_body_does_not() {
        let meta = |extra: Value, text: &str| {
            let mut r = json!({"type":"user","isMeta":true,"timestamp":"2026-11-05T10:00:00.000Z","message":{"role":"user","content":text}});
            for (k, v) in extra.as_object().unwrap() {
                r[k] = v.clone();
            }
            r.to_string()
        };
        let peer = json!({"origin":{"kind":"peer","from":"uds:/tmp/a.sock","name":"other session"}});
        let queued_as = |mode: &str, kind: &str, text: &str| {
            json!({"type":"attachment","timestamp":"2026-11-05T10:00:00.000Z","attachment":{"type":"queued_command",
                "commandMode":mode,"origin":{"kind":kind},"prompt":text}}).to_string()
        };
        let e = Env::new("link-peer");
        e.write("peer", &lines(&[meta(peer, "Message from another session: please look at https://github.com/acme/app/pull/41")]));
        e.write("skill", &lines(&[meta(json!({}), "Base directory for this skill. See https://github.com/acme/app/pull/41")]));
        e.write("queued-peer", &lines(&[queued_as("prompt", "peer", "and https://example.com/handed here")]));
        e.write("queued-you", &lines(&[queued_as("prompt", "human", "and https://example.com/handed too")]));
        e.write("queued-task", &lines(&[queued_as("task-notification", "task-notification", "done: https://example.com/handed")]));
        e.update();
        assert_eq!(e.link_sessions("", &["acme/app#41"]), ["peer"]);
        let role = |sid: &str| {
            let r = e.link_search("", &["example.com/handed"]);
            let s = r["sessions"].as_array().unwrap().iter().find(|s| s["sessionId"] == sid).unwrap().clone();
            s["snippets"][0]["role"].as_str().unwrap().to_string()
        };
        let r = e.link_search("", &["acme/app#41"]);
        assert_eq!(r["sessions"][0]["snippets"][0]["role"], "peer");
        assert_eq!(role("queued-peer"), "peer");
        assert_eq!(role("queued-you"), "user");
        assert_eq!(role("queued-task"), "other");
    }

    #[test]
    fn a_branch_copy_of_a_queued_prompt_is_its_sources() {
        let e = Env::new("link-fork-queued");
        e.write("p1", &lines(&[queued("check https://example.com/queued please")]));
        let copy = json!({"type":"attachment","forkedFrom":{"sessionId":"p1","messageUuid":"m"},"timestamp":"2026-11-05T10:00:00.000Z",
            "attachment":{"type":"queued_command","prompt":"check https://example.com/queued please"}}).to_string();
        e.write("c1", &lines(&[copy, user("my own words")]));
        e.update();
        assert_eq!(e.link_sessions("", &["example.com/queued"]), ["p1"]);
    }

    #[test]
    fn repeated_link_lines_count_once_and_snippets_follow_line_order() {
        let e = Env::new("link-repeat");
        let said = "the deploy https://example.com/run/1 failed";
        e.write(
            "s1",
            &lines(&[
                user("first https://example.com/run/1 look"),
                tool_result("log at https://example.com/run/1"),
                tool_result("log at https://example.com/run/1"),
                user(said),
                user(said),
            ]),
        );
        e.update();
        let r = e.link_search("", &["example.com/run/1"]);
        let s1 = &r["sessions"][0];
        // Five lines, three distinct: the repeated tool result and the
        // repeated message count once each (role, links and text alike).
        assert_eq!(s1["hits"], 3);
        let offsets: Vec<u64> = s1["snippets"].as_array().unwrap().iter().map(|s| s["offset"].as_u64().unwrap()).collect();
        let mut sorted = offsets.clone();
        sorted.sort();
        assert_eq!(offsets, sorted, "earliest line first");
        assert_eq!(s1["snippets"][0]["context"]["text"], "first https://example.com/run/1 look");
    }

    #[test]
    fn a_session_shows_its_earliest_link_lines() {
        let e = Env::new("link-earliest");
        let ls: Vec<String> = (0..12).map(|i| user(&format!("step {i} https://example.com/run/2"))).collect();
        e.write("s1", &lines(&ls));
        e.update();
        let r = e.link_search("", &["example.com/run/2"]);
        let s1 = &r["sessions"][0];
        assert_eq!(s1["hits"], 12);
        let said: Vec<String> =
            s1["snippets"].as_array().unwrap().iter().map(|s| s["context"]["text"].as_str().unwrap().to_string()).collect();
        assert_eq!(said, ["step 0 https://example.com/run/2", "step 1 https://example.com/run/2", "step 2 https://example.com/run/2"]);
    }

    #[test]
    fn link_aggregation_counts_a_repeated_line_once_and_keeps_the_earliest() {
        let hit = |doc: u32, offset: u64, key: u64| Hit { score: 1.0, addr: DocAddress::new(0, doc), offset, key: Some(key) };
        let mut a = Agg::new(true);
        for (doc, offset, key) in [(5, 500, 1), (1, 100, 2), (2, 200, 2), (9, 900, 3), (3, 300, 4), (4, 400, 5)] {
            a.add(hit(doc, offset, key), 0, 2);
        }
        assert_eq!(a.hits, 5, "key 2 twice");
        a.trim(2);
        assert_eq!(a.top.iter().map(|h| h.offset).collect::<Vec<_>>(), [100, 300]);
        // Merging another segment: the union of keys, the earliest lines.
        let mut b = Agg::new(true);
        b.add(hit(7, 350, 4), 0, 2);
        b.add(hit(8, 60, 6), 0, 2);
        a.merge(b, 5);
        assert_eq!(a.hits, 6);
        // Key 4 from both segments: listed once, at its earliest line.
        assert_eq!(a.top.iter().map(|h| h.offset).collect::<Vec<_>>(), [60, 100, 300]);
        // Text parts count every hit and keep the best scores.
        let mut t = Agg::new(false);
        t.add(Hit { score: 1.0, key: None, ..hit(1, 10, 0) }, 0, 1);
        t.add(Hit { score: 3.0, key: None, ..hit(2, 20, 0) }, 0, 1);
        t.trim(1);
        assert_eq!((t.hits, t.top[0].offset), (2, 20));
    }

    #[test]
    fn text_and_link_must_both_hold_in_the_same_session() {
        let e = Env::new("link-and-text");
        e.write("s1", &lines(&[user("billing retry"), tool_result("https://example.com/x")]));
        e.write("s2", &lines(&[user("billing retry")]));
        e.write("s3", &lines(&[tool_result("https://example.com/x")]));
        e.update();
        assert_eq!(e.link_sessions("billing", &["example.com/x"]), ["s1"]);
        let r = e.link_search("billing", &["example.com/x"]);
        assert_eq!(r["sessions"][0]["hitsByField"], json!({"text": 1, "link": 1}));
        assert_eq!(r["sessions"][0]["hits"], 2);
        // A link is not text: `text:` does not see the tool result.
        assert!(e.sessions("example").is_empty());
    }

    #[test]
    fn a_link_appended_later_is_indexed_once() {
        let e = Env::new("link-append");
        e.write("s1", &lines(&[user("alpha")]));
        e.update();
        e.append("s1", &lines(&[tool_result("https://example.com/late")]));
        let r = e.update();
        assert_eq!(r["linkDocsAdded"], 1);
        assert_eq!(e.link_search("", &["example.com/late"])["totalHits"], 1);
        let r = e.update();
        assert_eq!(r["linkDocsAdded"], 0);
    }

    fn channel_read(id: &str, channel: &str) -> String {
        json!({"type":"assistant","timestamp":"2026-11-03T10:00:00.000Z","message":{"role":"assistant","content":[
            {"type":"tool_use","id":id,"name":"mcp__plugin_slack_slack__slack_read_channel","input":{"channel_id":channel}}]}}).to_string()
    }
    fn channel_result(id: &str, text: &str) -> String {
        json!({"type":"user","timestamp":"2026-11-03T10:00:05.000Z","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":id,"content":text}]}}).to_string()
    }

    #[test]
    fn a_slack_call_and_its_result_pair_across_updates() {
        let e = Env::new("link-split-call");
        e.write("s1", &lines(&[user("read the channel"), channel_read("r1", "C01ABCDEF")]));
        e.update();
        assert!(e.link_sessions("", &[THREAD_URL]).is_empty(), "the result is not there yet");
        // Two updates with other lines between: the call is still waited for.
        e.append("s1", &lines(&[assistant("waiting")]));
        assert_eq!(e.update()["files"]["appended"], 1);
        e.append("s1", &lines(&[channel_result("r1", "Message TS: 1733812345.123456")]));
        assert_eq!(e.update()["files"]["appended"], 1, "only the new lines are read");
        assert_eq!(e.link_sessions("", &[THREAD_URL]), ["s1"]);
        // Answered: nothing is carried on, so a repeat of the id pairs with nothing.
        let (_, state) = open_for_read(&e.index_dir()).unwrap();
        assert!(state.files.values().all(|f| f.pending_calls.is_empty()));
    }

    #[test]
    fn a_rewritten_file_forgets_the_calls_it_was_waiting_for() {
        let e = Env::new("link-split-rewrite");
        e.write("s1", &lines(&[user("read the channel please"), channel_read("r1", "C01ABCDEF")]));
        e.update();
        e.write("s1", &lines(&[channel_result("r1", "Message TS: 1733812345.123456")]));
        e.touch("s1", 5);
        assert_eq!(e.update()["files"]["reindexed"], 1);
        assert!(e.link_sessions("", &[THREAD_URL]).is_empty());
    }

    #[test]
    fn links_in_a_subagents_or_meta_assistant_records_match_no_session() {
        let doc = "https://github.com/acme/app/pull/51";
        let rec = |ty: &str, extra: Value| {
            let mut r = json!({"type":ty,"timestamp":"2026-11-05T10:00:00.000Z","message":{"role":ty,"content":[{"type":"text","text":format!("see {doc}")}]}});
            for (k, v) in extra.as_object().unwrap() {
                r[k] = v.clone();
            }
            r.to_string()
        };
        let e = Env::new("link-sidechain");
        e.write("side-asst", &lines(&[rec("assistant", json!({"isSidechain":true}))]));
        e.write("side-user", &lines(&[rec("user", json!({"isSidechain":true}))]));
        e.write("meta-asst", &lines(&[rec("assistant", json!({"isMeta":true}))]));
        e.write("main-asst", &lines(&[rec("assistant", json!({"isSidechain":false}))]));
        e.write("peer", &lines(&[rec("user", json!({"isMeta":true,"isSidechain":false,"origin":{"kind":"peer"}}))]));
        e.update();
        assert_eq!(e.link_sessions("", &[doc]), ["main-asst", "peer"]);
    }

    #[test]
    fn a_link_snippet_names_the_value_it_answers() {
        let e = Env::new("link-two-values");
        e.write("s1", &lines(&[user("a https://example.com/one here"), user("b https://github.com/acme/app/pull/12 there")]));
        e.update();
        let r = e.link_search("", &["acme/app#12", "example.com/one"]);
        let got: Vec<(String, String)> = r["sessions"][0]["snippets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| (s["text"].as_str().unwrap().to_string(), s["link"].as_str().unwrap().to_string()))
            .collect();
        assert_eq!(
            got,
            [
                ("github.com/acme/app/pull/12".to_string(), "acme/app#12".to_string()),
                ("example.com/one".to_string(), "example.com/one".to_string())
            ]
        );
    }

    #[test]
    fn a_branch_copy_does_not_repeat_its_sources_links() {
        let e = Env::new("link-fork");
        e.write("p1", &lines(&[user("https://example.com/shared")]));
        e.append("p1", &lines(&[tool_result("https://example.com/result")]));
        // A spoken line, and a tool result that is no message at all.
        let copy = json!({"type":"user","forkedFrom":{"sessionId":"p1","messageUuid":"m"},"timestamp":"2026-11-01T10:00:00.000Z",
            "message":{"content":"https://example.com/shared"}}).to_string();
        let copied_result = json!({"type":"user","forkedFrom":{"sessionId":"p1","messageUuid":"m2"},"timestamp":"2026-11-04T10:00:00.000Z",
            "message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"https://example.com/result"}]}}).to_string();
        e.write("c1", &lines(&[copy, copied_result]));
        e.update();
        assert_eq!(e.link_sessions("", &["example.com/shared"]), ["p1"]);
        assert_eq!(e.link_sessions("", &["example.com/result"]), ["p1"]);
    }

    #[test]
    fn an_empty_link_value_matches_nothing() {
        let e = Env::new("link-empty");
        e.write("s1", &lines(&[tool_result("https://example.com/x")]));
        e.update();
        assert!(e.link_sessions("", &[" "]).is_empty());
    }
}
