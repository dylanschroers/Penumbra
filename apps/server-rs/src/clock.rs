//! Timestamps in the format `Date.prototype.toISOString` produces.

use std::sync::LazyLock;

use regex_lite::Regex;
use time::{OffsetDateTime, format_description::well_known::Rfc3339, macros::format_description};

/// zod 3's `z.string().datetime()` with default options.
static ZOD_DATETIME: LazyLock<Regex> = LazyLock::new(|| {
    let date = r"((\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\d|3[01])|(0[469]|11)-(0[1-9]|[12]\d|30)|(02)-(0[1-9]|1\d|2[0-8])))";
    let time = r"([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?";
    Regex::new(&format!("^{date}T{time}(Z)$")).unwrap_or_else(|_| unreachable!())
});

#[must_use]
pub fn is_zod_datetime(text: &str) -> bool {
    ZOD_DATETIME.is_match(text)
}

pub trait Clock: Send + Sync {
    fn now_ms(&self) -> i64;
}

#[derive(Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        i64::try_from(OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000)
            .unwrap_or(i64::MAX)
    }
}

/// `new Date(ms).toISOString()` for the years this server can see.
#[must_use]
pub fn iso_from_ms(ms: i64) -> String {
    let format =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)
        .ok()
        .and_then(|moment| moment.format(&format).ok())
        .unwrap_or_default()
}

/// `nextUpdatedAt`: an edit must outrank the version it was made from, even
/// on a slow clock, or last-write-wins discards it.
#[must_use]
pub fn next_updated_at(previous: &str, now_ms: i64) -> String {
    let next = ms_from_iso(previous).map_or(now_ms, |previous| now_ms.max(previous + 1));
    iso_from_ms(next)
}

/// `Date.parse` for the ISO-8601 strings this server stores; `None` is `NaN`.
#[must_use]
pub fn ms_from_iso(text: &str) -> Option<i64> {
    let moment = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    i64::try_from(moment.unix_timestamp_nanos() / 1_000_000).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_milliseconds() {
        let text = iso_from_ms(1_767_225_600_123);
        assert_eq!(text, "2026-01-01T00:00:00.123Z");
        assert_eq!(ms_from_iso(&text), Some(1_767_225_600_123));
        assert_eq!(ms_from_iso("not a date"), None);
    }
}
