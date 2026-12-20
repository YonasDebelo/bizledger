# BizLedger Production Deployment & HTTPS Runbook

This guide covers single-server production deployment with [docker-compose.prod.yml](../docker-compose.prod.yml), Nginx TLS termination, Let's Encrypt certificate bootstrap/renewal, smoke verification, and rollback.

---

## 1. Architecture Summary

- **Public entry point:** `frontend` container (`Nginx 1.27 Alpine`) on host ports `80` and `443`, pinned to `172.30.240.10` on `bizledger_net` (`172.30.240.0/28`).
- **Private API backend:** `backend` container (`FastAPI` + single-worker `Uvicorn` with `--no-proxy-headers`), exposing port `8000` only inside `bizledger_net`.
- **External managed services:** Managed PostgreSQL 16 (TLS) and Managed Redis (strict TLS `rediss://`) accessed outbound by `backend`.

---

## 2. DNS & Firewall Prerequisites

1. **DNS:** Create an `A` (and optional `AAAA` if host IPv6 is configured) record pointing your public domain (for example `app.example.com`) to the Linux server's public IPv4 address. Wait for DNS propagation before running Certbot (`dig +short A app.example.com`).
2. **Host subnet check:** Confirm `172.30.240.0/28` does not overlap existing Docker networks or VPN routes on the server:
   ```bash
   ip route
   docker network ls
   ```
3. **Firewall rules:**
   - Inbound TCP `80` (HTTP — ACME HTTP-01 challenge and HTTPS redirect)
   - Inbound TCP `443` (HTTPS — application traffic)
   - Inbound SSH (`22`) restricted to operator admin IPs
   - **Never** expose backend port `8000`, PostgreSQL `5432`, or Redis `6379`/`6380` on the public interface.
4. **Managed database & Redis allowlists:** Allow the Linux server's outbound IP (or VPC network) in Managed PostgreSQL and Managed Redis firewall rules.

---

## 3. Host Environment & Directories

1. Create `/etc/bizledger/backend.env` from [.env.production.example](../.env.production.example), replace all domain and `REPLACE_WITH_*` values using a CSPRNG for `JWT_SECRET_KEY` and `RATE_LIMIT_HMAC_SECRET`, and lock permissions:
   ```bash
   sudo install -d -m 0750 -o root -g root /etc/bizledger
   sudo cp .env.production.example /etc/bizledger/backend.env
   # Edit /etc/bizledger/backend.env securely (never commit to Git)
   sudo chmod 0600 /etc/bizledger/backend.env
   sudo chown root:root /etc/bizledger/backend.env
   ```
2. Create a minimal non-secret Compose env file `/etc/bizledger/frontend.env` containing only the public domain:
   ```bash
   printf 'APP_DOMAIN=app.example.com\n' | sudo tee /etc/bizledger/frontend.env >/dev/null
   sudo chmod 0644 /etc/bizledger/frontend.env
   ```
3. Create host directories for Certbot certificates and ACME HTTP-01 challenges:
   ```bash
   sudo install -d -m 0755 /etc/letsencrypt /var/www/certbot
   ```
4. Build images and run Alembic database migrations **after** taking a Managed PostgreSQL backup/snapshot:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env build
   docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env run --rm --no-deps backend alembic upgrade head
   docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env run --rm --no-deps backend alembic check
   ```

---

## 4. Initial HTTP-Only Bootstrap Startup

When `/etc/letsencrypt/live/${APP_DOMAIN}/fullchain.pem` and `privkey.pem` do not exist yet, [25-bizledger-select-mode.sh](../deploy/nginx/25-bizledger-select-mode.sh) automatically selects **Bootstrap mode** (`http-bootstrap.conf.template`):

- Serves HTTP on port `80` only.
- Serves `/.well-known/acme-challenge/` from `/var/www/certbot` without redirecting to HTTPS.
- Does **not** require certificate files and does **not** claim HTTPS is active.
- Note: Production backend cookies enforce `Secure=true`, so browser sessions require HTTPS once certificate issuance completes. Keep bootstrap mode strictly temporary during initial certificate issuance.

Start the stack:

```bash
docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env up -d
docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env logs frontend
```

Confirm logs report `HTTP bootstrap mode active for ...`.

---

## 5. First Certificate Issuance (Let's Encrypt)

On the Linux host (with `certbot` installed via OS packages or snap), issue the first certificate using the ACME webroot shared with Nginx:

```bash
sudo certbot certonly \
  --webroot \
  --webroot-path /var/www/certbot \
  --domain app.example.com \
  --email ops@example.com \
  --agree-tos \
  --no-eff-email
```

Because `/etc/letsencrypt` is mounted read-only into `frontend`, Nginx can immediately read the newly issued `fullchain.pem` and `privkey.pem`.

---

## 6. Activate HTTPS Mode

Re-run the mode selector inside the running `frontend` container, validate configuration, and reload Nginx in place (without modifying files manually or restarting `backend`):

```bash
docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env exec frontend /docker-entrypoint.d/25-bizledger-select-mode.sh
docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env exec frontend nginx -t
docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env exec frontend nginx -s reload
```

In HTTPS mode (`https.conf.template`):
- Port `80` keeps `/.well-known/acme-challenge/` over HTTP and redirects all other traffic `301` to `https://${APP_DOMAIN}$request_uri`.
- Port `443` serves TLS 1.2/1.3 (`HTTP/2`), applies SPA security headers + HSTS (`max-age=31536000`), and proxies `/api/` to `backend:8000` with `X-Forwarded-For: $remote_addr` and `X-Forwarded-Proto: https`.
- Unknown `Host`/SNI connections hit `default_server` (`return 444` on `:80`, `ssl_reject_handshake on` on `:443`).
- Subsequent container restarts automatically stay in HTTPS mode because `25-bizledger-select-mode.sh` detects the mounted certificate files on startup.

---

## 7. Certificate Renewal & Reload

Configure Certbot's renewal deploy hook so renewed certificates reload Nginx cleanly without restarting `backend` or dropping the stack:

Create `/etc/letsencrypt/renewal-hooks/deploy/reload-bizledger-nginx.sh` (`chmod 0755`):

```bash
#!/bin/sh
set -eu
docker compose -f /opt/bizledger/docker-compose.prod.yml --env-file /etc/bizledger/frontend.env exec -T frontend nginx -t
docker compose -f /opt/bizledger/docker-compose.prod.yml --env-file /etc/bizledger/frontend.env exec -T frontend nginx -s reload
```

Verify renewal automation (non-destructive dry run):

```bash
sudo certbot renew --dry-run
```

---

## 8. Post-Deployment Verification Commands

Replace `app.example.com` with your `APP_DOMAIN`:

```bash
# 1. Container health & port exposure (only :80 and :443 published)
docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env ps

# 2. HTTP -> HTTPS redirect (and ACME challenge NOT redirected)
curl -I http://app.example.com/
curl -I http://app.example.com/.well-known/acme-challenge/nonexistent-check

# 3. API health & security headers (no duplicate headers, strict API CSP + HSTS)
curl -i https://app.example.com/api/health

# 4. API docs are disabled in production (unmatched /api/ paths return FastAPI 404)
curl -I https://app.example.com/api/nonexistent

# 5. SPA route fallback & HTML no-cache + SPA CSP
curl -I https://app.example.com/transactions

# 6. Missing static asset returns 404 (not SPA HTML)
curl -I https://app.example.com/assets/nonexistent.js
```

---

## 9. Rollback Instructions

1. Tag known-good images with git SHA before upgrades (`export BIZLEDGER_IMAGE_TAG=<previous_sha>`).
2. Always create a logical PostgreSQL backup (`pg_dump --format=custom --no-owner`) or managed snapshot before running `alembic upgrade head`.
3. To roll back containers without schema reversal (when schema changes are backward-compatible):
   ```bash
   BIZLEDGER_IMAGE_TAG=<previous_sha> docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env up -d --no-build
   ```
4. To roll back both schema and containers after an incompatible migration, stop writes (`docker compose -f docker-compose.prod.yml --env-file /etc/bizledger/frontend.env stop backend`), restore the pre-migration PostgreSQL backup (`pg_restore`) or downgrade the Alembic revision carefully, then start `<previous_sha>` containers and re-run the verification checks above.

---

## 10. Troubleshooting

- **Nginx refuses to start (`APP_DOMAIN must be set`):** Ensure `--env-file /etc/bizledger/frontend.env` (or `export APP_DOMAIN=...`) is passed to `docker compose -f docker-compose.prod.yml`.
- **Nginx fails with `Partial TLS certificate state`:** Check `/etc/letsencrypt/live/<APP_DOMAIN>/`. Either both `fullchain.pem` and `privkey.pem` must exist and be non-empty (HTTPS mode) or neither must exist (bootstrap mode).
- **ACME HTTP-01 challenge returns `404` or times out:**
  - Verify DNS `A` record points to the host and TCP port `80` is open.
  - Verify `/var/www/certbot` matches both `--webroot-path /var/www/certbot` and the host mount in `docker-compose.prod.yml`.
  - Test challenge serving directly by placing a temporary non-sensitive file under `/var/www/certbot/.well-known/acme-challenge/probe` and fetching `http://<APP_DOMAIN>/.well-known/acme-challenge/probe` (`200 OK`, `text/plain`), then delete the probe file.
- **Backend `/api/*` requests return `400 Invalid host header` or `502 Bad Gateway`:**
  - Verify `APP_DOMAIN` is included in `ALLOWED_HOSTS` and `https://<APP_DOMAIN>` in `CORS_ORIGINS` inside `/etc/bizledger/backend.env`.
  - Verify `TRUSTED_PROXIES=["172.30.240.10"]` matches `frontend`'s static IP in `docker-compose.prod.yml` and `docker compose ... ps` shows `backend` as `(healthy)`.
