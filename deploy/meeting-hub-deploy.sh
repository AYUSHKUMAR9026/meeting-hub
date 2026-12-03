#!/bin/sh
# Install this as root-owned /usr/local/sbin/meeting-hub-deploy (0755).
set -eu
[ "$#" -eq 1 ] || exit 2
printf '%s' "$1" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$' || exit 2
cd /opt/meeting-hub
exec /usr/bin/python3 deploy/ops.py deploy --tag "$1"
