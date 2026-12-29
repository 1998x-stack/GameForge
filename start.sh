#!/bin/sh
set -eu
cd "$(dirname "$0")"

# Preserve a production build instead of mixing webpack caches or deleting
# the caller's .next directory when this script is run from another folder.
if [ -f .next/BUILD_ID ]; then
  backup=$(mktemp -d "${TMPDIR:-/tmp}/gameforge-build.XXXXXX")
  mv .next "$backup/.next"
  printf 'Previous production build saved in %s/.next\n' "$backup"
fi
exec npm run dev -- -H 127.0.0.1 "$@"
