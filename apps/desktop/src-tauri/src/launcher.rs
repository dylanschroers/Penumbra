use std::fs;
use std::path::{Path, PathBuf};

const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

/// An AppImage adds nothing to the desktop on its own, so each launch writes
/// the menu entry and icon pointing at wherever the AppImage now lives.
pub fn install_appimage_entry(identifier: &str) {
    let Some(appimage) = std::env::var_os("APPIMAGE").map(PathBuf::from) else {
        return;
    };
    let Some(data) = data_home() else {
        return;
    };
    if let Err(err) = write_entry(&data, &appimage, identifier) {
        eprintln!("[penumbra] could not install the menu entry: {err}");
    }
}

fn data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}

fn write_entry(data: &Path, appimage: &Path, identifier: &str) -> std::io::Result<()> {
    let icon_dir = data.join("icons/hicolor/256x256/apps");
    let icon = icon_dir.join(format!("{identifier}.png"));
    write_if_changed(&icon_dir, &icon, ICON)?;

    let apps = data.join("applications");
    let entry = desktop_entry(appimage, &icon);
    write_if_changed(&apps, &apps.join("penumbra.desktop"), entry.as_bytes())
}

fn desktop_entry(appimage: &Path, icon: &Path) -> String {
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Penumbra\n\
         Comment=Projects and tasks\n\
         Exec={} %U\n\
         Icon={}\n\
         Terminal=false\n\
         Categories=Utility;\n\
         StartupWMClass=penumbra-desktop\n",
        quote(appimage),
        icon.display()
    )
}

fn quote(path: &Path) -> String {
    let mut out = String::from("\"");
    for c in path.to_string_lossy().chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out.replace('\\', "\\\\")
}

fn write_if_changed(dir: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if fs::read(path).is_ok_and(|current| current == bytes) {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_paths_for_exec() {
        assert_eq!(
            quote(Path::new("/home/a/Penumbra.AppImage")),
            "\"/home/a/Penumbra.AppImage\""
        );
        assert_eq!(quote(Path::new("/home/a b/x$y")), "\"/home/a b/x\\\\$y\"");
    }

    #[test]
    fn writes_entry_and_icon_once() {
        let dir = std::env::temp_dir().join(format!("penumbra-launcher-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let appimage = Path::new("/opt/apps/Penumbra.AppImage");
        write_entry(&dir, appimage, "io.example.app").unwrap();
        let entry = fs::read_to_string(dir.join("applications/penumbra.desktop")).unwrap();
        assert!(entry.contains("Exec=\"/opt/apps/Penumbra.AppImage\" %U"));
        assert!(entry.contains("hicolor/256x256/apps/io.example.app.png"));
        assert_eq!(
            fs::read(dir.join("icons/hicolor/256x256/apps/io.example.app.png")).unwrap(),
            ICON
        );
        write_entry(&dir, appimage, "io.example.app").unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }
}
