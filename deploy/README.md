# Deploying Restrodine

One Linux server (4 GB RAM, 2 vCPU is plenty to start) runs everything with Docker Compose:
Caddy (HTTPS, including restaurants' own domains) → web (Next.js) and api (Go) → Postgres 17 and Redis 7.

## Before the first deploy

1. **DNS** (at your registrar or Cloudflare, DNS only / grey cloud):
   - `A  restrodine.net → <server IP>`, `A  www → <server IP>`
   - `A  domains.restrodine.net → <server IP>` (restaurants CNAME their own subdomain to this)
2. **Email**: sent through Postal (`postal.simuphish.services`) as `noreply@restrodine.net`. In Postal, add
   `restrodine.net` as a domain on the mail server and publish the SPF, DKIM and return-path records it shows,
   plus `_dmarc TXT "v=DMARC1; p=quarantine; rua=mailto:dmarc@restrodine.net"`.
3. **Cloudflare Turnstile** (optional): leave the keys empty for no captcha; rate limits still apply.
4. **Payments**: Stripe and/or Razorpay live keys. Webhook URLs:
   - Stripe: `https://restrodine.net/api/webhooks/stripe` (events `checkout.session.completed`, `checkout.session.async_payment_succeeded`)
   - Razorpay: `https://restrodine.net/api/webhooks/razorpay` (events `payment.captured`, `order.paid`)
5. **Offsite backups**: an S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3) and `rclone config`
   on the server to create a remote for it.

## First deploy

```sh
# on the server, as root
apt-get update && apt-get install -y docker.io docker-compose-v2 git rclone ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
git clone https://github.com/anantsparrow/restrodine.git /opt/restrodine
cd /opt/restrodine/deploy
cp .env.example .env && chmod 600 .env && nano .env      # fill every value
docker compose up -d --build
docker compose logs -f api                               # wait for "listening on :8890"

# plans and the first platform admin
docker compose exec api restrodine seed
docker compose exec -e RESTRODINE_PASSWORD='a long password' api restrodine admin:create you@example.com "Your Name"
```

Sign in at `https://restrodine.net/login`. Admins must turn on two-step sign-in before the admin panel opens.

The API refuses to start in production if `APP_SECRET`, `REDIS_URL`,
`POSTAL_URL`/`POSTAL_KEY` (or SMTP), `MAIL_FROM` or an `https` `WEB_URL` are missing, and says which.

## Updating

```sh
cd /opt/restrodine && git pull && cd deploy
./backup.sh                                  # always back up first; migrations run on API start
docker compose up -d --build
docker compose ps
```

## Backups

```sh
crontab -e
15 3 * * * cd /opt/restrodine/deploy && ./backup.sh >> /var/log/restrodine-backup.log 2>&1
```

`backup.sh` dumps Postgres, checks the dump is readable, archives uploaded photos, copies both to
`BACKUP_REMOTE` and keeps `BACKUP_KEEP_DAYS` locally. Prove a backup restores (uses a throwaway
container, never the live database):

```sh
./restore-check.sh /var/backups/restrodine/db-<stamp>.dump
```

Do this once after the first backup and then monthly.

## Monitoring

- Health: `https://restrodine.net/api/healthz` (checks the database). Add it to the status page / uptime monitor.
- Logs: `docker compose logs --since 1h api` (rotated at 20 MB × 5 per service).
- Watch for `rate limit: redis unavailable` and `mail` errors in the API log.

## Dish photo library

Common dishes photographed on a light and a dark table, used by Menu → Add from library, Add photos, the item
name suggestions and AI menu import. The API reads them from `DISH_LIBRARY_DIR` (mounted read-only from
`/srv/restrodine-dish-library/v1`). Fill or refresh it on the host; only new files are fetched:

    sh deploy/sync-dish-library.sh /srv/restrodine-dish-library/v1

The API picks up a new manifest within a minute. With no library the buttons simply don't show.
