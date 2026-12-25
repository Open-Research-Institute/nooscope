#!/usr/bin/env bash
# Makes this checkout match main exactly, then restarts the server.
set -euo pipefail
cd "$(dirname "$0")/.."

old=$(git rev-parse HEAD)
git fetch --quiet origin main
new=$(git rev-parse FETCH_HEAD)

if [ "$old" != "$new" ]; then
    git reset --quiet --hard "$new"
    # If the install fails, go back so the next attempt doesn't think it's up to date.
    (cd server && npm ci --omit=dev) || { git reset --quiet --hard "$old"; exit 1; }
    sudo systemctl restart nooscope
fi

curl -fsS --retry 5 --retry-delay 1 --retry-connrefused -o /dev/null http://127.0.0.1:8787/index.json
echo "Running $new"
