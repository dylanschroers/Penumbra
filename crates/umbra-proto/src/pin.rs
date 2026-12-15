//! A server's key pin: `sha256//` and the standard base64 of the SHA-256 of
//! its certificate's DER `SubjectPublicKeyInfo`, the same format curl's
//! `--pinnedpubkey` takes.

use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};

const PREFIX: &str = "sha256//";

/// The pin for a DER `SubjectPublicKeyInfo`, outer `SEQUENCE` included.
#[must_use]
pub fn of_spki(spki_der: &[u8]) -> String {
    format!("{PREFIX}{}", STANDARD.encode(digest(spki_der)))
}

/// The digest a pin carries, for a DER `SubjectPublicKeyInfo`.
#[must_use]
pub fn digest(spki_der: &[u8]) -> [u8; 32] {
    Sha256::digest(spki_der).into()
}

/// The 32-byte digest in a pin, or `None` if it is not one.
#[must_use]
pub fn parse(pin: &str) -> Option<[u8; 32]> {
    let encoded = pin.trim().strip_prefix(PREFIX)?;
    STANDARD.decode(encoded).ok()?.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_rejects_other_shapes() {
        let pin = of_spki(b"spki");
        assert!(pin.starts_with("sha256//"));
        assert_eq!(parse(&pin), Some(Sha256::digest(b"spki").into()));
        assert_eq!(parse(&format!(" {pin}\n")), parse(&pin));
        assert_eq!(parse("sha1//AAAA"), None);
        assert_eq!(parse("sha256//not base64!"), None);
        assert_eq!(parse("sha256//AAAA"), None);
    }
}
