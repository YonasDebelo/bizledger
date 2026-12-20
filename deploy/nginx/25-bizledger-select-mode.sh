#!/bin/sh
set -eu

ME="$(basename "$0")"
TEMPLATE_DIR="/etc/nginx/bizledger-templates"
OUTPUT_CONF="/etc/nginx/conf.d/default.conf"
TMP_CONF="/etc/nginx/conf.d/.default.conf.tmp"

log() {
    if [ -z "${NGINX_ENTRYPOINT_QUIET_LOGS:-}" ]; then
        echo "$ME: $*"
    fi
}

APP_DOMAIN="${APP_DOMAIN:-}"
if [ -z "$APP_DOMAIN" ]; then
    echo "$ME: ERROR: APP_DOMAIN must be set to the public hostname (cannot start Nginx without an explicit server_name)." >&2
    exit 1
fi

if [ "${#APP_DOMAIN}" -gt 253 ] || ! printf '%s' "$APP_DOMAIN" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$'; then
    echo "$ME: ERROR: APP_DOMAIN must be a valid DNS hostname without scheme, port, path, or wildcards." >&2
    exit 1
fi

CERT_FILE="/etc/letsencrypt/live/${APP_DOMAIN}/fullchain.pem"
KEY_FILE="/etc/letsencrypt/live/${APP_DOMAIN}/privkey.pem"

if [ -s "$CERT_FILE" ] && [ -s "$KEY_FILE" ]; then
    SELECTED_TEMPLATE="${TEMPLATE_DIR}/https.conf.template"
    log "HTTPS mode active for ${APP_DOMAIN} (certificate and key detected)."
elif [ ! -e "$CERT_FILE" ] && [ ! -e "$KEY_FILE" ]; then
    SELECTED_TEMPLATE="${TEMPLATE_DIR}/http-bootstrap.conf.template"
    log "HTTP bootstrap mode active for ${APP_DOMAIN} (certificates not found; serving HTTP + ACME challenge only)."
else
    echo "$ME: ERROR: Partial TLS certificate state for ${APP_DOMAIN}; both ${CERT_FILE} and ${KEY_FILE} must exist and be non-empty." >&2
    exit 1
fi

export APP_DOMAIN
envsubst '${APP_DOMAIN}' < "$SELECTED_TEMPLATE" > "$TMP_CONF"
mv -f "$TMP_CONF" "$OUTPUT_CONF"
