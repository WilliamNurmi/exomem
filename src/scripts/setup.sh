#!/usr/bin/env bash

set -euo pipefail

# exomem project initialiser
# --------------------------------
# Usage:
#   ./src/scripts/setup.sh
#
# Performs one-time local setup:
#   1. Creates the project DB + extensions (delegates to setup-db.sh).
#   2. Installs Node dependencies via pnpm.

if [[ $# -ne 0 ]]; then
  echo "Usage: $0 (no arguments expected)" >&2
  exit 1
fi

# Resolve paths
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

echo "🛠  Setting up PostgreSQL role & database..."
"${SCRIPT_DIR}/setup-db.sh"

echo "📦  Installing Node dependencies with pnpm..."
cd "${REPO_ROOT}"
corepack pnpm install

echo "🔧 Generating Prisma client..."
corepack pnpm prisma generate

echo "🗃  Running database migrations..."
corepack pnpm prisma migrate deploy

# Optional: Seed the database with initial data (if a seed script exists)
if [ -f prisma/seed.ts ] || [ -f prisma/seed.js ]; then
  echo "🌱  Seeding the database..."
  corepack pnpm prisma db seed
fi


echo "✅  Initialisation complete."
