#!/usr/bin/env bash
#
# Build honamweb for a Vercel project that is NOT connected to this Git repository.
#
# A connected project needs none of this: Vercel checks the repository out and
# runs `node web/scripts/build.mjs` (see vercel.json). When the Vercel GitHub App
# has no access to the repository, the project is deployed from a one-file
# source instead, whose build command clones the public repository and hands
# over to this script:
#
#   git clone --depth 1 https://github.com/duynt78/honamweb.git src \
#     && bash src/web/scripts/vercel-standalone.sh
#
# The script builds inside the clone and moves the result to
# <deployment root>/.vercel/output, where Vercel's Build Output API expects it.
# "Redeploy" in Vercel therefore rebuilds from the newest commit on main.
#
set -euo pipefail

dest="${1:-$PWD}"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [ "$repo" = "$dest" ]; then
  echo "[honamweb] this script is for builds that run outside the repository; use: node web/scripts/build.mjs" >&2
  exit 1
fi

cd "$repo"
echo "[honamweb] standalone build of $(git rev-parse --short HEAD 2>/dev/null || echo 'unknown commit') with node $(node -v)"
npm ci --ignore-scripts --no-audit --no-fund
node web/scripts/build.mjs

mkdir -p "$dest/.vercel"
rm -rf "$dest/.vercel/output"
mv "$repo/.vercel/output" "$dest/.vercel/output"
echo "[honamweb] build output moved to $dest/.vercel/output"
