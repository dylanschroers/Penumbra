//! Field checks the finance tables share, each matching its zod schema in
//! `packages/shared/src/validation`.

use serde_json::Value;

use crate::{
    js,
    sync::model::{Fields, is_integer, nullish, string},
};

pub const NOTES_MAX: usize = 10_000;

/// `z.number().int()` within `min..=max`. A whole float such as `5.0` counts.
pub fn integer(
    fields: &Fields,
    key: &'static str,
    min: i64,
    max: i64,
) -> Result<i64, &'static str> {
    let Some(Value::Number(number)) = fields.get(key) else {
        return Err("Expected number");
    };
    if !is_integer(number) {
        return Err("Expected integer");
    }
    let value = match number.as_i64() {
        Some(value) => value,
        None => whole_float(number.as_f64().ok_or("Number too large")?)?,
    };
    if (min..=max).contains(&value) {
        Ok(value)
    } else {
        Err("Number out of range")
    }
}

/// A whole float that fits in an `i64`.
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
fn whole_float(float: f64) -> Result<i64, &'static str> {
    if float >= i64::MIN as f64 && float < i64::MAX as f64 {
        Ok(float as i64)
    } else {
        Err("Number too large")
    }
}

/// A string of `min..=max` UTF-16 units, as zod counts length.
pub fn text(
    fields: &Fields,
    key: &'static str,
    min: usize,
    max: usize,
) -> Result<String, &'static str> {
    let value = string(fields, key)?;
    if (min..=max).contains(&js::utf16_len(&value)) {
        Ok(value)
    } else {
        Err("Invalid length")
    }
}

/// `z.string().max(max).default("")`.
pub fn label(fields: &Fields, key: &'static str, max: usize) -> Result<String, &'static str> {
    match fields.get(key) {
        None => Ok(String::new()),
        Some(_) => text(fields, key, 0, max),
    }
}

/// `z.string().max(10_000).nullish()`.
pub fn notes(fields: &Fields) -> Result<Option<String>, &'static str> {
    let notes = nullish(fields, "notes")?;
    if notes
        .as_deref()
        .is_some_and(|notes| js::utf16_len(notes) > NOTES_MAX)
    {
        return Err("Invalid notes");
    }
    Ok(notes)
}

/// `isoDate`: `YYYY-MM-DD` naming a day that exists.
pub fn date(fields: &Fields, key: &'static str) -> Result<String, &'static str> {
    let value = string(fields, key)?;
    if is_calendar_date(&value) {
        Ok(value)
    } else {
        Err("Invalid date")
    }
}

/// `tickerSymbol`: 1 to 20 of `A-Z`, `0-9`, `.`, `-` and `/`.
pub fn ticker(fields: &Fields, key: &'static str) -> Result<String, &'static str> {
    let value = string(fields, key)?;
    if is_ticker(&value) {
        Ok(value)
    } else {
        Err("Invalid symbol")
    }
}

#[must_use]
pub fn is_ticker(text: &str) -> bool {
    (1..=20).contains(&text.len())
        && text.bytes().all(|byte| {
            byte.is_ascii_uppercase() || byte.is_ascii_digit() || b".-/".contains(&byte)
        })
}

/// `YYYY-MM-DD` naming a day that exists, as `isoDate` checks.
#[must_use]
pub fn is_calendar_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        let part = text.get(range)?;
        if part.bytes().all(|byte| byte.is_ascii_digit()) {
            part.parse().ok()
        } else {
            None
        }
    };
    let (Some(year), Some(month), Some(day)) = (digits(0..4), digits(5..7), digits(8..10)) else {
        return false;
    };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn fields(value: &Value) -> Fields {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn checks_calendar_dates() {
        for good in ["2024-02-29", "2026-12-31", "2000-02-29"] {
            assert!(is_calendar_date(good), "{good}");
        }
        for bad in [
            "2026-02-29",
            "1900-02-29",
            "2026-13-01",
            "2026-00-10",
            "2026-1-01",
            "２０２６-01-01",
            "",
        ] {
            assert!(!is_calendar_date(bad), "{bad}");
        }
    }

    #[test]
    fn checks_integers_and_ranges() {
        let value = json!({ "n": 5.0, "f": 1.5, "s": "5", "big": 1e300 });
        let fields = fields(&value);
        assert_eq!(integer(&fields, "n", 1, 10), Ok(5));
        assert!(integer(&fields, "n", 6, 10).is_err());
        assert!(integer(&fields, "f", 0, 10).is_err());
        assert!(integer(&fields, "s", 0, 10).is_err());
        assert!(integer(&fields, "big", 0, i64::MAX).is_err());
        assert!(integer(&fields, "missing", 0, 10).is_err());
    }

    #[test]
    fn checks_tickers() {
        for good in ["VTI", "BRK.B", "BTC-USD", "A/B", "X1"] {
            assert!(is_ticker(good), "{good}");
        }
        for bad in ["", "vti", "VT I", "ÄPL", "ABCDEFGHIJKLMNOPQRSTU"] {
            assert!(!is_ticker(bad), "{bad}");
        }
    }

    #[test]
    fn defaults_labels_and_checks_lengths() {
        let value = json!({ "long": "x".repeat(101), "emoji": "😀".repeat(50) });
        let fields = fields(&value);
        assert_eq!(label(&fields, "missing", 100), Ok(String::new()));
        assert!(label(&fields, "long", 100).is_err());
        assert!(text(&fields, "emoji", 1, 100).is_ok());
        assert!(text(&fields, "emoji", 1, 99).is_err());
    }
}
