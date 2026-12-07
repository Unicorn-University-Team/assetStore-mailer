#!/usr/bin/env bash
# Creates the secrets of the mailer once, on the server (they are not in git):
#   mailer-db   password of its Postgres
#   mailer-env  DATABASE_URL, MAILER_API_KEY, SMTP_URL, MAIL_FROM, SITE_URL
# Safe to run again: existing passwords and the API key are kept. SMTP_URL is taken from the environment if set:
#   SMTP_URL='smtps://...' deploy/create-secrets.sh
set -euo pipefail
NS=assetstore-mail
kubectl get ns "$NS" >/dev/null 2>&1 || kubectl create ns "$NS"

current() { kubectl -n "$NS" get secret "$1" -o "jsonpath={.data.$2}" 2>/dev/null | base64 -d 2>/dev/null || true; }

DB_PASSWORD=$(current mailer-db password); DB_PASSWORD=${DB_PASSWORD:-$(openssl rand -hex 24)}
API_KEY=$(current mailer-env MAILER_API_KEY); API_KEY=${API_KEY:-$(openssl rand -hex 32)}
SMTP=${SMTP_URL:-$(current mailer-env SMTP_URL)}

kubectl -n "$NS" create secret generic mailer-db --from-literal=password="$DB_PASSWORD" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl -n "$NS" create secret generic mailer-env \
  --from-literal=DATABASE_URL="postgres://mailer:$DB_PASSWORD@postgres:5432/mailer" \
  --from-literal=MAILER_API_KEY="$API_KEY" \
  --from-literal=SMTP_URL="$SMTP" \
  --from-literal=MAIL_FROM="Asset Store <support@fellor-horo.org>" \
  --from-literal=SITE_URL="https://3-125-15-78.sslip.io" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl -n "$NS" rollout restart deploy/assetstore-mailer 2>/dev/null || true
echo "Secrets ready. SMTP_URL is $([ -n "$SMTP" ] && echo set || echo 'EMPTY (e-mails only go to the log)')."
echo "API key for Asset Store (MAILER_API_KEY in ~/assetStore/.env on the AWS server):"
echo "  kubectl -n $NS get secret mailer-env -o jsonpath='{.data.MAILER_API_KEY}' | base64 -d; echo"
