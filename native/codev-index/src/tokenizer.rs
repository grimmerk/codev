//! One analyzer for indexing AND querying, so a query is cut exactly the way
//! the text was:
//!
//! - **Latin and every other script with spaces**: runs of letters and digits,
//!   lowercased. Anything else separates — so `session_id` is `session` `id`,
//!   and a query for `session_id` becomes the phrase "session id".
//! - **CJK (Han, kana, Hangul, bopomofo)**: overlapping character bigrams —
//!   `上限值` is `上限` `限值` at consecutive positions — because the text has
//!   no spaces to cut on and a dictionary segmenter would be a large
//!   dependency that still guesses. A query of two or more CJK characters
//!   becomes a phrase of its bigrams, so it matches exactly that run. A run of
//!   ONE character (`改` between punctuation) is indexed as that unigram; a
//!   one-character query therefore only finds it standing alone. Two separate
//!   runs are one position apart (`上限，限值` is `上限` then, after a gap,
//!   `限值`), so a phrase never joins them into a run the text does not have.
//!   The katakana middle dot `・` and double hyphen `゠` are punctuation, not
//!   kana: they separate runs.
//! - Tokens longer than `MAX_TOKEN_BYTES` are dropped: in this corpus they are
//!   base64, minified code or hashes pasted into a prompt, never something a
//!   person types into a search box, and they bloat the term dictionary. A
//!   dropped token still takes its position, so the words on either side of
//!   it are not adjacent to a phrase.

use tantivy::tokenizer::{Token, TokenStream, Tokenizer};

pub const MAX_TOKEN_BYTES: usize = 64;

/// Scripts written without spaces between words.
pub fn is_cjk(c: char) -> bool {
    if matches!(c, '\u{30A0}' | '\u{30FB}') {
        return false; // ゠ ・ — punctuation inside the Katakana block
    }
    matches!(c as u32,
        0x3040..=0x309F     // Hiragana
        | 0x30A0..=0x30FF   // Katakana
        | 0x31F0..=0x31FF   // Katakana phonetic extensions
        | 0x3100..=0x312F   // Bopomofo
        | 0x31A0..=0x31BF   // Bopomofo extended
        | 0x3400..=0x4DBF   // CJK extension A
        | 0x4E00..=0x9FFF   // CJK unified ideographs
        | 0xF900..=0xFAFF   // CJK compatibility ideographs
        | 0xFF66..=0xFF9F   // Halfwidth katakana
        | 0x1100..=0x11FF   // Hangul jamo
        | 0x3130..=0x318F   // Hangul compatibility jamo
        | 0xAC00..=0xD7AF   // Hangul syllables
        | 0x20000..=0x2FA1F // CJK extensions B–F, compatibility supplement
    )
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() && !is_cjk(c)
}

/// Cut `text` into tokens. Pure; `offset_from`/`offset_to` are byte offsets.
pub fn tokenize(text: &str) -> Vec<Token> {
    tokenize_counting_dropped(text).0
}

/// `tokenize`, plus how many tokens were dropped for their length — a query
/// word that was dropped can match nothing.
pub fn tokenize_counting_dropped(text: &str) -> (Vec<Token>, usize) {
    let mut out: Vec<Token> = Vec::new();
    let mut position = 0usize;
    let mut dropped = 0usize;
    // `gap`: positions to leave empty before this token.
    let mut push = |out: &mut Vec<Token>, gap: usize, from: usize, to: usize, t: String| {
        position += gap;
        if t.len() > MAX_TOKEN_BYTES {
            dropped += 1;
        } else {
            out.push(Token { offset_from: from, offset_to: to, position, text: t, position_length: 1 });
        }
        position += 1;
    };
    // Whether the last token pushed came from a CJK run.
    let mut after_cjk = false;
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let end_of = |i: usize| -> usize { chars.get(i + 1).map(|(o, _)| *o).unwrap_or(text.len()) };
    let mut i = 0;
    while i < chars.len() {
        let (start, c) = chars[i];
        if is_cjk(c) {
            let mut j = i;
            while j + 1 < chars.len() && is_cjk(chars[j + 1].1) {
                j += 1;
            }
            // One empty position between two separate runs.
            let gap = usize::from(after_cjk);
            after_cjk = true;
            if j == i {
                push(&mut out, gap, start, end_of(i), c.to_string());
            } else {
                for k in i..j {
                    let mut t = String::with_capacity(8);
                    t.push(chars[k].1);
                    t.push(chars[k + 1].1);
                    push(&mut out, if k == i { gap } else { 0 }, chars[k].0, end_of(k + 1), t);
                }
            }
            i = j + 1;
        } else if is_word_char(c) {
            let mut j = i;
            while j + 1 < chars.len() && is_word_char(chars[j + 1].1) {
                j += 1;
            }
            let word = &text[start..end_of(j)];
            push(&mut out, 0, start, end_of(j), word.to_lowercase());
            after_cjk = false;
            i = j + 1;
        } else {
            i += 1;
        }
    }
    (out, dropped)
}

#[derive(Clone, Default)]
pub struct CodevTokenizer;

pub struct CodevTokenStream {
    tokens: Vec<Token>,
    index: usize,
}

impl Tokenizer for CodevTokenizer {
    type TokenStream<'a> = CodevTokenStream;
    fn token_stream<'a>(&'a mut self, text: &'a str) -> CodevTokenStream {
        CodevTokenStream { tokens: tokenize(text), index: usize::MAX }
    }
}

impl TokenStream for CodevTokenStream {
    fn advance(&mut self) -> bool {
        self.index = self.index.wrapping_add(1);
        self.index < self.tokens.len()
    }
    fn token(&self) -> &Token {
        &self.tokens[self.index]
    }
    fn token_mut(&mut self) -> &mut Token {
        &mut self.tokens[self.index]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(s: &str) -> Vec<String> {
        tokenize(s).into_iter().map(|t| t.text).collect()
    }

    #[test]
    fn latin_words_are_lowercased_and_split_on_anything_else() {
        assert_eq!(texts("Fix the session_id BUG, v1.0.86!"), ["fix", "the", "session", "id", "bug", "v1", "0", "86"]);
        assert_eq!(texts("Café naïve"), ["café", "naïve"]);
    }

    #[test]
    fn cjk_runs_become_overlapping_bigrams() {
        assert_eq!(texts("上限值"), ["上限", "限值"]);
        assert_eq!(texts("改"), ["改"]);
        assert_eq!(texts("ひらがなカタカナ"), ["ひら", "らが", "がな", "なカ", "カタ", "タカ", "カナ"]);
        assert_eq!(texts("한국어"), ["한국", "국어"]);
    }

    #[test]
    fn mixed_text_keeps_positions_consecutive_and_offsets_exact() {
        let s = "用 tantivy 建索引";
        let toks = tokenize(s);
        assert_eq!(toks.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(), ["用", "tantivy", "建索", "索引"]);
        assert_eq!(toks.iter().map(|t| t.position).collect::<Vec<_>>(), [0, 1, 2, 3]);
        for t in &toks {
            let slice = &s[t.offset_from..t.offset_to];
            assert_eq!(slice.to_lowercase(), t.text);
        }
    }

    #[test]
    fn cjk_punctuation_separates_runs() {
        assert_eq!(texts("設定，上限"), ["設定", "上限"]);
    }

    #[test]
    fn over_long_tokens_are_dropped() {
        let junk = "A".repeat(MAX_TOKEN_BYTES + 1);
        assert_eq!(texts(&format!("keep {junk} this")), ["keep", "this"]);
        // The dropped token keeps its position: `keep` and `this` are not
        // adjacent, as they are not in the text.
        let toks = tokenize(&format!("keep {junk} this"));
        assert_eq!(toks[1].position, 2);
        assert_eq!(tokenize_counting_dropped(&format!("keep {junk} this")).1, 1);
    }

    #[test]
    fn separate_cjk_runs_are_not_adjacent() {
        let pos = |s: &str| tokenize(s).into_iter().map(|t| (t.text, t.position)).collect::<Vec<_>>();
        assert_eq!(pos("上限值"), [("上限".into(), 0), ("限值".into(), 1)]);
        assert_eq!(pos("上限，限值"), [("上限".into(), 0), ("限值".into(), 2)]);
        assert_eq!(pos("上限 限值"), [("上限".into(), 0), ("限值".into(), 2)]);
        // Only between CJK runs: a Latin word in between already separates.
        assert_eq!(pos("上限 x 限值"), [("上限".into(), 0), ("x".into(), 1), ("限值".into(), 2)]);
    }

    #[test]
    fn the_katakana_middle_dot_separates() {
        assert_eq!(texts("猫・犬"), ["猫", "犬"]);
        assert_eq!(texts("コーヒー"), ["コー", "ーヒ", "ヒー"], "the long-vowel mark is kana");
    }
}
