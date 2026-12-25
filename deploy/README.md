# Deploying nooscope.openresearchinstitute.org

The server always matches `main`. After tests pass, GitHub Actions calls `POST /deploy`. The server then pulls `main` and restarts, and the Actions run fails if that doesn't work.

GitHub has no access to the server. The call needs no secret, because all it can do is make the server pull `main`.

- **Code:** `/srv/nooscope`, a checkout of `main`. Don't edit it there; deploys overwrite changes.
- **Store:** `/var/lib/nooscope`. Deploys don't touch it.
- **API keys:** `/etc/nooscope.env`, edited by hand on the server.
- **Logs:** `journalctl -u nooscope-deploy` for deploys, `journalctl -u nooscope` for the site.

## One-time setup

Needs Node 20+, git and Caddy, plus a `nooscope` system user that owns `/var/lib/nooscope`. `/etc/nooscope.env` must set `NOOSCOPE_STORE=/var/lib/nooscope` and be readable by the `nooscope` group.

```bash
sudo install -d -o nooscope -g nooscope /srv/nooscope
sudo -u nooscope git clone https://github.com/Open-Research-Institute/nooscope.git /srv/nooscope
cd /srv/nooscope/server && sudo -u nooscope npm ci --omit=dev --cache /tmp/nooscope-npm
cd ../deploy

# Let the deploy script restart the site, and nothing else
echo 'nooscope ALL=(root) NOPASSWD: /usr/bin/systemctl restart nooscope' | sudo tee /etc/sudoers.d/nooscope
sudo chmod 440 /etc/sudoers.d/nooscope

sudo ln -sf /srv/nooscope/server/bin/nooscope.mjs /usr/local/bin/nooscope
sudo cp nooscope.service nooscope-deploy.service /etc/systemd/system/
sudo cp Caddyfile /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable nooscope nooscope-deploy
sudo systemctl restart nooscope nooscope-deploy
sudo systemctl reload caddy
```

If you change the `.service` files, `Caddyfile` or `hook.mjs`, copy them over and restart by hand.
