#!/bin/sh
# Installs the Umbra agent as a service and enrolls it (docs/UMBRA.md).
#
#   curl -fsSL https://github.com/dylanschroers/Penumbra/releases/latest/download/umbra-install.sh |
#     sudo sh -s -- --server https://host:3443 --code ABCDE-FGHJK --pin 'sha256//...'
#
# Options:
#   --server URL     the Penumbra server (required unless already enrolled)
#   --code CODE      a one-time code from the server (likewise)
#   --pin PIN        the server's key pin, shown with the code
#   --allow-http     allow a plain HTTP server, for one reached over ZeroTier
#   --version TAG    a release tag such as v0.3.0 (default: the latest)
#   --binary PATH    install this umbra binary instead of downloading one
#   --agent-key KEY  also create an `agent` login for remote work, key-only,
#                    with this SSH public key; turns on the SSH server (Linux)
#   --agent-from IP  accept that key only from this address or CIDR list
#
# Running it again upgrades the binary and keeps the enrolment.
# Linux needs systemd; macOS runs the agent as a launchd daemon.

set -eu

REPO="dylanschroers/Penumbra"
BIN="/usr/local/bin/umbra"
LABEL="io.github.dylanschroers.umbra"

server="" code="" pin="" allow_http="" version="latest" binary=""
agent_key="" agent_from=""

die() {
	printf 'umbra-install: %s\n' "$1" >&2
	exit 1
}

say() {
	printf 'umbra-install: %s\n' "$1"
}

while [ $# -gt 0 ]; do
	case "$1" in
	--server) [ $# -ge 2 ] || die "--server needs a value"; server="$2"; shift 2 ;;
	--code) [ $# -ge 2 ] || die "--code needs a value"; code="$2"; shift 2 ;;
	--pin) [ $# -ge 2 ] || die "--pin needs a value"; pin="$2"; shift 2 ;;
	--allow-http) allow_http=1; shift ;;
	--version) [ $# -ge 2 ] || die "--version needs a value"; version="$2"; shift 2 ;;
	--binary) [ $# -ge 2 ] || die "--binary needs a value"; binary="$2"; shift 2 ;;
	--agent-key) [ $# -ge 2 ] || die "--agent-key needs a value"; agent_key="$2"; shift 2 ;;
	--agent-from) [ $# -ge 2 ] || die "--agent-from needs a value"; agent_from="$2"; shift 2 ;;
	*) die "unknown option $1" ;;
	esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo sh ...)"

if [ -n "$agent_key" ]; then
	case "$agent_key" in
	*"
"* | *\'* | *\"* | *\\*) die "--agent-key must be one SSH public key line" ;;
	ssh-ed25519\ * | ssh-rsa\ * | ecdsa-sha2-*\ * | sk-*\ *) ;;
	*) die "--agent-key must be an SSH public key (ssh-ed25519 AAAA...)" ;;
	esac
fi
if [ -n "$agent_from" ]; then
	case "$agent_from" in
	*[!0-9A-Fa-f.:/,]*) die "--agent-from must be addresses or CIDRs, comma separated" ;;
	esac
	[ -n "$agent_key" ] || die "--agent-from needs --agent-key"
fi

case "$(uname -s)" in
Linux)
	os=linux
	user=umbra
	state=/var/lib/umbra
	command -v systemctl >/dev/null 2>&1 || die "this installer needs systemd"
	command -v runuser >/dev/null 2>&1 || die "this installer needs runuser (util-linux)"
	;;
Darwin)
	os=macos
	user=_umbra
	state=/var/db/umbra
	;;
*) die "unsupported system $(uname -s)" ;;
esac

case "$(uname -m)" in
x86_64 | amd64) arch=x86_64 ;;
aarch64 | arm64) arch=aarch64 ;;
*) die "unsupported CPU $(uname -m)" ;;
esac

enrolled=""
[ -f "$state/agent.json" ] && enrolled=1
if [ -z "$enrolled" ] && { [ -z "$server" ] || [ -z "$code" ]; }; then
	die "--server and --code are required for a first install"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT INT TERM

sha256() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | cut -d' ' -f1
	else
		shasum -a 256 "$1" | cut -d' ' -f1
	fi
}

if [ -n "$binary" ]; then
	[ -f "$binary" ] || die "no file at $binary"
	cp "$binary" "$work/umbra"
else
	asset="umbra-$os-$arch"
	if [ "$version" = latest ]; then
		base="https://github.com/$REPO/releases/latest/download"
	else
		base="https://github.com/$REPO/releases/download/$version"
	fi
	say "downloading $asset ($version)"
	curl -fsSL --proto '=https' --tlsv1.2 -o "$work/umbra" "$base/$asset" ||
		die "could not download $base/$asset"
	curl -fsSL --proto '=https' --tlsv1.2 -o "$work/sums" "$base/umbra-SHA256SUMS" ||
		die "could not download $base/umbra-SHA256SUMS"
	want=$(awk -v name="$asset" '$2 == name { print $1 }' "$work/sums")
	[ -n "$want" ] || die "umbra-SHA256SUMS has no entry for $asset"
	[ "$(sha256 "$work/umbra")" = "$want" ] || die "$asset does not match its checksum"
fi
chmod 0755 "$work/umbra"
"$work/umbra" version >/dev/null 2>&1 || die "the umbra binary does not run on this machine"

stop_service() {
	if [ "$os" = linux ]; then
		systemctl stop umbra.service 2>/dev/null || true
	else
		launchctl bootout "system/$LABEL" 2>/dev/null || true
	fi
}

stop_service
mkdir -p "$(dirname "$BIN")"
cp "$work/umbra" "$BIN.new"
chown root:0 "$BIN.new"
chmod 0755 "$BIN.new"
mv -f "$BIN.new" "$BIN"
if command -v restorecon >/dev/null 2>&1; then restorecon "$BIN" || true; fi
say "installed $BIN ($("$BIN" version))"

create_user_linux() {
	id -u "$user" >/dev/null 2>&1 && return
	useradd --system --home-dir "$state" --no-create-home --shell /usr/sbin/nologin "$user"
	if getent group adm >/dev/null 2>&1; then
		usermod -a -G adm "$user"
	fi
}

create_user_macos() {
	dscl . -read "/Users/$user" >/dev/null 2>&1 && return
	uid=300
	while dscl . -list /Users UniqueID | awk '{ print $2 }' | grep -qx "$uid" ||
		dscl . -list /Groups PrimaryGroupID | awk '{ print $2 }' | grep -qx "$uid"; do
		uid=$((uid + 1))
		[ "$uid" -lt 500 ] || die "no free system id below 500 for $user"
	done
	dscl . -create "/Groups/$user"
	dscl . -create "/Groups/$user" PrimaryGroupID "$uid"
	dscl . -create "/Groups/$user" RealName "Umbra agent"
	dscl . -create "/Users/$user"
	dscl . -create "/Users/$user" UniqueID "$uid"
	dscl . -create "/Users/$user" PrimaryGroupID "$uid"
	dscl . -create "/Users/$user" UserShell /usr/bin/false
	dscl . -create "/Users/$user" NFSHomeDirectory /var/empty
	dscl . -create "/Users/$user" RealName "Umbra agent"
	dscl . -create "/Users/$user" IsHidden 1
}

if [ "$os" = linux ]; then create_user_linux; else create_user_macos; fi
mkdir -p "$state"
chown "$user:" "$state" 2>/dev/null || chown "$user" "$state"
chmod 0700 "$state"

as_agent() {
	if [ "$os" = linux ]; then
		runuser -u "$user" -- env UMBRA_STATE_DIR="$state" "$@"
	else
		sudo -u "$user" env UMBRA_STATE_DIR="$state" "$@"
	fi
}

if [ -n "$enrolled" ]; then
	say "already enrolled; keeping $state/agent.json"
else
	set -- "$BIN" enroll "$server" "$code"
	[ -n "$pin" ] && set -- "$@" --pin "$pin"
	[ -n "$allow_http" ] && set -- "$@" --allow-http
	as_agent "$@" || die "enrolment failed"
fi

setup_agent_login() {
	if [ "$os" != linux ]; then
		say "skipping the agent login: --agent-key is Linux-only for now"
		return
	fi
	if ! id -u agent >/dev/null 2>&1; then
		useradd --create-home --shell /bin/bash --comment "AI agent account" agent
		say "created user agent"
	fi
	usermod -L agent
	if getent group systemd-journal >/dev/null 2>&1; then
		usermod -a -G systemd-journal agent
	fi
	home=$(getent passwd agent | cut -d: -f6)
	install -d -m 0700 -o agent -g agent "$home/.ssh"
	keys="$home/.ssh/authorized_keys"
	touch "$keys"
	body=$(printf '%s\n' "$agent_key" | awk '{ print $1 " " $2 }')
	if grep -qF "$body" "$keys"; then
		say "agent already accepts this key"
	else
		opts="no-agent-forwarding,no-port-forwarding,no-X11-forwarding"
		[ -n "$agent_from" ] && opts="from=\"$agent_from\",$opts"
		printf '%s %s\n' "$opts" "$agent_key" >>"$keys"
		say "agent accepts the key${agent_from:+ from $agent_from}"
	fi
	chown agent:agent "$keys"
	chmod 0600 "$keys"
	if command -v restorecon >/dev/null 2>&1; then restorecon -R "$home/.ssh" || true; fi
	for unit in ssh sshd; do
		if systemctl list-unit-files --no-legend "$unit.service" 2>/dev/null | grep -q "^$unit.service"; then
			systemctl enable --now "$unit.service"
			say "SSH server on ($unit.service)"
			return
		fi
	done
	say "no SSH server is installed; install openssh-server to log in as agent"
}

[ -n "$agent_key" ] && setup_agent_login

if [ "$os" = linux ]; then
	cat >/etc/systemd/system/umbra.service <<EOF
[Unit]
Description=Umbra agent
Documentation=https://github.com/$REPO/blob/main/docs/UMBRA.md
After=network-online.target
Wants=network-online.target

[Service]
User=$user
Group=$user
Environment=UMBRA_STATE_DIR=$state
StateDirectory=umbra
StateDirectoryMode=0700
ExecStart=$BIN run
Restart=on-failure
RestartSec=10
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
RestrictNamespaces=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK

[Install]
WantedBy=multi-user.target
EOF
	systemctl daemon-reload
	systemctl enable --now umbra.service
	say "running: systemctl status umbra, journalctl -u umbra"
else
	plist="/Library/LaunchDaemons/$LABEL.plist"
	cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$BIN</string>
		<string>run</string>
	</array>
	<key>UserName</key>
	<string>$user</string>
	<key>EnvironmentVariables</key>
	<dict>
		<key>UMBRA_STATE_DIR</key>
		<string>$state</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>StandardErrorPath</key>
	<string>/var/log/umbra.log</string>
</dict>
</plist>
EOF
	chown root:wheel "$plist"
	chmod 0644 "$plist"
	touch /var/log/umbra.log
	chown "$user" /var/log/umbra.log
	launchctl bootstrap system "$plist"
	say "running: sudo launchctl print system/$LABEL, /var/log/umbra.log"
fi
