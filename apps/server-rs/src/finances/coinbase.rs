//! Read-only Coinbase access with a CDP key that may only view.
//!
//! History comes from v2 transactions: this account's buys never reached the
//! v3 fills endpoint (docs/FINANCES.md, step 0).

use std::{
    collections::BTreeMap,
    fmt,
    path::Path,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{StreamExt as _, stream};
use p256::{
    SecretKey,
    ecdsa::{Signature, SigningKey, signature::Signer as _},
    elliptic_curve::zeroize::Zeroizing,
};
use serde::Serialize;
use serde_json::{Value, json};

pub const BASE_URL: &str = "https://api.coinbase.com";
/// The `uri` claim always names the real host, whatever `base_url` points at.
const HOST: &str = "api.coinbase.com";
const CACHE_FOR: Duration = Duration::from_mins(5);
const TOKEN_LIFETIME_SECS: u64 = 120;
const PARALLEL: usize = 4;

#[derive(Debug, thiserror::Error)]
pub enum CoinbaseError {
    #[error("the Coinbase key file could not be used: {0}")]
    KeyFile(String),
    #[error("the Coinbase key may trade or transfer; Penumbra only accepts a view-only key")]
    NotViewOnly,
    #[error("Coinbase answered {status} on {path}: {body}")]
    Upstream {
        status: u16,
        path: String,
        body: String,
    },
    #[error("Coinbase could not be reached: {0}")]
    Unreachable(String),
    #[error("Coinbase sent something unexpected: {0}")]
    Shape(String),
}

pub struct Coinbase {
    key_name: String,
    key: SigningKey,
    base_url: String,
    http: reqwest::Client,
    cache: tokio::sync::Mutex<Option<(Instant, String)>>,
    checked: tokio::sync::OnceCell<()>,
}

impl fmt::Debug for Coinbase {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Coinbase")
            .field("base_url", &self.base_url)
            .finish_non_exhaustive()
    }
}

/// Like ssh with a private key: a key other users can read is refused.
#[cfg(unix)]
fn refuse_shared(path: &Path) -> Result<(), CoinbaseError> {
    use std::os::unix::fs::PermissionsExt as _;
    let mode = std::fs::metadata(path)
        .map_err(|error| CoinbaseError::KeyFile(format!("{}: {error}", path.display())))?
        .permissions()
        .mode();
    if mode & 0o077 != 0 {
        return Err(CoinbaseError::KeyFile(format!(
            "{} can be read by other users (mode {:o}); chmod 600 it",
            path.display(),
            mode & 0o777
        )));
    }
    Ok(())
}

#[cfg(not(unix))]
fn refuse_shared(_: &Path) -> Result<(), CoinbaseError> {
    Ok(())
}

#[derive(serde::Deserialize)]
struct KeyFile {
    name: String,
    #[serde(rename = "privateKey")]
    private_key: String,
}

impl Coinbase {
    #[must_use]
    pub fn new(key_name: String, key: SigningKey, base_url: String, http: reqwest::Client) -> Self {
        Self {
            key_name,
            key,
            base_url,
            http,
            cache: tokio::sync::Mutex::new(None),
            checked: tokio::sync::OnceCell::new(),
        }
    }

    /// The JSON file Coinbase hands out: `{ "name", "privateKey" }`, with an
    /// ECDSA key in SEC1 PEM.
    pub fn from_file(path: &Path, http: reqwest::Client) -> Result<Self, CoinbaseError> {
        refuse_shared(path)?;
        let text = Zeroizing::new(
            std::fs::read_to_string(path)
                .map_err(|error| CoinbaseError::KeyFile(format!("{}: {error}", path.display())))?,
        );
        let file: KeyFile = serde_json::from_str(text.as_str())
            .map_err(|_| CoinbaseError::KeyFile("expected JSON with name and privateKey".into()))?;
        let secret = SecretKey::from_sec1_pem(&file.private_key).map_err(|_| {
            CoinbaseError::KeyFile("privateKey is not an ECDSA (EC PRIVATE KEY) key".into())
        })?;
        Ok(Self::new(
            file.name,
            SigningKey::from(secret),
            BASE_URL.to_owned(),
            http,
        ))
    }

    /// A JWT for one request, signed ES256, valid for two minutes.
    #[must_use]
    pub fn token(&self, method: &str, path: &str, now_secs: u64) -> String {
        let header = json!({
            "alg": "ES256",
            "kid": self.key_name,
            "nonce": uuid::Uuid::new_v4().simple().to_string(),
            "typ": "JWT",
        });
        let claims = json!({
            "sub": self.key_name,
            "iss": "cdp",
            "nbf": now_secs,
            "exp": now_secs + TOKEN_LIFETIME_SECS,
            "uri": format!("{method} {HOST}{path}"),
        });
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let signature: Signature = self.key.sign(input.as_bytes());
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature.to_bytes()))
    }

    async fn get(&self, path_and_query: &str) -> Result<Value, CoinbaseError> {
        let path = path_and_query.split('?').next().unwrap_or(path_and_query);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs());
        let response = self
            .http
            .get(format!("{}{path_and_query}", self.base_url))
            .bearer_auth(self.token("GET", path, now))
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|error| CoinbaseError::Unreachable(error.to_string()))?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|error| CoinbaseError::Unreachable(error.to_string()))?;
        if !status.is_success() {
            return Err(CoinbaseError::Upstream {
                status: status.as_u16(),
                path: path.to_owned(),
                body: text.chars().take(300).collect(),
            });
        }
        serde_json::from_str(&text).map_err(|_| CoinbaseError::Shape(format!("{path} is not JSON")))
    }

    /// Refuses, for the life of the process, a key that can do more than view.
    async fn ensure_view_only(&self) -> Result<(), CoinbaseError> {
        self.checked
            .get_or_try_init(|| async {
                let perms = self.get("/api/v3/brokerage/key_permissions").await?;
                let flag = |name: &str| perms.get(name).and_then(Value::as_bool);
                if flag("can_view") != Some(true)
                    || flag("can_trade") != Some(false)
                    || flag("can_transfer") != Some(false)
                {
                    tracing::error!("the Coinbase key is not view-only; refusing to use it");
                    return Err(CoinbaseError::NotViewOnly);
                }
                Ok(())
            })
            .await?;
        Ok(())
    }

    /// The snapshot as JSON, from a five-minute cache unless `refresh`.
    pub async fn snapshot(&self, refresh: bool) -> Result<String, CoinbaseError> {
        let mut cache = self.cache.lock().await;
        if !refresh
            && let Some((at, body)) = cache.as_ref()
            && at.elapsed() < CACHE_FOR
        {
            return Ok(body.clone());
        }
        self.ensure_view_only().await?;
        let body = self.fetch().await?;
        *cache = Some((Instant::now(), body.clone()));
        Ok(body)
    }

    async fn fetch(&self) -> Result<String, CoinbaseError> {
        let mut v3_accounts = Vec::new();
        let mut cursor = String::new();
        loop {
            let page = self
                .get(&format!(
                    "/api/v3/brokerage/accounts?limit=250{}",
                    if cursor.is_empty() {
                        String::new()
                    } else {
                        format!("&cursor={cursor}")
                    }
                ))
                .await?;
            v3_accounts.extend(array(&page, "accounts")?.iter().cloned());
            match page.get("cursor").and_then(Value::as_str) {
                Some(next) if page.get("has_next") == Some(&Value::Bool(true)) => {
                    next.clone_into(&mut cursor);
                }
                _ => break,
            }
        }
        let balances = balances(&v3_accounts)?;

        let mut wallets = Vec::new();
        let mut next = Some("/v2/accounts?limit=100".to_owned());
        while let Some(path) = next {
            let page = self.get(&path).await?;
            for account in array(&page, "data")? {
                if account.get("type").and_then(Value::as_str) == Some("fiat") {
                    continue;
                }
                if let Some(id) = account.get("id").and_then(Value::as_str) {
                    wallets.push(id.to_owned());
                }
            }
            next = next_uri(&page);
        }

        let pages: Vec<Result<Vec<Value>, CoinbaseError>> = stream::iter(wallets)
            .map(|id| async move {
                let mut rows = Vec::new();
                let mut next = Some(format!("/v2/accounts/{id}/transactions?limit=100"));
                while let Some(path) = next {
                    let page = self.get(&path).await?;
                    rows.extend(array(&page, "data")?.iter().cloned());
                    next = next_uri(&page);
                }
                Ok(rows)
            })
            .buffer_unordered(PARALLEL)
            .collect()
            .await;
        let mut rows = Vec::new();
        for page in pages {
            rows.extend(page?);
        }
        let trades = trades(&rows)?;

        let mut prices = BTreeMap::new();
        for balance in &balances {
            let product = format!("{}-USD", balance.symbol);
            match self
                .get(&format!(
                    "/api/v3/brokerage/best_bid_ask?product_ids={product}"
                ))
                .await
            {
                Ok(book) => {
                    if let Some(cents) = mid_cents(&book) {
                        prices.insert(balance.symbol.clone(), cents);
                    }
                }
                Err(error) => tracing::warn!(%product, %error, "no Coinbase price"),
            }
        }

        let as_of = jiff::Timestamp::now().to_string();
        serde_json::to_string(&Snapshot {
            as_of,
            balances,
            trades,
            prices,
        })
        .map_err(|error| CoinbaseError::Shape(error.to_string()))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    as_of: String,
    balances: Vec<Balance>,
    trades: Vec<Trade>,
    prices: BTreeMap<String, f64>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Balance {
    pub symbol: String,
    pub qty_e8: i64,
}

/// The web's `Trade`, with `priceCents` a rate that may be a fraction of a cent.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trade {
    pub id: String,
    pub kind: &'static str,
    pub date: String,
    pub symbol: String,
    pub side: &'static str,
    pub qty_e8: i64,
    pub price_cents: f64,
    pub fee_cents: i64,
    pub account: &'static str,
    pub notes: Option<String>,
    #[serde(skip)]
    pub at: String,
}

fn array<'a>(page: &'a Value, field: &str) -> Result<&'a Vec<Value>, CoinbaseError> {
    page.get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| CoinbaseError::Shape(format!("no {field} list")))
}

fn next_uri(page: &Value) -> Option<String> {
    page.pointer("/pagination/next_uri")
        .and_then(Value::as_str)
        .filter(|uri| !uri.is_empty())
        .map(str::to_owned)
}

/// A decimal string as an integer in `10^-scale` units, extra digits cut off.
#[must_use]
pub fn units(text: &str, scale: u32) -> Option<i64> {
    let text = text.trim();
    let (negative, digits) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    if whole.is_empty() && fraction.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let mut value: i64 = if whole.is_empty() {
        0
    } else {
        whole.parse().ok()?
    };
    let mut fraction = fraction.bytes();
    for _ in 0..scale {
        let digit = fraction.next().map_or(0, |byte| i64::from(byte - b'0'));
        value = value.checked_mul(10)?.checked_add(digit)?;
    }
    Some(if negative { -value } else { value })
}

fn money(field: &Value) -> Option<(&str, &str)> {
    Some((
        field.get("amount")?.as_str()?,
        field.get("currency")?.as_str()?,
    ))
}

/// Current crypto balances, held plus on hold, summed per currency.
pub fn balances(accounts: &[Value]) -> Result<Vec<Balance>, CoinbaseError> {
    let mut sums: BTreeMap<String, i64> = BTreeMap::new();
    for account in accounts {
        if account.get("type").and_then(Value::as_str) == Some("ACCOUNT_TYPE_FIAT") {
            continue;
        }
        let Some(symbol) = account.get("currency").and_then(Value::as_str) else {
            continue;
        };
        let part = |field: &str| {
            account
                .pointer(&format!("/{field}/value"))
                .and_then(Value::as_str)
                .map_or(Some(0), |value| units(value, 8))
        };
        let (Some(available), Some(hold)) = (part("available_balance"), part("hold")) else {
            return Err(CoinbaseError::Shape(format!("balance of {symbol}")));
        };
        *sums.entry(symbol.to_owned()).or_default() += available + hold;
    }
    Ok(sums
        .into_iter()
        .filter(|(_, qty)| *qty > 0)
        .map(|(symbol, qty_e8)| Balance { symbol, qty_e8 })
        .collect())
}

fn is_income(kind: &str) -> bool {
    kind == "interest" || kind.contains("reward") || kind.contains("earn")
}

/// v2 transactions as trades, oldest first. Buys, sells and conversions are
/// priced from their USD value; rewards are buys at their value on the day;
/// anything else that moves an amount is a transfer with no price.
pub fn trades(rows: &[Value]) -> Result<Vec<Trade>, CoinbaseError> {
    let mut out = Vec::new();
    for row in rows {
        let field = |name: &str| row.get(name).and_then(Value::as_str).unwrap_or_default();
        if field("status") != "completed" {
            continue;
        }
        let kind = field("type");
        let Some((amount, symbol)) = row.get("amount").and_then(money) else {
            continue;
        };
        let qty =
            units(amount, 8).ok_or_else(|| CoinbaseError::Shape(format!("amount {amount}")))?;
        if qty == 0 || symbol == "USD" {
            continue;
        }
        let priced = matches!(kind, "buy" | "sell" | "trade" | "advanced_trade_fill");
        let income = is_income(kind);
        let price_cents = if priced || income {
            let (native, currency) = row
                .get("native_amount")
                .and_then(money)
                .ok_or_else(|| CoinbaseError::Shape(format!("{kind} has no USD value")))?;
            if currency != "USD" {
                return Err(CoinbaseError::Shape(format!(
                    "values are in {currency}; only USD is supported"
                )));
            }
            let cents =
                units(native, 2).ok_or_else(|| CoinbaseError::Shape(format!("value {native}")))?;
            #[allow(clippy::cast_precision_loss)]
            let rate = cents.unsigned_abs() as f64 * 1e8 / qty.unsigned_abs() as f64;
            rate
        } else {
            0.0
        };
        let side = match (priced || income, qty > 0) {
            (true, true) => "buy",
            (true, false) => "sell",
            (false, true) => "in",
            (false, false) => "out",
        };
        let notes = match kind {
            "buy" | "sell" => None,
            "trade" | "advanced_trade_fill" => Some("Conversion".to_owned()),
            _ if income => Some("Reward".to_owned()),
            other => Some(other.replace('_', " ")),
        };
        let at = field("created_at").to_owned();
        out.push(Trade {
            id: format!("cb:{}", field("id")),
            kind: "crypto",
            date: at.get(..10).unwrap_or_default().to_owned(),
            symbol: symbol.to_owned(),
            side,
            qty_e8: qty.abs(),
            price_cents,
            fee_cents: 0,
            account: "Coinbase",
            notes,
            at,
        });
    }
    out.sort_by(|a, b| a.at.cmp(&b.at));
    Ok(out)
}

/// Halfway between the best bid and ask, in cents.
fn mid_cents(book: &Value) -> Option<f64> {
    let side = |name: &str| {
        book.pointer(&format!("/pricebooks/0/{name}/0/price"))
            .and_then(Value::as_str)
            .and_then(|price| price.parse::<f64>().ok())
    };
    Some((side("bids")? + side("asks")?) * 50.0)
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::{VerifyingKey, signature::Verifier as _};

    use super::*;

    fn client() -> Coinbase {
        let secret = SecretKey::from_slice(&[7; 32]).unwrap();
        Coinbase::new(
            "organizations/o/apiKeys/k".into(),
            SigningKey::from(secret),
            BASE_URL.into(),
            crate::state::http_client(),
        )
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_key_file_others_can_read() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("key.json");
        let pem = SecretKey::from_slice(&[7; 32])
            .unwrap()
            .to_sec1_pem(p256::pkcs8::LineEnding::LF)
            .unwrap();
        std::fs::write(
            &path,
            json!({ "name": "organizations/o/apiKeys/k", "privateKey": pem.as_str() }).to_string(),
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let error = Coinbase::from_file(&path, crate::state::http_client()).unwrap_err();
        assert!(error.to_string().contains("chmod 600"), "{error}");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert!(Coinbase::from_file(&path, crate::state::http_client()).is_ok());
    }

    #[test]
    fn parses_decimals_exactly() {
        assert_eq!(units("1.5", 8), Some(150_000_000));
        assert_eq!(units("-0.00000001", 8), Some(-1));
        assert_eq!(units("0.123456789123456789", 8), Some(12_345_678));
        assert_eq!(units("12", 2), Some(1200));
        assert_eq!(units(".5", 2), Some(50));
        assert_eq!(units("1e5", 2), None);
        assert_eq!(units("", 2), None);
        assert_eq!(units("-", 2), None);
    }

    #[test]
    fn signs_a_token_coinbase_can_check() {
        let cb = client();
        let token = cb.token("GET", "/api/v3/brokerage/accounts", 1_000);
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let claims: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(
            claims["uri"],
            "GET api.coinbase.com/api/v3/brokerage/accounts"
        );
        assert_eq!(claims["exp"], 1_120);
        assert_eq!(claims["iss"], "cdp");
        let header: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header["alg"], "ES256");
        assert_eq!(header["kid"], "organizations/o/apiKeys/k");
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(parts[2]).unwrap()).unwrap();
        VerifyingKey::from(&cb.key)
            .verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &signature)
            .unwrap();
    }

    #[test]
    fn sums_crypto_balances_and_skips_cash() {
        let accounts = [
            json!({ "currency": "BTC", "type": "ACCOUNT_TYPE_CRYPTO",
                    "available_balance": { "value": "0.5" }, "hold": { "value": "0.01" } }),
            json!({ "currency": "BTC", "type": "ACCOUNT_TYPE_CRYPTO",
                    "available_balance": { "value": "0.1" }, "hold": { "value": "0" } }),
            json!({ "currency": "SHIB", "type": "ACCOUNT_TYPE_CRYPTO",
                    "available_balance": { "value": "0" }, "hold": { "value": "0" } }),
            json!({ "currency": "USD", "type": "ACCOUNT_TYPE_FIAT",
                    "available_balance": { "value": "25.00" }, "hold": { "value": "0" } }),
        ];
        assert_eq!(
            balances(&accounts).unwrap(),
            vec![Balance {
                symbol: "BTC".into(),
                qty_e8: 61_000_000
            }]
        );
    }

    fn tx(id: &str, kind: &str, at: &str, amount: &str, symbol: &str, usd: &str) -> Value {
        json!({ "id": id, "type": kind, "status": "completed", "created_at": at,
                "amount": { "amount": amount, "currency": symbol },
                "native_amount": { "amount": usd, "currency": "USD" } })
    }

    #[test]
    fn maps_transactions_to_trades_oldest_first() {
        let rows = [
            tx(
                "c2",
                "trade",
                "2026-03-01T10:00:00Z",
                "1.0",
                "ETH",
                "3000.00",
            ),
            tx("a", "buy", "2026-01-01T10:00:00Z", "0.01", "BTC", "500.00"),
            tx(
                "c1",
                "trade",
                "2026-03-01T09:59:59Z",
                "-0.05",
                "BTC",
                "-3000.00",
            ),
            tx(
                "r",
                "interest",
                "2026-02-01T00:00:00Z",
                "1.25",
                "DAI",
                "1.25",
            ),
            tx(
                "s",
                "send",
                "2026-04-01T00:00:00Z",
                "-0.5",
                "ETH",
                "-1500.00",
            ),
            tx(
                "p",
                "pro_withdrawal",
                "2026-05-01T00:00:00Z",
                "0.2",
                "BTC",
                "12000.00",
            ),
            json!({ "id": "x", "type": "buy", "status": "pending",
                    "amount": { "amount": "1", "currency": "BTC" } }),
            tx(
                "u",
                "fiat_deposit",
                "2026-01-01T00:00:00Z",
                "100.00",
                "USD",
                "100.00",
            ),
        ];
        let got = trades(&rows).unwrap();
        let summary: Vec<(&str, &str, &str, i64)> = got
            .iter()
            .map(|t| (t.id.as_str(), t.symbol.as_str(), t.side, t.qty_e8))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("cb:a", "BTC", "buy", 1_000_000),
                ("cb:r", "DAI", "buy", 125_000_000),
                ("cb:c1", "BTC", "sell", 5_000_000),
                ("cb:c2", "ETH", "buy", 100_000_000),
                ("cb:s", "ETH", "out", 50_000_000),
                ("cb:p", "BTC", "in", 20_000_000),
            ]
        );
        assert!((got[0].price_cents - 5_000_000.0).abs() < 1e-6);
        assert!((got[2].price_cents - 6_000_000.0).abs() < 1e-6);
        assert_eq!(got[1].notes.as_deref(), Some("Reward"));
        assert_eq!(got[3].notes.as_deref(), Some("Conversion"));
        assert_eq!(got[5].notes.as_deref(), Some("pro withdrawal"));
        assert!(got[4].price_cents.abs() < f64::EPSILON);
        assert_eq!(got[0].date, "2026-01-01");
    }

    #[test]
    fn refuses_values_in_another_currency() {
        let mut row = tx("a", "buy", "2026-01-01T00:00:00Z", "1", "BTC", "50.00");
        row["native_amount"]["currency"] = json!("EUR");
        assert!(trades(&[row]).is_err());
    }

    #[test]
    fn takes_the_middle_of_the_book() {
        let book = json!({ "pricebooks": [{ "product_id": "BTC-USD",
            "bids": [{ "price": "100.00", "size": "1" }],
            "asks": [{ "price": "100.02", "size": "1" }] }] });
        assert!((mid_cents(&book).unwrap() - 10_001.0).abs() < 1e-9);
        assert_eq!(mid_cents(&json!({ "pricebooks": [] })), None);
    }
}
