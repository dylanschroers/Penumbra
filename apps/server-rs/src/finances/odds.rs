//! Odds from The Odds API, read-only, and the arbitrage they hold.

use std::{
    collections::BTreeMap,
    fmt,
    path::Path,
    time::{Duration, Instant},
};

use p256::elliptic_curve::zeroize::Zeroizing;
use serde::{Deserialize, Serialize};

pub const BASE_URL: &str = "https://api.the-odds-api.com";
const CACHE_FOR: Duration = Duration::from_mins(10);
const REFRESH_GAP: Duration = Duration::from_mins(1);
/// A price the feed has not seen for this long may be pulled at the book.
const STALE_AFTER: jiff::SignedDuration = jiff::SignedDuration::from_mins(20);

pub const DEFAULT_SPORTS: &[&str] = &[
    "americanfootball_nfl",
    "americanfootball_ncaaf",
    "basketball_nba",
    "basketball_ncaab",
    "icehockey_nhl",
];

/// New Jersey's books on the feed, then the exchanges. bet365 and Borgata
/// are not on it.
pub const DEFAULT_BOOKMAKERS: &[&str] = &[
    "draftkings",
    "fanduel",
    "betmgm",
    "williamhill_us",
    "betrivers",
    "fanatics",
    "espnbet",
    "hardrockbet",
    "ballybet",
    "betparx",
    "kalshi",
    "novig",
    "prophetx",
    "polymarket_us",
];

pub const MARKETS: &[&str] = &["h2h", "spreads", "totals"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OddsSettings {
    pub sports: Vec<String>,
    pub bookmakers: Vec<String>,
    pub markets: Vec<String>,
}

impl Default for OddsSettings {
    fn default() -> Self {
        Self {
            sports: DEFAULT_SPORTS.iter().map(|s| (*s).to_owned()).collect(),
            bookmakers: DEFAULT_BOOKMAKERS.iter().map(|s| (*s).to_owned()).collect(),
            markets: vec!["h2h".to_owned()],
        }
    }
}

impl OddsSettings {
    /// Feed credits one refresh costs: each market, for every ten books, per sport.
    #[must_use]
    pub fn credits_per_refresh(&self) -> usize {
        self.sports.len() * self.markets.len() * self.bookmakers.len().div_ceil(10)
    }
}

/// A comma list of feed keys, or `None` when one is not `[a-z0-9_]`.
#[must_use]
pub fn parse_keys(raw: &str) -> Option<Vec<String>> {
    let keys: Vec<String> = raw
        .split(',')
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_owned)
        .collect();
    let valid = !keys.is_empty()
        && keys.iter().all(|key| {
            key.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        });
    valid.then_some(keys)
}

#[derive(Debug, thiserror::Error)]
pub enum OddsError {
    #[error("the odds key file could not be used: {0}")]
    KeyFile(String),
    #[error("the odds feed refused the key; check PENUMBRA_ODDS_KEY_FILE")]
    Unauthorized,
    #[error("the odds feed's monthly credits are used up")]
    OutOfCredits,
    #[error("the odds feed answered {status} for {sport}: {body}")]
    Upstream {
        status: u16,
        sport: String,
        body: String,
    },
    #[error("the odds feed could not be reached: {0}")]
    Unreachable(String),
    #[error("the odds feed sent something unexpected for {0}")]
    Shape(String),
}

pub struct OddsFeed {
    key: Zeroizing<String>,
    base_url: String,
    settings: OddsSettings,
    http: reqwest::Client,
    cache: tokio::sync::Mutex<Option<(Instant, String)>>,
}

impl fmt::Debug for OddsFeed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OddsFeed")
            .field("base_url", &self.base_url)
            .field("settings", &self.settings)
            .finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
struct Event {
    id: String,
    sport_key: String,
    #[serde(default)]
    sport_title: Option<String>,
    commence_time: String,
    home_team: String,
    away_team: String,
    #[serde(default)]
    bookmakers: Vec<Book>,
}

#[derive(Deserialize)]
struct Book {
    key: String,
    title: String,
    #[serde(default)]
    last_update: Option<String>,
    #[serde(default)]
    markets: Vec<Market>,
}

#[derive(Deserialize)]
struct Market {
    key: String,
    #[serde(default)]
    last_update: Option<String>,
    #[serde(default)]
    outcomes: Vec<Outcome>,
}

#[derive(Deserialize)]
struct Outcome {
    name: String,
    price: f64,
    #[serde(default)]
    point: Option<f64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Leg {
    pub book: String,
    pub book_title: String,
    pub outcome: String,
    pub point: Option<f64>,
    /// Decimal odds.
    pub price: f64,
    /// Share of the total stake, so every outcome pays the same.
    pub weight: f64,
    pub updated: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Arb {
    pub id: String,
    pub event_id: String,
    pub sport: String,
    pub event: String,
    pub commence: String,
    pub market: String,
    /// What every leg returns per unit staked in total, less one.
    pub margin: f64,
    pub legs: Vec<Leg>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Quota {
    remaining: Option<u64>,
    used: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot<'a> {
    as_of: String,
    sports: &'a [String],
    books: &'a [String],
    markets: &'a [String],
    events: usize,
    quota: Quota,
    arbs: Vec<Arb>,
}

impl OddsFeed {
    #[must_use]
    pub fn new(
        key: String,
        settings: OddsSettings,
        base_url: String,
        http: reqwest::Client,
    ) -> Self {
        Self {
            key: Zeroizing::new(key),
            base_url,
            settings,
            http,
            cache: tokio::sync::Mutex::new(None),
        }
    }

    /// A file holding only the key.
    pub fn from_file(
        path: &Path,
        settings: OddsSettings,
        http: reqwest::Client,
    ) -> Result<Self, OddsError> {
        super::private_file(path).map_err(OddsError::KeyFile)?;
        let text = Zeroizing::new(
            std::fs::read_to_string(path)
                .map_err(|error| OddsError::KeyFile(format!("{}: {error}", path.display())))?,
        );
        let key = text.trim();
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(OddsError::KeyFile(format!(
                "{} should hold only the key",
                path.display()
            )));
        }
        Ok(Self::new(
            key.to_owned(),
            settings,
            BASE_URL.to_owned(),
            http,
        ))
    }

    #[must_use]
    pub fn settings(&self) -> &OddsSettings {
        &self.settings
    }

    /// The arbs as JSON, cached ten minutes; a refresh within a minute of the
    /// last fetch gets the cache, so a busy button can't drain the credits.
    pub async fn snapshot(&self, refresh: bool) -> Result<String, OddsError> {
        let mut cache = self.cache.lock().await;
        if let Some((at, body)) = cache.as_ref() {
            let age = at.elapsed();
            if age < REFRESH_GAP || (!refresh && age < CACHE_FOR) {
                return Ok(body.clone());
            }
        }
        let body = self.fetch().await?;
        *cache = Some((Instant::now(), body.clone()));
        Ok(body)
    }

    async fn fetch(&self) -> Result<String, OddsError> {
        let mut events = Vec::new();
        let mut quota = Quota {
            remaining: None,
            used: None,
        };
        for sport in &self.settings.sports {
            let (mut page, remaining, used) = self.fetch_sport(sport).await?;
            events.append(&mut page);
            quota.remaining = remaining.or(quota.remaining);
            quota.used = used.or(quota.used);
        }
        let now = jiff::Timestamp::now();
        let snapshot = Snapshot {
            as_of: now.to_string(),
            sports: &self.settings.sports,
            books: &self.settings.bookmakers,
            markets: &self.settings.markets,
            events: events.len(),
            quota,
            arbs: find_arbs(&events, now),
        };
        serde_json::to_string(&snapshot).map_err(|_| OddsError::Shape("the snapshot".into()))
    }

    async fn fetch_sport(
        &self,
        sport: &str,
    ) -> Result<(Vec<Event>, Option<u64>, Option<u64>), OddsError> {
        let response = self
            .http
            .get(format!(
                "{}/v4/sports/{sport}/odds?{}",
                self.base_url,
                Zeroizing::new(
                    form_urlencoded::Serializer::new(String::new())
                        .append_pair("apiKey", self.key.as_str())
                        .append_pair("bookmakers", &self.settings.bookmakers.join(","))
                        .append_pair("markets", &self.settings.markets.join(","))
                        .append_pair("oddsFormat", "decimal")
                        .append_pair("dateFormat", "iso")
                        .finish()
                )
                .as_str()
            ))
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|error| OddsError::Unreachable(error.without_url().to_string()))?;
        let status = response.status();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse::<u64>().ok())
        };
        let remaining = header("x-requests-remaining");
        let used = header("x-requests-used");
        let text = response
            .text()
            .await
            .map_err(|error| OddsError::Unreachable(error.without_url().to_string()))?;
        match status.as_u16() {
            200 => {}
            401 => return Err(OddsError::Unauthorized),
            429 if remaining == Some(0) => return Err(OddsError::OutOfCredits),
            code => {
                return Err(OddsError::Upstream {
                    status: code,
                    sport: sport.to_owned(),
                    body: text.chars().take(300).collect(),
                });
            }
        }
        let events: Vec<Event> =
            serde_json::from_str(&text).map_err(|_| OddsError::Shape(sport.to_owned()))?;
        Ok((events, remaining, used))
    }
}

struct Price<'a> {
    book: &'a Book,
    outcome: &'a Outcome,
    updated: Option<&'a str>,
}

fn sport_label(event: &Event) -> String {
    match event.sport_key.as_str() {
        "americanfootball_nfl" => "NFL".to_owned(),
        "americanfootball_ncaaf" => "NCAAF".to_owned(),
        "basketball_nba" => "NBA".to_owned(),
        "basketball_ncaab" => "NCAAB".to_owned(),
        "icehockey_nhl" => "NHL".to_owned(),
        "baseball_mlb" => "MLB".to_owned(),
        key => event.sport_title.clone().unwrap_or_else(|| key.to_owned()),
    }
}

/// Which outcomes must be covered together: the whole market for moneylines,
/// one line for spreads (seen from the home side) and totals.
fn line_of(market: &str, event: &Event, outcome: &Outcome) -> Option<String> {
    match market {
        "h2h" => Some(String::new()),
        "spreads" => {
            let point = outcome.point?;
            let home = if outcome.name == event.home_team {
                point
            } else {
                -point
            };
            Some(format!("{home:+}"))
        }
        "totals" => outcome.point.map(|point| format!("{point}")),
        _ => None,
    }
}

fn is_fresh(updated: Option<&str>, now: jiff::Timestamp) -> bool {
    updated
        .and_then(|text| text.parse::<jiff::Timestamp>().ok())
        .is_none_or(|at| now.duration_since(at) <= STALE_AFTER)
}

/// Every outcome set where the best price for each outcome, across books,
/// pays back more than the total staked. Started events are skipped: their
/// prices move faster than the feed.
#[must_use]
#[allow(clippy::cast_precision_loss)]
fn find_arbs(events: &[Event], now: jiff::Timestamp) -> Vec<Arb> {
    let mut arbs = Vec::new();
    for event in events {
        let started = event
            .commence_time
            .parse::<jiff::Timestamp>()
            .map_or(true, |at| at <= now);
        if started {
            continue;
        }
        let mut lines: BTreeMap<(String, String), BTreeMap<String, Price>> = BTreeMap::new();
        let mut names: BTreeMap<String, std::collections::BTreeSet<String>> = BTreeMap::new();
        for book in &event.bookmakers {
            for market in &book.markets {
                let updated = market
                    .last_update
                    .as_deref()
                    .or(book.last_update.as_deref());
                for outcome in &market.outcomes {
                    names
                        .entry(market.key.clone())
                        .or_default()
                        .insert(outcome.name.clone());
                    if !outcome.price.is_finite() || outcome.price <= 1.0 || !is_fresh(updated, now)
                    {
                        continue;
                    }
                    let Some(line) = line_of(&market.key, event, outcome) else {
                        continue;
                    };
                    let best = lines
                        .entry((market.key.clone(), line))
                        .or_default()
                        .entry(outcome.name.clone())
                        .or_insert(Price {
                            book,
                            outcome,
                            updated,
                        });
                    if outcome.price > best.outcome.price {
                        *best = Price {
                            book,
                            outcome,
                            updated,
                        };
                    }
                }
            }
        }
        for ((market, line), best) in &lines {
            let needed = names.get(market).map_or(0, std::collections::BTreeSet::len);
            let covered = if market == "h2h" { needed } else { 2 };
            if best.len() < 2 || best.len() != covered {
                continue;
            }
            let books: std::collections::BTreeSet<&str> =
                best.values().map(|p| p.book.key.as_str()).collect();
            if books.len() < 2 {
                continue;
            }
            let total: f64 = best.values().map(|p| 1.0 / p.outcome.price).sum();
            if total >= 1.0 {
                continue;
            }
            let legs = best
                .values()
                .map(|p| Leg {
                    book: p.book.key.clone(),
                    book_title: p.book.title.clone(),
                    outcome: p.outcome.name.clone(),
                    point: p.outcome.point,
                    price: p.outcome.price,
                    weight: (1.0 / p.outcome.price) / total,
                    updated: p.updated.map(str::to_owned),
                })
                .collect();
            arbs.push(Arb {
                id: format!("{}:{market}:{line}", event.id),
                event_id: event.id.clone(),
                sport: sport_label(event),
                event: format!("{} at {}", event.away_team, event.home_team),
                commence: event.commence_time.clone(),
                market: market.clone(),
                margin: 1.0 / total - 1.0,
                legs,
            });
        }
    }
    arbs.sort_by(|a, b| b.margin.total_cmp(&a.margin));
    arbs
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::float_cmp)]

    use serde_json::json;

    use super::*;

    fn now() -> jiff::Timestamp {
        "2026-12-16T12:00:00Z".parse().unwrap()
    }

    fn events(value: &serde_json::Value) -> Vec<Event> {
        serde_json::from_value(value.clone()).unwrap()
    }

    fn book(key: &str, market: &str, outcomes: &serde_json::Value) -> serde_json::Value {
        json!({ "key": key, "title": key.to_uppercase(), "markets": [
            { "key": market, "last_update": "2026-12-16T11:55:00Z", "outcomes": outcomes }
        ]})
    }

    fn event(commence: &str, books: &[serde_json::Value]) -> serde_json::Value {
        json!({ "id": "e1", "sport_key": "basketball_nba", "commence_time": commence,
            "home_team": "Knicks", "away_team": "Celtics", "bookmakers": books })
    }

    #[test]
    fn finds_a_two_way_moneyline_arb_and_splits_the_stake() {
        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book(
                    "fanduel",
                    "h2h",
                    &json!([{ "name": "Knicks", "price": 2.2 }, { "name": "Celtics", "price": 1.7 }])
                ),
                book(
                    "draftkings",
                    "h2h",
                    &json!([{ "name": "Knicks", "price": 1.9 }, { "name": "Celtics", "price": 2.05 }])
                ),
            ]
        )]));
        let arbs = find_arbs(&list, now());
        assert_eq!(arbs.len(), 1);
        let arb = &arbs[0];
        assert_eq!(arb.sport, "NBA");
        assert_eq!(arb.event, "Celtics at Knicks");
        let total = 1.0 / 2.2 + 1.0 / 2.05;
        assert!((arb.margin - (1.0 / total - 1.0)).abs() < 1e-12);
        let by_book: Vec<(&str, &str)> = arb
            .legs
            .iter()
            .map(|l| (l.book.as_str(), l.outcome.as_str()))
            .collect();
        assert_eq!(by_book, [("draftkings", "Celtics"), ("fanduel", "Knicks")]);
        let payouts: Vec<f64> = arb.legs.iter().map(|l| l.weight * l.price).collect();
        assert!((payouts[0] - payouts[1]).abs() < 1e-12, "equal payout");
        assert!((arb.legs.iter().map(|l| l.weight).sum::<f64>() - 1.0).abs() < 1e-12);
    }

    #[test]
    fn needs_the_draw_covered_in_a_three_way_market() {
        let two = json!([{ "name": "Arsenal", "price": 3.0 }, { "name": "Chelsea", "price": 3.0 }]);
        let three = json!([{ "name": "Arsenal", "price": 2.0 }, { "name": "Chelsea", "price": 2.0 },
            { "name": "Draw", "price": 3.4 }]);
        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[book("a", "h2h", &two), book("b", "h2h", &three)]
        )]));
        let arbs = find_arbs(&list, now());
        assert_eq!(arbs.len(), 1, "1/3 + 1/3 + 1/3.4 < 1 once the draw counts");
        assert_eq!(arbs[0].legs.len(), 3);

        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book("a", "h2h", &two),
                book("b", "h2h", &json!([{ "name": "Draw", "price": 1.2 }]))
            ]
        )]));
        assert!(find_arbs(&list, now()).is_empty());
    }

    #[test]
    fn pairs_spreads_only_on_the_same_line() {
        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book(
                    "a",
                    "spreads",
                    &json!([{ "name": "Knicks", "price": 2.1, "point": -3.5 },
                        { "name": "Celtics", "price": 1.8, "point": 3.5 }])
                ),
                book(
                    "b",
                    "spreads",
                    &json!([{ "name": "Knicks", "price": 1.8, "point": -4.5 },
                        { "name": "Celtics", "price": 2.1, "point": 4.5 }])
                ),
            ]
        )]));
        assert!(
            find_arbs(&list, now()).is_empty(),
            "Knicks -3.5 and Celtics +4.5 are not one market"
        );

        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book(
                    "a",
                    "totals",
                    &json!([{ "name": "Over", "price": 2.1, "point": 221.5 },
                        { "name": "Under", "price": 1.8, "point": 221.5 }])
                ),
                book(
                    "b",
                    "totals",
                    &json!([{ "name": "Over", "price": 1.8, "point": 221.5 },
                        { "name": "Under", "price": 2.05, "point": 221.5 }])
                ),
            ]
        )]));
        let arbs = find_arbs(&list, now());
        assert_eq!(arbs.len(), 1);
        assert_eq!(arbs[0].market, "totals");
        assert_eq!(arbs[0].legs[0].point, Some(221.5));
    }

    #[test]
    fn skips_started_events_stale_prices_and_one_book() {
        let knicks =
            json!([{ "name": "Knicks", "price": 2.2 }, { "name": "Celtics", "price": 2.2 }]);
        let started = events(&json!([event(
            "2026-12-16T11:00:00Z",
            &[book("a", "h2h", &knicks)]
        )]));
        assert!(find_arbs(&started, now()).is_empty());

        let one_book = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[book("a", "h2h", &knicks)]
        )]));
        assert!(
            find_arbs(&one_book, now()).is_empty(),
            "a single book's mistake is not an arb anyone can take"
        );

        let mut stale = book(
            "b",
            "h2h",
            &json!([{ "name": "Knicks", "price": 1.5 }, { "name": "Celtics", "price": 3.0 }]),
        );
        stale["markets"][0]["last_update"] = json!("2026-12-16T11:00:00Z");
        let fresh = book(
            "a",
            "h2h",
            &json!([{ "name": "Knicks", "price": 2.2 }, { "name": "Celtics", "price": 1.6 }]),
        );
        let list = events(&json!([event("2026-12-16T20:00:00Z", &[fresh, stale])]));
        assert!(find_arbs(&list, now()).is_empty());
    }

    #[test]
    fn reads_key_lists_and_counts_credits() {
        assert_eq!(
            parse_keys(" draftkings, fanduel ,"),
            Some(vec!["draftkings".to_owned(), "fanduel".to_owned()])
        );
        assert_eq!(parse_keys("DraftKings"), None);
        assert_eq!(parse_keys(" , "), None);
        let settings = OddsSettings::default();
        assert_eq!(settings.credits_per_refresh(), 5 * 2);
    }

    #[test]
    fn refuses_a_key_file_others_can_read_or_one_with_more_than_a_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("odds.key");
        std::fs::write(&path, "abc123\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
            let error =
                OddsFeed::from_file(&path, OddsSettings::default(), crate::state::http_client())
                    .unwrap_err();
            assert!(error.to_string().contains("chmod 600"), "{error}");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert!(
            OddsFeed::from_file(&path, OddsSettings::default(), crate::state::http_client())
                .is_ok()
        );
        std::fs::write(&path, "KEY=abc123").unwrap();
        assert!(
            OddsFeed::from_file(&path, OddsSettings::default(), crate::state::http_client())
                .is_err()
        );
    }
}
