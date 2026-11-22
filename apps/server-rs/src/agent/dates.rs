//! `new Date(text).toISOString()` for due dates a model writes.
//!
//! Covers ECMAScript's date-time string format and the legacy forms V8
//! accepts that models actually produce. `contracts/agent-fixtures.json` holds
//! V8's answers; any other form is dropped, as an unparseable date is.

use std::sync::LazyLock;

use jiff::{civil::DateTime, tz::TimeZone};
use regex::Regex;

/// ECMAScript's time value range, in milliseconds either side of the epoch.
const MAX_TIME_MS: i64 = 8_640_000_000_000_000;

static ISO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^([+-]\d{6}|\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$",
    )
    .unwrap_or_else(|_| unreachable!())
});

const TIME: &str = r"(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(am|pm))?";
const MONTH: &str = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?";
const WEEKDAY: &str = r"(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?";
const ZONE: &str = r"(?:\s*(gmt|utc|z|[+-]\d{4}))?";

static DASHED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(\d{{4}})-(\d{{1,2}})-(\d{{1,2}})\s+{TIME}{ZONE}$"
    ))
    .unwrap_or_else(|_| unreachable!())
});
static SLASHED_YMD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(\d{{4}})/(\d{{1,2}})/(\d{{1,2}})(?:\s+{TIME})?{ZONE}$"
    ))
    .unwrap_or_else(|_| unreachable!())
});
static SLASHED_MDY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(\d{{1,2}})/(\d{{1,2}})/(\d{{4}})(?:\s+{TIME})?{ZONE}$"
    ))
    .unwrap_or_else(|_| unreachable!())
});
static MONTH_FIRST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^{WEEKDAY}{MONTH}\s+(\d{{1,2}}),?\s+(\d{{4}})(?:,?\s+{TIME})?{ZONE}$"
    ))
    .unwrap_or_else(|_| unreachable!())
});
static DAY_FIRST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^{WEEKDAY}(\d{{1,2}})\s+{MONTH},?\s+(\d{{4}})(?:,?\s+{TIME})?{ZONE}$"
    ))
    .unwrap_or_else(|_| unreachable!())
});

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Zone {
    Utc,
    Offset(i64),
    Local,
}

#[derive(Clone, Copy, Debug)]
struct Moment {
    year: i64,
    month: i64,
    day: i64,
    hour: i64,
    minute: i64,
    second: i64,
    millisecond: i64,
    zone: Zone,
}

/// The ISO-8601 string `Date.prototype.toISOString` gives, or `None` where
/// `new Date(text)` is an invalid date.
#[must_use]
pub fn to_iso(text: &str, local: &TimeZone) -> Option<String> {
    let moment = iso(text).or_else(|| legacy(text))?;
    let ms = epoch_ms(&moment, local)?;
    (ms.abs() <= MAX_TIME_MS).then(|| format_iso(ms))
}

fn number(captures: &regex::Captures<'_>, index: usize) -> Option<i64> {
    captures.get(index).and_then(|m| m.as_str().parse().ok())
}

fn iso(text: &str) -> Option<Moment> {
    let c = ISO.captures(text)?;
    let year_text = c.get(1)?.as_str();
    if year_text == "-000000" {
        return None;
    }
    let year: i64 = year_text.trim_start_matches('+').parse().ok()?;
    let month = number(&c, 2).unwrap_or(1);
    let day = number(&c, 3).unwrap_or(1);
    let has_time = c.get(4).is_some();
    let (hour, minute) = (number(&c, 4).unwrap_or(0), number(&c, 5).unwrap_or(0));
    let second = number(&c, 6).unwrap_or(0);
    let millisecond = c.get(7).map_or(0, |m| {
        let digits: String = m.as_str().chars().chain("00".chars()).take(3).collect();
        digits.parse().unwrap_or(0)
    });
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if day > days_in_month(year, month) && has_time {
        return None;
    }
    let midnight_next = hour == 24 && minute == 0 && second == 0 && millisecond == 0;
    if (hour > 23 && !midnight_next) || minute > 59 || second > 59 {
        return None;
    }
    let zone = match c.get(8).map(|m| m.as_str()) {
        Some("Z") => Zone::Utc,
        Some(offset) => Zone::Offset(offset_seconds(offset)?),
        None if has_time => Zone::Local,
        None => Zone::Utc,
    };
    Some(Moment {
        year,
        month,
        day,
        hour,
        minute,
        second,
        millisecond,
        zone,
    })
}

fn legacy(text: &str) -> Option<Moment> {
    let text = text.trim();
    // (year, month, day) group indexes and the first time group, per form.
    let forms: [(&Regex, [usize; 3], usize); 5] = [
        (&DASHED, [1, 2, 3], 4),
        (&SLASHED_YMD, [1, 2, 3], 4),
        (&SLASHED_MDY, [3, 1, 2], 4),
        (&MONTH_FIRST, [3, 1, 2], 4),
        (&DAY_FIRST, [3, 2, 1], 4),
    ];
    for (regex, [year, month, day], time) in forms {
        let Some(c) = regex.captures(text) else {
            continue;
        };
        let month = c
            .get(month)
            .map(|m| m.as_str())
            .and_then(|m| m.parse().ok().or_else(|| month_number(m)))?;
        let (year, day) = (number(&c, year)?, number(&c, day)?);
        let mut hour = number(&c, time).unwrap_or(0);
        let minute = number(&c, time + 1).unwrap_or(0);
        let second = number(&c, time + 2).unwrap_or(0);
        match c
            .get(time + 3)
            .map(|m| m.as_str().to_ascii_lowercase())
            .as_deref()
        {
            Some("am") if hour == 12 => hour = 0,
            Some("pm") if hour < 12 => hour += 12,
            Some(_) if hour > 12 => return None,
            _ => {}
        }
        if !(1..=12).contains(&month)
            || !(1..=31).contains(&day)
            || hour > 24
            || minute > 59
            || second > 59
        {
            return None;
        }
        let zone = match c
            .get(time + 4)
            .map(|m| m.as_str().to_ascii_lowercase())
            .as_deref()
        {
            None => Zone::Local,
            Some("gmt" | "utc" | "z") => Zone::Utc,
            Some(offset) => Zone::Offset(offset_seconds(offset)?),
        };
        return Some(Moment {
            year,
            month,
            day,
            hour,
            minute,
            second,
            millisecond: 0,
            zone,
        });
    }
    None
}

fn month_number(name: &str) -> Option<i64> {
    let prefix = name.get(..3)?.to_ascii_lowercase();
    [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ]
    .iter()
    .position(|month| *month == prefix)
    .and_then(|index| i64::try_from(index + 1).ok())
}

fn offset_seconds(text: &str) -> Option<i64> {
    let sign = if text.starts_with('-') { -1 } else { 1 };
    let digits: String = text.chars().filter(char::is_ascii_digit).collect();
    let hours: i64 = digits.get(..2)?.parse().ok()?;
    let minutes: i64 = digits.get(2..4)?.parse().ok()?;
    (hours < 24 && minutes < 60).then_some(sign * (hours * 3600 + minutes * 60))
}

fn is_leap(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Days since 1970-01-01 for a proleptic Gregorian date; day overflow rolls
/// into the next month, as `MakeDay` does.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let month_index = (month + 9) % 12;
    let day_of_year = (153 * month_index + 2) / 5;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468 + (day - 1)
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

fn epoch_ms(moment: &Moment, local: &TimeZone) -> Option<i64> {
    let days = days_from_civil(moment.year, moment.month, moment.day);
    let clock =
        ((moment.hour * 60 + moment.minute) * 60 + moment.second) * 1000 + moment.millisecond;
    let as_utc = days.checked_mul(86_400_000)?.checked_add(clock)?;
    match moment.zone {
        Zone::Utc => Some(as_utc),
        Zone::Offset(seconds) => as_utc.checked_sub(seconds * 1000),
        Zone::Local => {
            let normalized_days = as_utc.div_euclid(86_400_000);
            let in_day = as_utc.rem_euclid(86_400_000);
            let (year, month, day) = civil_from_days(normalized_days);
            let civil = DateTime::new(
                i16::try_from(year).ok()?,
                i8::try_from(month).ok()?,
                i8::try_from(day).ok()?,
                i8::try_from(in_day / 3_600_000).ok()?,
                i8::try_from(in_day / 60_000 % 60).ok()?,
                i8::try_from(in_day / 1000 % 60).ok()?,
                i32::try_from(in_day % 1000 * 1_000_000).ok()?,
            )
            .ok()?;
            local
                .to_timestamp(civil)
                .ok()
                .map(jiff::Timestamp::as_millisecond)
        }
    }
}

fn format_iso(ms: i64) -> String {
    let (year, month, day) = civil_from_days(ms.div_euclid(86_400_000));
    let in_day = ms.rem_euclid(86_400_000);
    let year = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else {
        format!("{}{:06}", if year < 0 { '-' } else { '+' }, year.abs())
    };
    format!(
        "{year}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1000 % 60,
        in_day % 1000
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_civil_days_both_ways() {
        for days in [-1_000_000, -1, 0, 1, 20_000, 2_932_896] {
            let (year, month, day) = civil_from_days(days);
            assert_eq!(days_from_civil(year, month, day), days);
        }
        assert_eq!(days_from_civil(2026, 2, 30), days_from_civil(2026, 3, 2));
    }
}
