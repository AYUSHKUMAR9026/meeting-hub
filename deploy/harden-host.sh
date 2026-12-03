#!/bin/sh
# OPERATOR ONLY. Run with console access and an existing SSH key session.
set -eu
[ "$(id -u)" -eq 0 ] || exit 1
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y fail2ban unattended-upgrades iptables-persistent age rclone python3
install -d -m 0755 /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/60-meeting-hub.conf <<'EOF'
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sshd -t
systemctl reload ssh
cat > /etc/fail2ban/jail.d/meeting-hub.local <<'EOF'
[sshd]
enabled = true
backend = systemd
bantime = 1h
findtime = 10m
maxretry = 5
EOF
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
systemctl enable --now fail2ban
# Intentionally do not flush Oracle's rules: read and apply the reviewed rules in RUNBOOK.md.
printf '%s\n' 'SSH, fail2ban and security upgrades configured. Apply the runbook firewall rules separately.'
