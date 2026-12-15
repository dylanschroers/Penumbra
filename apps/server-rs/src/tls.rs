//! HTTPS beside plain HTTP, so Umbra agents can reach the server without an
//! encrypted overlay. The certificate is self-signed and made on first start;
//! agents trust it through its key pin (`umbra_proto::pin`), not a CA.

use std::{
    fs, io,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use axum::{Extension, Router, extract::ConnectInfo};
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    server::graceful::GracefulShutdown,
    service::TowerToHyperService,
};
use rustls::{
    ServerConfig,
    pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::CancellationToken;

const CERT_FILE: &str = "cert.pem";
const KEY_FILE: &str = "key.pem";

#[derive(Debug, thiserror::Error)]
pub enum TlsError {
    #[error("{path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("{path}: {message}")]
    Invalid { path: PathBuf, message: String },
}

pub struct Tls {
    pub config: Arc<ServerConfig>,
    /// `sha256//…` of the certificate's public key, for `umbra enroll --pin`.
    pub pin: String,
}

/// Reads `cert.pem` and `key.pem` from `dir`, first making a self-signed pair
/// if neither exists. Refuses a key file that other users can read.
pub fn load_or_create(dir: &Path) -> Result<Tls, TlsError> {
    let cert_path = dir.join(CERT_FILE);
    let key_path = dir.join(KEY_FILE);
    if !cert_path.exists() && !key_path.exists() {
        create(dir)?;
    }
    check_private(&key_path)?;
    let certs = CertificateDer::pem_file_iter(&cert_path)
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(|error| invalid(&cert_path, &error))?;
    let key =
        PrivateKeyDer::from_pem_file(&key_path).map_err(|error| invalid(&key_path, &error))?;
    let leaf = certs
        .first()
        .ok_or_else(|| invalid(&cert_path, &"no certificate in the file"))?;
    let pin = pin_of(leaf).map_err(|error| invalid(&cert_path, &error))?;
    let config =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .and_then(|builder| builder.with_no_client_auth().with_single_cert(certs, key))
            .map_err(|error| invalid(&key_path, &error))?;
    Ok(Tls {
        config: Arc::new(config),
        pin,
    })
}

/// The pin of a DER certificate's public key.
pub fn pin_of(cert: &CertificateDer<'_>) -> Result<String, webpki::Error> {
    let parsed = webpki::EndEntityCert::try_from(cert)?;
    Ok(umbra_proto::pin::of_spki(
        parsed.subject_public_key_info().as_ref(),
    ))
}

fn create(dir: &Path) -> Result<(), TlsError> {
    let io_error = |path: &Path| {
        let path = path.to_owned();
        move |source| TlsError::Io { path, source }
    };
    fs::create_dir_all(dir).map_err(io_error(dir))?;
    let pair = rcgen::generate_simple_self_signed(vec!["penumbra".to_owned()])
        .map_err(|error| invalid(dir, &error))?;
    let key_tmp = dir.join("key.pem.tmp");
    let cert_tmp = dir.join("cert.pem.tmp");
    write_private(&key_tmp, pair.signing_key.serialize_pem().as_bytes())
        .map_err(io_error(&key_tmp))?;
    fs::write(&cert_tmp, pair.cert.pem()).map_err(io_error(&cert_tmp))?;
    let key_path = dir.join(KEY_FILE);
    let cert_path = dir.join(CERT_FILE);
    fs::rename(&key_tmp, &key_path).map_err(io_error(&key_path))?;
    fs::rename(&cert_tmp, &cert_path).map_err(io_error(&cert_path))?;
    tracing::info!(dir = %dir.display(), "made a self-signed TLS certificate");
    Ok(())
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    fs::write(path, bytes)
}

#[cfg(unix)]
fn check_private(path: &Path) -> Result<(), TlsError> {
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(path)
        .map_err(|source| TlsError::Io {
            path: path.to_owned(),
            source,
        })?
        .permissions()
        .mode();
    if mode & 0o077 != 0 {
        return Err(invalid(
            path,
            &"other users can read this key; chmod 600 it",
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
fn check_private(_path: &Path) -> Result<(), TlsError> {
    Ok(())
}

fn invalid(path: &Path, error: &dyn std::fmt::Display) -> TlsError {
    TlsError::Invalid {
        path: path.to_owned(),
        message: error.to_string(),
    }
}

/// Serves `app` over TLS until `stop` fires, then lets open requests finish.
pub async fn serve(
    listener: TcpListener,
    config: Arc<ServerConfig>,
    app: Router,
    stop: CancellationToken,
) {
    let acceptor = TlsAcceptor::from(config);
    let graceful = GracefulShutdown::new();
    loop {
        let (tcp, remote) = tokio::select! {
            () = stop.cancelled() => break,
            accepted = listener.accept() => match accepted {
                Ok(pair) => pair,
                Err(error) => {
                    tracing::warn!(%error, "TLS accept failed");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                }
            },
        };
        let acceptor = acceptor.clone();
        let service = TowerToHyperService::new(
            app.clone()
                .layer(Extension(ConnectInfo::<SocketAddr>(remote))),
        );
        let watcher = graceful.watcher();
        tokio::spawn(async move {
            let Ok(Ok(stream)) =
                tokio::time::timeout(Duration::from_secs(10), acceptor.accept(tcp)).await
            else {
                return;
            };
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(30))
                .serve_connection(TokioIo::new(stream), service);
            if let Err(error) = watcher.watch(connection).await {
                tracing::debug!(%error, "TLS connection ended with an error");
            }
        });
    }
    graceful.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_a_pair_once_and_keeps_its_pin() {
        let dir = tempfile::tempdir().unwrap();
        let tls_dir = dir.path().join("tls");
        let first = load_or_create(&tls_dir).unwrap();
        let second = load_or_create(&tls_dir).unwrap();
        assert_eq!(first.pin, second.pin);
        assert!(umbra_proto::pin::parse(&first.pin).is_some());
        assert!(!tls_dir.join("key.pem.tmp").exists());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_key_private_and_refuses_one_others_can_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        load_or_create(dir.path()).unwrap();
        let key = dir.path().join(KEY_FILE);
        assert_eq!(
            fs::metadata(&key).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::set_permissions(&key, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(matches!(
            load_or_create(dir.path()),
            Err(TlsError::Invalid { .. })
        ));
    }

    #[test]
    fn never_replaces_half_a_pair() {
        let dir = tempfile::tempdir().unwrap();
        load_or_create(dir.path()).unwrap();
        fs::remove_file(dir.path().join(CERT_FILE)).unwrap();
        assert!(load_or_create(dir.path()).is_err());
        assert!(!dir.path().join(CERT_FILE).exists());
    }
}
