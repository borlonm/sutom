#!/usr/bin/env bash
# Prepares the Raspberry Pi (Raspberry Pi OS Lite 64-bit) and installs the site in /opt/sutom.
#   git clone https://github.com/borlonm/sutom.git && sudo bash sutom/deploy/install-pi.sh
# Safe to run again: each step checks what is already done.
# Run it again after filling in /opt/sutom/.env to start the site.
set -euo pipefail

if [ "$(id -u)" -ne 0 ] || [ -z "${SUDO_USER:-}" ]; then
  echo "Run it with sudo from your own account: sudo bash $0" >&2
  exit 1
fi
SOURCE=$(cd "$(dirname "$0")" && pwd)
TARGET=/opt/sutom
. /etc/os-release
CODENAME=$VERSION_CODENAME
ARCH=$(dpkg --print-architecture)
step() { echo; echo "=== $* ==="; }

step "System updates"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get full-upgrade -y
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg ufw unattended-upgrades

step "Automatic security updates (reboot at 04:30 when the kernel changes)"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
cat > /etc/apt/apt.conf.d/52sutom-unattended-upgrades <<'EOF'
Unattended-Upgrade::Origins-Pattern {
  "origin=Raspberry Pi Foundation,codename=${distro_codename},label=Raspberry Pi Foundation";
};
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF

step "Docker Engine + compose (official Docker repository, Debian $CODENAME)"
if ! command -v docker > /dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$ARCH signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
# Cap container logs (microSD card)
if [ ! -f /etc/docker/daemon.json ]; then
  cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
EOF
  systemctl restart docker
fi
usermod -aG docker "$SUDO_USER"
systemctl enable --now docker

# Raspberry Pi OS boots with the memory cgroup off: without it the containers' memory limits are ignored
REBOOT_NEEDED=no
CMDLINE=/boot/firmware/cmdline.txt
if [ -f "$CMDLINE" ] && ! grep -q "cgroup_memory=1" "$CMDLINE"; then
  # cmdline.txt must stay a single line
  sed -i '1 s/$/ cgroup_enable=memory cgroup_memory=1/' "$CMDLINE"
  REBOOT_NEEDED=yes
  echo "Memory cgroup enabled in $CMDLINE (applied after a reboot)"
fi

step "Fewer writes to the microSD card"
mkdir -p /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/sutom-volatile.conf <<'EOF'
[Journal]
Storage=volatile
RuntimeMaxUse=64M
EOF
systemctl restart systemd-journald
# No swap file on the card: compressed swap in memory (zram)
if systemctl list-unit-files dphys-swapfile.service > /dev/null 2>&1; then
  dphys-swapfile swapoff || true
  systemctl disable --now dphys-swapfile || true
  rm -f /var/swap
fi
if ! swapon --show=NAME --noheadings | grep -q zram; then
  apt-get install -y systemd-zram-generator
  cat > /etc/systemd/zram-generator.conf <<'EOF'
[zram0]
zram-size = ram / 2
compression-algorithm = zstd
EOF
  systemctl daemon-reload
  systemctl start systemd-zram-setup@zram0.service || true
fi
swapon --show

step "Tailscale on the Pi (remote admin, no Funnel)"
if ! command -v tailscale > /dev/null; then
  curl -fsSL "https://pkgs.tailscale.com/stable/debian/$CODENAME.noarmor.gpg" -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/debian/$CODENAME.tailscale-keyring.list" -o /etc/apt/sources.list.d/tailscale.list
  apt-get update
  apt-get install -y tailscale
fi
systemctl enable --now tailscaled

step "SSH: keys only, no root login"
cat > /etc/ssh/sshd_config.d/10-sutom.conf <<'EOF'
PasswordAuthentication no
PermitRootLogin no
EOF
sshd -t && systemctl reload ssh

step "Firewall: SSH only from the home network and from Tailscale"
IFACE=$(ip route show default | awk '{print $5; exit}')
LAN=$(ip -4 route show dev "$IFACE" scope link proto kernel | awk '{print $1; exit}')
echo "Home network: $LAN ($IFACE)"
ufw default deny incoming
ufw default allow outgoing
ufw allow from "$LAN" to any port 22 proto tcp comment "SSH from home"
ufw allow in on tailscale0 comment "Tailscale (my devices)"
ufw --force enable
ufw status verbose

step "Site files in $TARGET"
install -d -m 755 "$TARGET" "$TARGET/tailscale"
install -m 644 "$SOURCE/docker-compose.yml" "$TARGET/docker-compose.yml"
# A running container keeps the old serve.json (the file is replaced, not edited): recreate it when it changes
SERVE_CHANGED=no
if ! cmp -s "$SOURCE/tailscale/serve.json" "$TARGET/tailscale/serve.json"; then SERVE_CHANGED=yes; fi
install -m 644 "$SOURCE/tailscale/serve.json" "$TARGET/tailscale/serve.json"
install -m 755 "$SOURCE/backup.sh" "$SOURCE/update.sh" "$SOURCE/restore.sh" "$SOURCE/check.sh" "$TARGET/"
[ -f "$TARGET/.env" ] || install -m 640 "$SOURCE/env.example" "$TARGET/.env"
# Readable by the docker group so `docker compose` works without sudo (that group is root-equivalent anyway)
chown root:docker "$TARGET/.env" && chmod 640 "$TARGET/.env"
install -d -m 750 -o 1000 -g 1000 "$TARGET/backups"   # written by the container (user node, uid 1000)
install -d -m 700 "$TARGET/rclone"
install -m 644 "$SOURCE"/systemd/sutom-*.service "$SOURCE"/systemd/sutom-*.timer /etc/systemd/system/
systemctl daemon-reload

step "Start"
if grep -qE '^TS_AUTHKEY=.+' "$TARGET/.env"; then
  (cd "$TARGET" && docker compose pull && docker compose up -d)
  if [ "$SERVE_CHANGED" = yes ]; then (cd "$TARGET" && docker compose up -d --force-recreate tailscale); fi
  systemctl enable --now sutom-update.timer sutom-backup.timer
  (cd "$TARGET" && docker compose ps)
  echo "Site started: https://sutom.<your tailnet>.ts.net (see the Tailscale admin console)."
else
  echo "Not started yet: set TS_AUTHKEY in $TARGET/.env (sudo nano $TARGET/.env), then run this script again."
fi

if ! tailscale status > /dev/null 2>&1; then
  echo
  echo "Still to do: connect the Pi itself to Tailscale with: sudo tailscale up  (open the printed link on your PC)"
fi
if [ ! -f "$TARGET/rclone/rclone.conf" ]; then
  echo "Still to do: set up OneDrive for backups, see docs/HOSTING.md > Backups."
fi
echo "Log out and back in over SSH to use docker without sudo."
if [ "$REBOOT_NEEDED" = yes ]; then
  echo
  echo "REBOOT NEEDED so the containers' memory limits apply: sudo reboot  (the site restarts by itself)"
fi
