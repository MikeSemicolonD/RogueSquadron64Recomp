#!/usr/bin/env bash
# Runs Ubuntu's MIPS GCC or ld (the tool named by $1) in Docker, for macOS where no current MIPS GCC is packaged.
# The repo is mounted at its own path, so the absolute paths CMake passes work unchanged. The image is built on first use.
set -euo pipefail
TOOL="$1"
shift
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
IMAGE=rs64-mips:ubuntu24.04

if ! docker image inspect "$IMAGE" > /dev/null 2>&1; then
    printf 'FROM ubuntu:24.04\nRUN apt-get update && apt-get install -y --no-install-recommends gcc-mips-linux-gnu binutils-mips-linux-gnu && rm -rf /var/lib/apt/lists/*\n' \
        | docker build -t "$IMAGE" - >&2
fi

case "$PWD/" in
    "$REPO"/*) WORKDIR="$PWD" ;;
    *) WORKDIR="$REPO" ;;
esac

exec docker run --rm -v "$REPO:$REPO" -w "$WORKDIR" "$IMAGE" "$TOOL" "$@"
