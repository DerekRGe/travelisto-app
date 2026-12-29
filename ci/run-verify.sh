#!/usr/bin/env bash
set -euo pipefail

git clone -q /input.bundle /work
cd /work/app
printf 'Verifying %s on Linux %s\n' "$(git rev-parse HEAD)" "$(uname -m)"
test "$(node --version)" = "v$(cat .nvmrc)"
npm ci
npm run check:unit
npx vitest run --project worker --shard=1/2
npx vitest run --project worker --shard=2/2
npx vitest run --project trip-db
npx playwright install chromium webkit
npm run build:artifact
printf '127.0.0.1 portal.localhost second.localhost\n::1 portal.localhost second.localhost\n' >> /etc/hosts
npm run test:smoke
find dist -type f -print0 | sort -z | xargs -0 sha256sum > dist.sha256
sha256sum --quiet -c dist.sha256
printf 'Verified %s artifact file hashes\n' "$(wc -l < dist.sha256)"
