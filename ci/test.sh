#!/usr/bin/env sh
# The checks and tests on every supported Node.js version, each in a throwaway
# container with no network. Needs Docker; nothing is installed on the host.
set -eu
for image in node:20.20.2-bookworm-slim node:22.23.4-bookworm-slim node:24.22.1-bookworm-slim; do
  echo "== $image"
  docker run --rm --network none -u "$(id -u)" -v "$PWD":/w:ro -w /w "$image" \
    sh -c 'node --version && node scripts/check.mjs && node --test --test-reporter=tap test/*.test.mjs' > ci-test.log 2>&1 || { cat ci-test.log; exit 1; }
  grep -E '^# (tests|pass|fail)' ci-test.log
done
rm -f ci-test.log
# What npm would publish: only src/ and the top-level documents.
docker run --rm --network none -u "$(id -u)" -e npm_config_cache=/tmp/npm -v "$PWD":/w:ro -w /w node:24.22.1-bookworm-slim \
  npm pack --dry-run --json 2>/dev/null | node -e '
    const files = JSON.parse(require("fs").readFileSync(0, "utf8"))[0].files.map(f => f.path);
    const extra = files.filter(f => !/^(src\/.*\.js|README\.md|LICENSE|NOTICE|CHANGELOG\.md|package\.json)$/.test(f));
    console.log(`npm pack: ${files.length} files`);
    if (extra.length) { console.error("unexpected files in the package:", extra); process.exit(1); }'
