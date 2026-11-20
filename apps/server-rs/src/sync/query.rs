//! `Number(request.query.since ?? 0)` with Fastify's `fast-querystring`.

use crate::js;

#[must_use]
pub fn since(query: Option<&str>) -> f64 {
    let values = values(query.unwrap_or_default(), "since");
    match values.as_slice() {
        [] => 0.0,
        [value] => js::to_number(value),
        _ => f64::NAN,
    }
}

/// Every value `fast-querystring` would give `wanted`, in order.
fn values(input: &str, wanted: &str) -> Vec<String> {
    let chars: Vec<char> = input.chars().collect();
    let mut found = Vec::new();
    let mut start: isize = -1;
    let mut equals: isize = -1;
    let (mut decode_key, mut decode_value, mut key_plus, mut value_plus) =
        (false, false, false, false);
    let slice = |from: isize, to: isize| -> String {
        let from = usize::try_from(from).unwrap_or(0);
        let to = usize::try_from(to).unwrap_or(0);
        chars
            .get(from..to)
            .map(|part| part.iter().collect())
            .unwrap_or_default()
    };
    for i in 0..=chars.len() {
        let index = isize::try_from(i).unwrap_or(isize::MAX);
        let c = chars.get(i).copied().unwrap_or('&');
        match c {
            '&' => {
                let has_value = equals > start;
                if !has_value {
                    equals = index;
                }
                let mut key = slice(start + 1, equals);
                if has_value || !key.is_empty() {
                    if key_plus {
                        key = key.replace('+', " ");
                    }
                    if decode_key {
                        key = decode(&key).filter(|k| !k.is_empty()).unwrap_or(key);
                    }
                    let mut value = String::new();
                    if has_value {
                        value = slice(equals + 1, index);
                        if value_plus {
                            value = value.replace('+', " ");
                        }
                        if decode_value {
                            value = decode(&value).filter(|v| !v.is_empty()).unwrap_or(value);
                        }
                    }
                    if key == wanted {
                        found.push(value);
                    }
                }
                start = index;
                equals = index;
                decode_key = false;
                decode_value = false;
                key_plus = false;
                value_plus = false;
            }
            '=' => {
                if equals <= start {
                    equals = index;
                } else {
                    decode_value = true;
                }
            }
            '+' => {
                if equals > start {
                    value_plus = true;
                } else {
                    key_plus = true;
                }
            }
            '%' => {
                if equals > start {
                    decode_value = true;
                } else {
                    decode_key = true;
                }
            }
            _ => {}
        }
    }
    found
}

/// `fast-decode-uri-component`: `None` for a malformed escape or invalid UTF-8.
fn decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '%' {
            let high = chars.next()?.to_digit(16)?;
            let low = chars.next()?.to_digit(16)?;
            bytes.push(u8::try_from(high << 4 | low).ok()?);
        } else {
            let mut buffer = [0; 4];
            bytes.extend_from_slice(c.encode_utf8(&mut buffer).as_bytes());
        }
    }
    String::from_utf8(bytes).ok()
}
