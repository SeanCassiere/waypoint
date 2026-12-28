#!/usr/bin/env bash
# Downloads the local Turso sync server that `pnpm dev:stack` and the sync tests use into .tools/,
# where they find it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
version=v0.8.3
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    target=x86_64-unknown-linux-gnu
    sha256=4475c4df29f744fb3b2fdeef622d9297bbb80698039eec57d1b3ba7e048b5e31
    ;;
  Linux-aarch64 | Linux-arm64)
    target=aarch64-unknown-linux-gnu
    sha256=4a832c5125ea9137b020843c61731644666db90c450b027f5d5cffe455c4c3fb
    ;;
  Darwin-arm64)
    target=aarch64-apple-darwin
    sha256=9990ea61d065a9f229ad81bda0156ee92081229b2ccf986c258c03e9ea705a75
    ;;
  *)
    echo "No tursodb is pinned for $(uname -sm): only Linux x64 and arm64, and macOS arm64" >&2
    exit 1
    ;;
esac
mkdir -p .tools
archive=.tools/turso_cli-$version-$target.tar.xz
curl -fL --retry 3 "https://github.com/tursodatabase/turso/releases/download/$version/turso_cli-$target.tar.xz" -o "$archive"
# Some macOS versions have shasum but no sha256sum.
if command -v sha256sum >/dev/null; then check=(sha256sum); else check=(shasum -a 256); fi
printf '%s  %s\n' "$sha256" "$archive" | "${check[@]}" -c -
tar -xJf "$archive" -C .tools
binary=.tools/turso_cli-$target/tursodb
chmod +x "$binary"
echo "Downloaded $binary. pnpm dev:stack and pnpm test find it there."
