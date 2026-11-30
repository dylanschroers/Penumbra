# Releases and updates

A version tag ships everything:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

`.github/workflows/release.yml` checks the bundle identifier and runs lint,
typecheck and web tests, then:

- pushes `ghcr.io/dylanschroers/penumbra-server:<tag>` and `:latest`;
- builds the macOS app and the Linux AppImage and .deb, signs the updater
  artifacts, and publishes them with `latest.json` to the GitHub Release.

## Desktop

The app checks `releases/latest/download/latest.json` at launch and every 6 h,
downloads a newer build in the background, and offers a restart
(`apps/web/src/shell/UpdateNotice.tsx`). Settings → About shows the
running version, the last check and its error if it failed, and a Check for
updates button (`apps/web/src/shell/Settings.tsx`). Updates install silently on macOS and
for the AppImage. A .deb install updates through `pkexec dpkg -i`, which asks
for a password every time, so Linux machines should run the AppImage.

An AppImage adds nothing to the desktop by itself, so on every launch the app
writes `~/.local/share/applications/penumbra.desktop` and its icon, pointing at
the AppImage's current path (`apps/desktop/src-tauri/src/launcher.rs`).

Updates must be signed with the key whose public half is `plugins.updater.pubkey`
in `tauri.conf.json`. The private half is the `TAURI_SIGNING_PRIVATE_KEY`
repository secret, with no password. Losing it means installed apps can't take
another update until they are reinstalled with a new key.

The tag sets the version (`tauri.conf.json` is stamped in CI), so each tag must
be higher than the last.

## Server

`deploy/compose.updater.yaml` runs `deploy/updater/update.sh` beside a stack.
Every 5 min it reads the latest release; for a new tag it backs up the data
volume (`auto-*.tar`, newest 10 kept), points `release.env` at the tag's image,
restarts the server alone, and waits up to 60 s for the new container to answer
`/health`. If it doesn't, it rolls back and records the tag in
`release.failed` so it isn't retried. A tag whose image isn't pullable yet is
retried on the next check.

The GHCR package has to be public for an unauthenticated pull.
