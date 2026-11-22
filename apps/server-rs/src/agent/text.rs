//! Cleaning a model's final answer, as `OpenAiEngine.runAgent` does.

use std::sync::LazyLock;

use regex::Regex;

use crate::js;

static THINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<think>.*?</think>").unwrap_or_else(|_| unreachable!()));
/// The prompt asks for no emoji; this enforces it.
static EMOJI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:\p{Extended_Pictographic}|[\x{1F3FB}-\x{1F3FF}\x{FE0F}\x{200D}])+")
        .unwrap_or_else(|_| unreachable!())
});
static SPACE_RUNS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t]{2,}").unwrap_or_else(|_| unreachable!()));

fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `/[ \t]+$/gm`: spaces and tabs before each JS line terminator and the end.
fn trim_line_ends(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut pending = String::new();
    for c in text.chars() {
        if c == ' ' || c == '\t' {
            pending.push(c);
            continue;
        }
        if !is_line_terminator(c) {
            result.push_str(&pending);
        }
        pending.clear();
        result.push(c);
    }
    result
}

#[must_use]
pub fn clean_answer(content: &str) -> String {
    let text = THINK.replace_all(content, "");
    let text = EMOJI.replace_all(&text, "");
    let text = SPACE_RUNS.replace_all(&text, " ");
    js::trim(&trim_line_ends(&text)).to_owned()
}
