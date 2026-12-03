#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT_DIR="${ROOT_DIR}/generated-artifacts/hostinger-admin"
ARCHIVE="${ROOT_DIR}/generated-artifacts/3-batti-admin-hostinger.zip"

cd "$ROOT_DIR"
BASE_PATH=/ pnpm --filter @workspace/admin-panel run build

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"
cp -R artifacts/admin-panel/dist/public/. "$OUTPUT_DIR/"

cat > "${OUTPUT_DIR}/.htaccess" <<'EOF'
<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteCond %{REQUEST_FILENAME} -f [OR]
  RewriteCond %{REQUEST_FILENAME} -d
  RewriteRule ^ - [L]
  RewriteRule ^ index.html [L]
</IfModule>
EOF

cat > "${OUTPUT_DIR}/HOSTINGER-DEPLOY.txt" <<'EOF'
3 Batti Admin Panel — static upload

Upload the contents of this folder to your Hostinger website's public web root.
The included .htaccess keeps direct links and page refreshes working for the
single-page admin. The static admin expects the API at /api on the same domain
by default, so configure the Node.js app or reverse proxy to serve the API there.

If the API is hosted on a different domain, build the panel with:
  VITE_API_URL=https://YOUR-API-DOMAIN BASE_PATH=/ bash scripts/package-admin-hostinger.sh

The API must already be running, accessible over HTTPS, and configured with a
reachable PostgreSQL database and secure SESSION_SECRET and admin bootstrap
secrets. A static admin upload does not deploy or provide the API or database.
EOF

cd "${ROOT_DIR}/generated-artifacts"
rm -f "$ARCHIVE"
zip -qr "$ARCHIVE" hostinger-admin
echo "Created ${ARCHIVE}"
