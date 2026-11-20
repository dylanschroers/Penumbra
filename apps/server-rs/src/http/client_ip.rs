//! The client address, resolved as Fastify does with `trustProxy`.
//!
//! Ports `@fastify/forwarded`, `@fastify/proxy-addr`, and the parts of
//! `ipaddr.js` 2.x they use, including its permissive IPv4 forms (`127.1`,
//! `0x7f.0.0.1`, `2130706433`). `contracts/fixtures.json` holds the reference
//! answers.

use std::sync::LazyLock;

use regex_lite::Regex;

use crate::js;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TrustError {
    #[error("PENUMBRA_TRUST_PROXY must be the proxy's address/CIDR or a hop count, not a boolean")]
    Boolean,
    #[error("invalid IP address: {0}")]
    InvalidAddress(String),
    #[error("invalid range on address: {0}")]
    InvalidRange(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProxyTrust {
    None,
    Hops(f64),
    Subnets(Vec<Subnet>),
}

impl ProxyTrust {
    /// `trustProxyFromEnv` followed by Fastify's trust-function construction.
    pub fn from_env(raw: Option<&str>) -> Result<Self, TrustError> {
        let value = js::trim(raw.unwrap_or_default());
        if value.is_empty() {
            return Ok(Self::None);
        }
        if value.eq_ignore_ascii_case("true") || value.eq_ignore_ascii_case("false") {
            return Err(TrustError::Boolean);
        }
        if value.bytes().all(|byte| byte.is_ascii_digit()) {
            let hops = js::to_number(value);
            return Ok(if hops == 0.0 {
                Self::None
            } else {
                Self::Hops(hops)
            });
        }
        let mut notes: Vec<&str> = Vec::new();
        for item in value.split(',').map(js::trim) {
            match item {
                "linklocal" => notes.extend(["169.254.0.0/16", "fe80::/10"]),
                "loopback" => notes.extend(["127.0.0.1/8", "::1/128"]),
                "uniquelocal" => {
                    notes.extend(["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"]);
                }
                other => notes.push(other),
            }
        }
        notes
            .into_iter()
            .map(Subnet::parse)
            .collect::<Result<_, _>>()
            .map(Self::Subnets)
    }

    #[must_use]
    pub fn client_ip(&self, peer: &str, forwarded_for: Option<&str>) -> String {
        if matches!(self, Self::None) {
            return peer.to_owned();
        }
        let mut addresses = forwarded(peer, forwarded_for);
        let mut i = 0;
        while i + 1 < addresses.len() {
            if !self.trusts(&addresses[i], i) {
                addresses.truncate(i + 1);
            }
            i += 1;
        }
        addresses.pop().unwrap_or_else(|| peer.to_owned())
    }

    fn trusts(&self, address: &str, index: usize) -> bool {
        match self {
            Self::None => false,
            #[allow(clippy::cast_precision_loss)]
            Self::Hops(hops) => (index as f64) < *hops,
            Self::Subnets(subnets) => {
                let Some(ip) = Ip::parse(address) else {
                    return false;
                };
                subnets.iter().any(|subnet| subnet.contains(ip))
            }
        }
    }
}

/// `@fastify/forwarded`: the peer, then `X-Forwarded-For` entries right to left.
fn forwarded(peer: &str, header: Option<&str>) -> Vec<String> {
    let mut result = vec![peer.to_owned()];
    let Some(header) = header.filter(|header| !header.is_empty()) else {
        return result;
    };
    if !header.contains(',') {
        let remote = js::trim(header);
        if !remote.is_empty() {
            result.push(remote.to_owned());
        }
        return result;
    }
    let chars: Vec<char> = header.chars().collect();
    let mut end = chars.len();
    let mut start = end;
    for i in (0..chars.len()).rev() {
        match chars[i] {
            ' ' => {
                if start == end {
                    start = i;
                    end = i;
                }
            }
            ',' => {
                if start != end {
                    result.push(chars[start..end].iter().collect());
                }
                start = i;
                end = i;
            }
            _ => start = i,
        }
    }
    if start != end {
        result.push(chars[start..end].iter().collect());
    }
    result
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ip {
    V4([u8; 4]),
    V6([u16; 8]),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Subnet {
    ip: Ip,
    prefix: u32,
}

impl Subnet {
    /// `parseipNotation`.
    fn parse(note: &str) -> Result<Self, TrustError> {
        let (address, range) = match note.rfind('/') {
            Some(position) => (&note[..position], Some(&note[position + 1..])),
            None => (note, None),
        };
        let mut ip =
            Ip::parse(address).ok_or_else(|| TrustError::InvalidAddress(address.to_owned()))?;
        if range.is_none() {
            ip = ip.ipv4_if_mapped();
        }
        let max = match ip {
            Ip::V4(_) => 32,
            Ip::V6(_) => 128,
        };
        let invalid = || TrustError::InvalidRange(note.to_owned());
        let prefix = match range {
            None => max,
            Some(digits) if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) => {
                digits.parse::<u32>().unwrap_or(u32::MAX)
            }
            Some(mask) if matches!(ip, Ip::V4(_)) => match Ip::parse(mask) {
                Some(Ip::V4(octets)) => {
                    prefix_from_mask(u32::from_be_bytes(octets)).ok_or_else(invalid)?
                }
                _ => return Err(invalid()),
            },
            Some(_) => return Err(invalid()),
        };
        if prefix == 0 || prefix > max {
            return Err(invalid());
        }
        Ok(Self { ip, prefix })
    }

    fn contains(&self, ip: Ip) -> bool {
        let candidate = match (self.ip, ip) {
            (Ip::V4(_), Ip::V6(_)) => match ip.ipv4_if_mapped() {
                converted @ Ip::V4(_) => converted,
                Ip::V6(_) => return false,
            },
            (Ip::V6(_), Ip::V4(octets)) => Ip::V6(mapped(octets)),
            _ => ip,
        };
        match (self.ip, candidate) {
            (Ip::V4(subnet), Ip::V4(address)) => same_prefix(
                u128::from(u32::from_be_bytes(subnet)),
                u128::from(u32::from_be_bytes(address)),
                32,
                self.prefix,
            ),
            (Ip::V6(subnet), Ip::V6(address)) => {
                same_prefix(v6_bits(subnet), v6_bits(address), 128, self.prefix)
            }
            _ => false,
        }
    }
}

fn same_prefix(subnet: u128, address: u128, width: u32, prefix: u32) -> bool {
    let shift = width - prefix.min(width);
    (subnet >> shift) == (address >> shift)
}

fn v6_bits(parts: [u16; 8]) -> u128 {
    parts
        .iter()
        .fold(0, |bits, part| (bits << 16) | u128::from(*part))
}

fn mapped(octets: [u8; 4]) -> [u16; 8] {
    let [a, b, c, d] = octets;
    [
        0,
        0,
        0,
        0,
        0,
        0xffff,
        u16::from_be_bytes([a, b]),
        u16::from_be_bytes([c, d]),
    ]
}

fn prefix_from_mask(mask: u32) -> Option<u32> {
    (mask.leading_ones() + mask.trailing_zeros() == 32).then_some(mask.leading_ones())
}

const IPV4_PART: &str = r"(0?\d+|0x[a-f0-9]+)";
const ZONE: &str = "%[0-9a-z]{1,}";
const IPV6_PART: &str = "(?:[0-9a-f]+::?)+";

fn regex(pattern: &str) -> Regex {
    Regex::new(&format!("(?i){pattern}")).unwrap_or_else(|_| unreachable!())
}

static FOUR_OCTET: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        r"^{IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}$"
    ))
});
static THREE_OCTET: LazyLock<Regex> =
    LazyLock::new(|| regex(&format!(r"^{IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}$")));
static TWO_OCTET: LazyLock<Regex> =
    LazyLock::new(|| regex(&format!(r"^{IPV4_PART}\.{IPV4_PART}$")));
static LONG_VALUE: LazyLock<Regex> = LazyLock::new(|| regex(&format!("^{IPV4_PART}$")));
static HEX: LazyLock<Regex> = LazyLock::new(|| regex("^0x[a-f0-9]+$"));
static OCTAL: LazyLock<Regex> = LazyLock::new(|| regex("^0[0-7]+$"));
static ZONE_INDEX: LazyLock<Regex> = LazyLock::new(|| regex(ZONE));
static ZONE_SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("%.+$").unwrap_or_else(|_| unreachable!()));
static NATIVE: LazyLock<Regex> =
    LazyLock::new(|| regex(&format!("^(::)?({IPV6_PART})?([0-9a-f]+)?(::)?({ZONE})?$")));
static DEPRECATED_TRANSITIONAL: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        r"^(?:::)({IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}({ZONE})?)$"
    ))
});
static TRANSITIONAL: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        r"^((?:{IPV6_PART})|(?:::)(?:{IPV6_PART})?){IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}\.{IPV4_PART}({ZONE})?$"
    ))
});

impl Ip {
    /// `ipaddr.parse`, `None` where `ipaddr.isValid` is false.
    fn parse(text: &str) -> Option<Self> {
        if text.contains(':')
            && let Some(parts) = parse_v6(text)
        {
            return Some(Self::V6(parts));
        }
        parse_v4(text).map(Self::V4)
    }

    fn ipv4_if_mapped(self) -> Self {
        match self {
            Self::V6([0, 0, 0, 0, 0, 0xffff, high, low]) => {
                let [a, b] = high.to_be_bytes();
                let [c, d] = low.to_be_bytes();
                Self::V4([a, b, c, d])
            }
            other => other,
        }
    }
}

/// `parseIntAuto`; `None` where it throws. Values past `u64` saturate, which
/// every caller then rejects as out of range.
fn parse_int_auto(text: &str) -> Option<u64> {
    let saturate = |value: f64| {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let value = value as u64;
        value
    };
    if HEX.is_match(text) {
        return js::parse_int(text, Some(16)).map(saturate);
    }
    let bytes = text.as_bytes();
    if bytes.first() == Some(&b'0') && bytes.get(1).is_some_and(u8::is_ascii_digit) {
        return OCTAL
            .is_match(text)
            .then(|| js::parse_int(text, Some(8)).map(saturate))
            .flatten();
    }
    js::parse_int(text, Some(10)).map(saturate)
}

fn octet(value: u64) -> Option<u8> {
    u8::try_from(value).ok()
}

fn parse_v4(text: &str) -> Option<[u8; 4]> {
    let part = |captures: &regex_lite::Captures<'_>, index: usize| {
        captures.get(index).and_then(|m| parse_int_auto(m.as_str()))
    };
    if let Some(c) = FOUR_OCTET.captures(text) {
        return Some([
            octet(part(&c, 1)?)?,
            octet(part(&c, 2)?)?,
            octet(part(&c, 3)?)?,
            octet(part(&c, 4)?)?,
        ]);
    }
    if let Some(c) = LONG_VALUE.captures(text) {
        let value = u32::try_from(part(&c, 1)?).ok()?;
        return Some(value.to_be_bytes());
    }
    if let Some(c) = TWO_OCTET.captures(text) {
        let first = part(&c, 1)?;
        let rest = part(&c, 2)?;
        if rest > 0x00ff_ffff {
            return None;
        }
        let [_, b, c2, d] = u32::try_from(rest).ok()?.to_be_bytes();
        return Some([octet(first)?, b, c2, d]);
    }
    if let Some(c) = THREE_OCTET.captures(text) {
        let first = part(&c, 1)?;
        let second = part(&c, 2)?;
        let rest = part(&c, 3)?;
        if rest > 0xffff {
            return None;
        }
        let [c3, d] = u16::try_from(rest).ok()?.to_be_bytes();
        return Some([octet(first)?, octet(second)?, c3, d]);
    }
    None
}

fn parse_v6(text: &str) -> Option<[u16; 8]> {
    if let Some(c) = DEPRECATED_TRANSITIONAL.captures(text) {
        return parse_v6(&format!("::ffff:{}", c.get(1)?.as_str()));
    }
    if NATIVE.is_match(text) {
        return v6_parts(&expand_v6(text, 8)?);
    }
    let c = TRANSITIONAL.captures(text)?;
    let zone = c.get(6).map_or("", |m| m.as_str());
    let mut address = c.get(1)?.as_str().to_owned();
    if !address.ends_with("::") {
        address.pop();
    }
    let mut parts = expand_v6(&format!("{address}{zone}"), 6)?;
    for index in 2..=5 {
        let value = js::parse_int(c.get(index)?.as_str(), None)?;
        if !(0.0..=255.0).contains(&value) {
            return None;
        }
        parts.push(Some(value));
    }
    let tail = parts.split_off(6);
    let byte = |value: Option<f64>| -> Option<u16> {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        value.map(|v| v as u16)
    };
    parts.push(Some(f64::from(byte(tail[0])? << 8 | byte(tail[1])?)));
    parts.push(Some(f64::from(byte(tail[2])? << 8 | byte(tail[3])?)));
    v6_parts(&parts)
}

/// `expandIPv6`; each part is `parseInt(part, 16)`, `None` for `NaN`.
fn expand_v6(text: &str, parts: i64) -> Option<Vec<Option<f64>>> {
    if text.find("::") != text.rfind("::") {
        return None;
    }
    let mut text = text.to_owned();
    if ZONE_INDEX.is_match(&text) {
        text = ZONE_SUFFIX.replace(&text, "").into_owned();
    }
    let mut colons = i64::try_from(text.matches(':').count()).ok()?;
    if text.starts_with("::") {
        colons -= 1;
    }
    if text.ends_with("::") {
        colons -= 1;
    }
    if colons > parts {
        return None;
    }
    let replacement = format!(":{}", "0:".repeat(usize::try_from(parts - colons).ok()?));
    text = text.replacen("::", &replacement, 1);
    if text.starts_with(':') {
        text.remove(0);
    }
    if text.ends_with(':') {
        text.pop();
    }
    Some(
        text.split(':')
            .map(|part| js::parse_int(part, Some(16)))
            .collect(),
    )
}

fn v6_parts(parts: &[Option<f64>]) -> Option<[u16; 8]> {
    if parts.len() != 8 {
        return None;
    }
    let mut result = [0_u16; 8];
    for (slot, part) in result.iter_mut().zip(parts) {
        let value = (*part)?;
        if !(0.0..=65_535.0).contains(&value) {
            return None;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        {
            *slot = value as u16;
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_permissive_ipv4() {
        assert_eq!(Ip::parse("127.1"), Some(Ip::V4([127, 0, 0, 1])));
        assert_eq!(Ip::parse("0x7f.0.0.1"), Some(Ip::V4([127, 0, 0, 1])));
        assert_eq!(Ip::parse("2130706433"), Some(Ip::V4([127, 0, 0, 1])));
        assert_eq!(Ip::parse("08.0.0.1"), None);
        assert_eq!(Ip::parse("256.0.0.1"), None);
    }

    #[test]
    fn parses_ipv6_forms() {
        assert_eq!(Ip::parse("::1"), Some(Ip::V6([0, 0, 0, 0, 0, 0, 0, 1])));
        assert_eq!(Ip::parse("::"), Some(Ip::V6([0; 8])));
        assert_eq!(
            Ip::parse("::ffff:127.0.0.1"),
            Some(Ip::V6([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]))
        );
        assert_eq!(Ip::parse(":::1"), None);
    }
}
