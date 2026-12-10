//! `codev-index` — full-text search over Claude Code transcripts, for CodeV.
//!
//! Every command prints ONE JSON object on stdout; errors print
//! `{"error": "..."}` on stderr with status 1 (2 for bad usage).

mod extract;
mod index;
mod time;
mod tokenizer;

use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "codev-index — full-text index over Claude Code session transcripts

Usage:
  codev-index update --index <dir> --root <label>=<projects dir> [--root ...]
                     [--archive <label>=<archive dir> ...]
                     [--max-seconds S] [--threads N]
      Index what changed since the last run: new transcripts, bytes appended
      to known ones, files rewritten or shrunk (indexed again), files deleted
      (removed). Only complete lines are read. A second update while one is
      running exits at once with \"locked\": true. --max-seconds stops at a
      file boundary and commits what is done (\"complete\": false).
      --archive names the account's directory in CodeV's transcript archive
      (<slug>/<sessionId>.jsonl.zst): a deleted transcript whose archived copy
      exists stays in the index, and one never indexed is read from the copy.
  codev-index search --index <dir> [--limit N] [--snippets K] [--json] <query>
      Sessions whose messages hold every word of <query>, best first, with up
      to K snippets each. \"quoted words\" must be adjacent. Highlight offsets
      are UTF-16 code units into the snippet text.
  codev-index stats --index <dir>
  codev-index extract --root <label>=<dir> ... [--threads N]
      Measurement aid: extract every message without indexing.
";

fn fail(code: u8, msg: &str) -> ExitCode {
    eprintln!("{}", serde_json::json!({ "error": msg }));
    ExitCode::from(code)
}

struct Args {
    index: Option<PathBuf>,
    roots: Vec<(String, PathBuf)>,
    archives: Vec<(String, PathBuf)>,
    limit: usize,
    snippets: usize,
    max_seconds: Option<f64>,
    threads: usize,
    words: Vec<String>,
}

fn parse(args: &[String]) -> Result<Args, String> {
    let default_threads =
        std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(1, 4)).unwrap_or(2);
    let mut a = Args {
        index: None,
        roots: Vec::new(),
        archives: Vec::new(),
        limit: 50,
        snippets: 3,
        max_seconds: None,
        threads: default_threads,
        words: Vec::new(),
    };
    let mut i = 0;
    let value = |i: &mut usize, name: &str| -> Result<String, String> {
        *i += 1;
        args.get(*i).cloned().ok_or_else(|| format!("{name} needs a value"))
    };
    while i < args.len() {
        let s = args[i].as_str();
        match s {
            "--index" => a.index = Some(PathBuf::from(value(&mut i, s)?)),
            "--root" | "--archive" => {
                let v = value(&mut i, s)?;
                let usage = format!("{s} takes <label>=<dir>");
                let (label, dir) = v.split_once('=').ok_or(usage.clone())?;
                if label.is_empty() || dir.is_empty() {
                    return Err(usage);
                }
                let list = if s == "--root" { &mut a.roots } else { &mut a.archives };
                list.push((label.to_string(), PathBuf::from(dir)));
            }
            "--limit" => a.limit = value(&mut i, s)?.parse().map_err(|_| "--limit needs a number")?,
            "--snippets" => a.snippets = value(&mut i, s)?.parse().map_err(|_| "--snippets needs a number")?,
            "--threads" => a.threads = value(&mut i, s)?.parse().map_err(|_| "--threads needs a number")?,
            "--max-seconds" => {
                a.max_seconds = Some(value(&mut i, s)?.parse().map_err(|_| "--max-seconds needs a number")?)
            }
            "--json" => {}
            "--" => {
                a.words.extend(args[i + 1..].iter().cloned());
                break;
            }
            _ if s.starts_with("--") => return Err(format!("unknown option {s}")),
            _ => a.words.push(s.to_string()),
        }
        i += 1;
    }
    Ok(a)
}

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = argv.first().map(String::as_str) else {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    };
    if matches!(cmd, "help" | "--help" | "-h") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let a = match parse(&argv[1..]) {
        Ok(a) => a,
        Err(e) => return fail(2, &e),
    };
    let need_index = || a.index.clone().ok_or_else(|| "--index <dir> is required".to_string());
    let result = match cmd {
        "update" => need_index().and_then(|dir| {
            if a.roots.is_empty() {
                return Err("update needs at least one --root <label>=<projects dir>".into());
            }
            index::update(&index::UpdateOpts {
                index_dir: dir,
                roots: a.roots.clone(),
                archives: a.archives.clone(),
                max_seconds: a.max_seconds,
                threads: a.threads,
            })
        }),
        "search" => need_index().and_then(|dir| {
            index::search(&index::SearchOpts {
                index_dir: dir,
                query: a.words.join(" "),
                limit: a.limit.max(1),
                snippets: a.snippets.min(10),
            })
        }),
        "stats" => need_index().and_then(|dir| index::stats(&dir)),
        "extract" => index::extract_only(&a.roots, a.threads),
        _ => return fail(2, &format!("unknown command {cmd}\n\n{USAGE}")),
    };
    match result {
        Ok(v) => {
            println!("{v}");
            ExitCode::SUCCESS
        }
        Err(e) => fail(if e.contains("needs") || e.contains("required") { 2 } else { 1 }, &e),
    }
}
