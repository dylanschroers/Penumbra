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

/// What a venue charges to take a price.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fee {
    /// Per contract, `rate × price × (1 − price)`, price in dollars of a $1
    /// contract (Kalshi; Polymarket US is close to it).
    Contract(f64),
    /// A share of net winnings, charged only when the bet wins (`prophetx`).
    Winnings(f64),
}

impl Fee {
    /// Decimal odds after the fee: what a dollar returns once it is paid.
    #[must_use]
    pub fn apply(self, price: f64) -> f64 {
        match self {
            Self::Contract(rate) => after_fee(price, rate),
            Self::Winnings(rate) => 1.0 + (price - 1.0) * (1.0 - rate),
        }
    }
}

/// Novig charges nothing on pregame straight trades, and only pregame prices
/// are used, so it has no entry. From review sites, 2026-12; not the venues'
/// own schedules.
pub const DEFAULT_FEES: &[(&str, Fee)] = &[
    ("kalshi", Fee::Contract(0.07)),
    ("polymarket_us", Fee::Contract(0.07)),
    ("prophetx", Fee::Winnings(0.02)),
];

#[derive(Clone, Debug, PartialEq)]
pub struct OddsSettings {
    pub sports: Vec<String>,
    pub bookmakers: Vec<String>,
    pub markets: Vec<String>,
    /// What each book charges; a book not listed charges none.
    pub fees: BTreeMap<String, Fee>,
}

impl Default for OddsSettings {
    fn default() -> Self {
        Self {
            sports: DEFAULT_SPORTS.iter().map(|s| (*s).to_owned()).collect(),
            bookmakers: DEFAULT_BOOKMAKERS.iter().map(|s| (*s).to_owned()).collect(),
            markets: vec!["h2h".to_owned()],
            fees: DEFAULT_FEES
                .iter()
                .map(|(book, fee)| ((*book).to_owned(), *fee))
                .collect(),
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

/// `book:rate` (per contract) or `book:winnings:rate` pairs, or `None` when
/// one is malformed or its rate is outside 0 to 1.
#[must_use]
pub fn parse_fees(raw: &str) -> Option<BTreeMap<String, Fee>> {
    let mut fees = BTreeMap::new();
    for pair in raw
        .split(',')
        .map(str::trim)
        .filter(|pair| !pair.is_empty())
    {
        let parts: Vec<&str> = pair.split(':').map(str::trim).collect();
        let (book, kind, rate) = match parts.as_slice() {
            [book, rate] => (*book, "contract", *rate),
            [book, kind, rate] => (*book, *kind, *rate),
            _ => return None,
        };
        let book = parse_keys(book)?.pop()?;
        let rate: f64 = rate.parse().ok()?;
        if !(0.0..=1.0).contains(&rate) {
            return None;
        }
        let fee = match kind {
            "contract" => Fee::Contract(rate),
            "winnings" => Fee::Winnings(rate),
            _ => return None,
        };
        fees.insert(book, fee);
    }
    Some(fees)
}

/// Decimal odds after a taker fee: what a dollar returns once the fee is paid.
#[must_use]
pub fn after_fee(price: f64, fee: f64) -> f64 {
    let cost = 1.0 / price;
    1.0 / (cost + fee * cost * (1.0 - cost))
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
    /// Dollars the venue will take at this price, where it says.
    #[serde(default)]
    bet_limit: Option<f64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Leg {
    pub book: String,
    pub book_title: String,
    pub outcome: String,
    pub point: Option<f64>,
    /// Decimal odds, as the book shows them.
    pub price: f64,
    /// Decimal odds after the book's fee; the arb is worked out on these.
    pub effective: f64,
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

/// One book's price for an outcome.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookPrice {
    pub book: String,
    pub book_title: String,
    pub price: f64,
    pub effective: f64,
    pub updated: Option<String>,
    /// Dollars the venue will take at this price; exchanges report it.
    pub limit: Option<f64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineOutcome {
    pub name: String,
    pub point: Option<f64>,
    /// Best after fees first.
    pub prices: Vec<BookPrice>,
}

/// Every outcome of one market and line for a game, with each book's price.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub id: String,
    pub event_id: String,
    pub sport: String,
    pub event: String,
    pub commence: String,
    pub market: String,
    pub outcomes: Vec<LineOutcome>,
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
    /// Sports the feed failed on, with why; the rest still count.
    skipped: Vec<Skipped>,
    arbs: Vec<Arb>,
    lines: Vec<Line>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Skipped {
    sport: String,
    reason: String,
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
        let mut skipped = Vec::new();
        for sport in &self.settings.sports {
            match self.fetch_sport(sport).await {
                Ok((mut page, remaining, used)) => {
                    events.append(&mut page);
                    quota.remaining = remaining.or(quota.remaining);
                    quota.used = used.or(quota.used);
                }
                Err(error @ (OddsError::Upstream { .. } | OddsError::Shape(_)))
                    if self.settings.sports.len() > 1 =>
                {
                    tracing::warn!(%error, "odds feed skipped a sport");
                    skipped.push(Skipped {
                        sport: sport.clone(),
                        reason: error.to_string(),
                    });
                }
                Err(error) => return Err(error),
            }
        }
        if skipped.len() == self.settings.sports.len() {
            return Err(OddsError::Shape("every sport".into()));
        }
        let now = jiff::Timestamp::now();
        let lines = lines(&events, &self.settings.fees, now);
        let snapshot = Snapshot {
            as_of: now.to_string(),
            sports: &self.settings.sports,
            books: &self.settings.bookmakers,
            markets: &self.settings.markets,
            events: events.len(),
            quota,
            skipped,
            arbs: find_arbs(&lines),
            lines,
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
                        .append_pair("includeBetLimits", "true")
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

/// Every price for a game that has not started, grouped by market and line
/// (a spread seen from the home side, a total's points). Only lines with a
/// price for every outcome the market lists are kept, so a moneyline with a
/// draw needs the draw. Started games are skipped: their prices move faster
/// than the feed. Prices the feed has not seen for 20 minutes are left out.
#[must_use]
fn lines(events: &[Event], fees: &BTreeMap<String, Fee>, now: jiff::Timestamp) -> Vec<Line> {
    let mut out = Vec::new();
    for event in events {
        let started = event
            .commence_time
            .parse::<jiff::Timestamp>()
            .map_or(true, |at| at <= now);
        if started {
            continue;
        }
        let mut grouped: BTreeMap<(String, String), BTreeMap<String, LineOutcome>> =
            BTreeMap::new();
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
                    grouped
                        .entry((market.key.clone(), line))
                        .or_default()
                        .entry(outcome.name.clone())
                        .or_insert_with(|| LineOutcome {
                            name: outcome.name.clone(),
                            point: outcome.point,
                            prices: Vec::new(),
                        })
                        .prices
                        .push(BookPrice {
                            book: book.key.clone(),
                            book_title: book.title.clone(),
                            price: outcome.price,
                            effective: fees
                                .get(&book.key)
                                .map_or(outcome.price, |fee| fee.apply(outcome.price)),
                            updated: updated.map(str::to_owned),
                            limit: outcome.bet_limit.filter(|l| l.is_finite() && *l >= 0.0),
                        });
                }
            }
        }
        for ((market, line), outcomes) in grouped {
            let needed = if market == "h2h" {
                names
                    .get(&market)
                    .map_or(0, std::collections::BTreeSet::len)
            } else {
                2
            };
            if outcomes.len() < 2 || outcomes.len() != needed {
                continue;
            }
            let mut outcomes: Vec<LineOutcome> = outcomes.into_values().collect();
            for outcome in &mut outcomes {
                outcome
                    .prices
                    .sort_by(|a, b| b.effective.total_cmp(&a.effective));
            }
            out.push(Line {
                id: format!("{}:{market}:{line}", event.id),
                event_id: event.id.clone(),
                sport: sport_label(event),
                event: format!("{} at {}", event.away_team, event.home_team),
                commence: event.commence_time.clone(),
                market,
                outcomes,
            });
        }
    }
    out
}

/// Every line where the best price for each outcome, across books, pays back
/// more than the total staked, after fees, with at least two books in it.
#[must_use]
fn find_arbs(lines: &[Line]) -> Vec<Arb> {
    let mut arbs = Vec::new();
    for line in lines {
        let best: Vec<(&LineOutcome, &BookPrice)> = line
            .outcomes
            .iter()
            .filter_map(|outcome| outcome.prices.first().map(|price| (outcome, price)))
            .collect();
        if best.len() != line.outcomes.len() {
            continue;
        }
        let books: std::collections::BTreeSet<&str> =
            best.iter().map(|(_, price)| price.book.as_str()).collect();
        if books.len() < 2 {
            continue;
        }
        let total: f64 = best.iter().map(|(_, price)| 1.0 / price.effective).sum();
        if total >= 1.0 {
            continue;
        }
        arbs.push(Arb {
            id: line.id.clone(),
            event_id: line.event_id.clone(),
            sport: line.sport.clone(),
            event: line.event.clone(),
            commence: line.commence.clone(),
            market: line.market.clone(),
            margin: 1.0 / total - 1.0,
            legs: best
                .iter()
                .map(|(outcome, price)| Leg {
                    book: price.book.clone(),
                    book_title: price.book_title.clone(),
                    outcome: outcome.name.clone(),
                    point: outcome.point,
                    price: price.price,
                    effective: price.effective,
                    weight: (1.0 / price.effective) / total,
                    updated: price.updated.clone(),
                })
                .collect(),
        });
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
        let arbs = find_arbs(&lines(&list, &BTreeMap::new(), now()));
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
        let arbs = find_arbs(&lines(&list, &BTreeMap::new(), now()));
        assert_eq!(arbs.len(), 1, "1/3 + 1/3 + 1/3.4 < 1 once the draw counts");
        assert_eq!(arbs[0].legs.len(), 3);

        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book("a", "h2h", &two),
                book("b", "h2h", &json!([{ "name": "Draw", "price": 1.2 }]))
            ]
        )]));
        assert!(find_arbs(&lines(&list, &BTreeMap::new(), now())).is_empty());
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
            find_arbs(&lines(&list, &BTreeMap::new(), now())).is_empty(),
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
        let arbs = find_arbs(&lines(&list, &BTreeMap::new(), now()));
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
        assert!(find_arbs(&lines(&started, &BTreeMap::new(), now())).is_empty());

        let one_book = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[book("a", "h2h", &knicks)]
        )]));
        assert!(
            find_arbs(&lines(&one_book, &BTreeMap::new(), now())).is_empty(),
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
        assert!(find_arbs(&lines(&list, &BTreeMap::new(), now())).is_empty());
    }

    #[test]
    fn lists_every_book_on_a_line_best_after_fees_first() {
        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book(
                    "kalshi",
                    "h2h",
                    &json!([{ "name": "Knicks", "price": 2.5 }, { "name": "Celtics", "price": 1.6 }])
                ),
                book(
                    "novig",
                    "h2h",
                    &json!([{ "name": "Knicks", "price": 2.45, "bet_limit": 120.5 }, { "name": "Celtics", "price": 1.62 }])
                ),
            ]
        )]));
        let fees = BTreeMap::from([("kalshi".to_owned(), Fee::Contract(0.07))]);
        let found = lines(&list, &fees, now());
        assert_eq!(found.len(), 1);
        let knicks = found[0]
            .outcomes
            .iter()
            .find(|o| o.name == "Knicks")
            .unwrap();
        let order: Vec<&str> = knicks.prices.iter().map(|p| p.book.as_str()).collect();
        assert_eq!(
            order,
            ["novig", "kalshi"],
            "2.45 beats 2.5 once Kalshi's fee is paid"
        );
        assert_eq!(knicks.prices[1].price, 2.5);
        assert_eq!(knicks.prices[0].limit, Some(120.5));
        assert_eq!(knicks.prices[1].limit, None);
    }

    #[test]
    fn a_fee_can_close_an_arb() {
        let list = events(&json!([event(
            "2026-12-16T20:00:00Z",
            &[
                book(
                    "kalshi",
                    "h2h",
                    &json!([{ "name": "Knicks", "price": 2.5 }, { "name": "Celtics", "price": 1.5 }])
                ),
                book(
                    "draftkings",
                    "h2h",
                    &json!([{ "name": "Knicks", "price": 2.2 }, { "name": "Celtics", "price": 1.68 }])
                ),
            ]
        )]));
        let raw = find_arbs(&lines(&list, &BTreeMap::new(), now()));
        assert_eq!(raw.len(), 1, "1/2.5 + 1/1.68 < 1 before fees");
        let fees = BTreeMap::from([("kalshi".to_owned(), Fee::Contract(0.07))]);
        assert!(find_arbs(&lines(&list, &fees, now())).is_empty());

        let leg_fees = BTreeMap::from([("kalshi".to_owned(), Fee::Contract(0.01))]);
        let arbs = find_arbs(&lines(&list, &leg_fees, now()));
        let kalshi = arbs[0].legs.iter().find(|l| l.book == "kalshi").unwrap();
        assert_eq!(kalshi.price, 2.5);
        assert!((kalshi.effective - after_fee(2.5, 0.01)).abs() < 1e-12);
        let pays: Vec<f64> = arbs[0]
            .legs
            .iter()
            .map(|l| l.weight * l.effective)
            .collect();
        assert!((pays[0] - pays[1]).abs() < 1e-12, "equal payout after fees");
    }

    #[test]
    fn prices_a_fee_on_the_contract() {
        assert!((after_fee(2.0, 0.07) - 1.0 / (0.5 + 0.07 * 0.25)).abs() < 1e-12);
        assert_eq!(after_fee(2.0, 0.0), 2.0);
        assert_eq!(Fee::Winnings(0.02).apply(3.0), 1.0 + 2.0 * 0.98);
        assert_eq!(Fee::Contract(0.07).apply(2.0), after_fee(2.0, 0.07));
        assert_eq!(
            parse_fees("kalshi:0.07, novig:0, prophetx:winnings:0.02"),
            Some(BTreeMap::from([
                ("kalshi".to_owned(), Fee::Contract(0.07)),
                ("novig".to_owned(), Fee::Contract(0.0)),
                ("prophetx".to_owned(), Fee::Winnings(0.02)),
            ]))
        );
        assert_eq!(parse_fees("prophetx:per_bet:0.02"), None);
        assert_eq!(parse_fees("kalshi"), None);
        assert_eq!(parse_fees("kalshi:2"), None);
        assert_eq!(parse_fees("Kalshi:0.07"), None);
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
