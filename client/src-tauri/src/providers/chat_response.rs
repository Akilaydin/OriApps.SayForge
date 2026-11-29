use serde_json::Value;

static THINKING_BLOCK: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
    regex::Regex::new(r"(?is)<think>.*?</think>").expect("valid thinking tag pattern")
});
static UNCLOSED_THINKING: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
    regex::Regex::new(r"(?i)</?think>").expect("valid thinking tag pattern")
});

/// Never treat a partial completion or provider reasoning as a transcript.
/// Only fixed, non-sensitive categories are returned on failure.
pub(super) fn response_text(body: &Value) -> Result<String, &'static str> {
    match body.pointer("/choices/0/finish_reason").and_then(Value::as_str) {
        Some("length") => return Err("length"),
        Some("content_filter") => return Err("content_filter"),
        Some("tool_calls") => return Err("tool_calls"),
        Some("function_call") => return Err("function_call"),
        _ => {}
    }
    let text = match body.pointer("/choices/0/message/content") {
        Some(Value::String(value)) => value.clone(),
        Some(Value::Array(parts)) => parts.iter()
            .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<String>(),
        _ => String::new(),
    };
    let clean = THINKING_BLOCK.replace_all(&text, "");
    if UNCLOSED_THINKING.is_match(&clean) {
        return Err("unclosed_thinking");
    }
    Ok(clean.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn drops_reasoning_parts_and_thinking_blocks() {
        let body = json!({"choices":[{"finish_reason":"stop","message":{"content":[
            {"type":"reasoning","text":"Private reasoning"},
            {"type":"thinking","text":"Private thinking"},
            {"type":"text","text":"<THINK>Hidden</think>First "},
            {"type":"text","text":"second"}
        ]}}]});
        assert_eq!(response_text(&body), Ok("First second".into()));
        let body = json!({"choices":[{"message":{"content":"<think>Incomplete"}}]});
        assert_eq!(response_text(&body), Err("unclosed_thinking"));
    }

    #[test]
    fn rejects_explicitly_incomplete_or_non_text_completions() {
        for reason in ["length", "content_filter", "tool_calls", "function_call"] {
            let body = json!({"choices":[{"finish_reason":reason,"message":{"content":"Partial"}}]});
            assert_eq!(response_text(&body), Err(reason));
        }
        assert_eq!(response_text(&json!({"choices":[]})), Ok(String::new()));
    }
}
