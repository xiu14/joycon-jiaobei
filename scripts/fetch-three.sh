#!/usr/bin/env bash
set -euo pipefail
# Puts Three.js into web/vendor/ (three.js + three.core.js; gitignored).
# Only downloads the published npm tarball with `npm pack` (no install scripts run),
# checks it against the integrity hash the registry lists, and copies two files out.
# Used locally and by CI before building the APK.
THREE_VERSION=0.187.0
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$root/web/vendor"
if [[ -f "$dest/three.js" && "$(cat "$dest/VERSION" 2>/dev/null)" == "$THREE_VERSION" ]]; then
    exit 0
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"
expected="$(npm view "three@$THREE_VERSION" dist.integrity)"
tarball="$(npm pack "three@$THREE_VERSION" --silent)"
actual="sha512-$(openssl dgst -sha512 -binary "$tarball" | base64 -w 0)"
if [[ "$actual" != "$expected" ]]; then
    echo "three@$THREE_VERSION 校验失败：$actual != $expected" >&2
    exit 1
fi
tar xzf "$tarball" package/build/three.module.js package/build/three.core.js package/LICENSE
mkdir -p "$dest"
# game.js imports ./vendor/three.js; three.module.js itself imports ./three.core.js.
cp package/build/three.module.js "$dest/three.js"
cp package/build/three.core.js "$dest/three.core.js"
cp package/LICENSE "$dest/LICENSE-three"
printf '%s\n' "$THREE_VERSION" > "$dest/VERSION"
echo "three@$THREE_VERSION → $dest"
