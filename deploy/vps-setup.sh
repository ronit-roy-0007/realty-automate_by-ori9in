#!/usr/bin/env bash
set -euo pipefail

# Oracle Cloud Ubuntu 24.04 helper. Does not deploy automatically.
# Run as root on a fresh VPS after copying the project to /opt/aether-realty.

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl gnupg ufw fail2ban

if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

mkdir -p /opt/aether-realty/deploy/certs /opt/aether-realty/deploy/backups /opt/aether-realty/deploy/certbot
echo "Docker and firewall ready. Copy .env from .env.example, place TLS certs in deploy/certs, then:"
echo "  cd /opt/aether-realty"
echo "  docker compose -f docker-compose.prod.yml up -d --build"
