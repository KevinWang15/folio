#!/usr/bin/env bash
# The desktop app's version, once it's checked to be the one both parts have:
# desktop/native/Cargo.toml and desktop/shell/package.json. With a release tag
# (desktop-v<version>) as its argument, also that the tag names it. Prints the version; fails,
# saying why, when they differ.
#
#   desktop/scripts/version.sh                  # 0.1.0
#   desktop/scripts/version.sh desktop-v0.1.0   # 0.1.0, or fails
set -euo pipefail
desktop="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

native="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$desktop/native/Cargo.toml" | head -1)"
shell="$(node -p "require(process.argv[1]).version" "$desktop/shell/package.json")"
if [[ -z "$native" || "$native" != "$shell" ]]; then
  echo "desktop/native/Cargo.toml has version '$native' and desktop/shell/package.json '$shell': they must match" >&2
  exit 1
fi
if [[ $# -gt 0 ]]; then
  tag="$1"
  if [[ ! "$tag" =~ ^desktop-v[0-9]+\.[0-9]+\.[0-9]+$ || "${tag#desktop-v}" != "$native" ]]; then
    echo "the tag $tag doesn't name version $native (desktop/native/Cargo.toml and desktop/shell/package.json)" >&2
    exit 1
  fi
fi
echo "$native"
