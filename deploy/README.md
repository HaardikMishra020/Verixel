# Preview server

One Linux server runs the whole stack with Docker Compose behind Caddy (HTTPS). A push to `main`
that passes CI builds the images, pushes them to GitHub's registry and runs `deploy/deploy.sh` on
the server; a failed health check starts the previous version again.

## Set up once

1. A Linux server with 4–8 cores and 16 GB of memory, Docker and the compose plugin, and a DNS name
   pointing at it. Open ports 80 and 443 only.
2. A `deploy` user that may run Docker, with the repository checked out in `/opt/verixel`:
   `git clone https://github.com/<owner>/Verixel.git /opt/verixel`.
3. `cp .env.example .env` and fill it in: strong `POSTGRES_PASSWORD` and S3 keys, `PREVIEW_DOMAIN`,
   `VERIXEL_IMAGE=ghcr.io/<owner>/verixel`, and the AI settings if AI is on. `.env` stays on the
   server; it is never committed.
4. If the images are private, log the server in to the registry once:
   `docker login ghcr.io` with a token that can read packages.
5. In the GitHub repository settings:
   - variables `PREVIEW_HOST` (the server's name), and optionally `PREVIEW_USER` (default `deploy`)
     and `PREVIEW_DIR` (default `/opt/verixel`);
   - secrets `PREVIEW_SSH_KEY` (a private key whose public half is in the deploy user's
     `~/.ssh/authorized_keys`) and `PREVIEW_KNOWN_HOSTS` (the output of `ssh-keyscan <host>`).
   Until `PREVIEW_HOST` is set, the deploy job is skipped.
6. The first deploy: push to `main`, or on the server `deploy/deploy.sh <commit-sha>` for a commit
   CI has built. Then create the first admin:
   `docker compose exec api node dist/invite-cli.js you@example.com "Your Name" admin`, then open the
   link it prints.
7. Nightly backup, in the deploy user's crontab:
   `30 2 * * * /opt/verixel/deploy/backup.sh >> /var/log/verixel-backup.log 2>&1`
   and copy `/var/backups/verixel` off the server as well.
8. Before testers arrive, try a restore once: `deploy/restore.sh --check /var/backups/verixel/db-<stamp>.dump`
   restores into a scratch database, counts rows and drops it.

## What runs where

- Only Caddy is reachable from outside (`deploy/compose.preview.yml` closes every other port).
- `/api/*` goes to the API, everything else to the web app (`deploy/Caddyfile`).
- Uploads older than the `retention.upload_days` setting (30) lose their original and page text;
  values, review history and test-set files are kept.
- `deploy/restore.sh <stamp>` replaces the live database and bucket with a backup (it asks first).
