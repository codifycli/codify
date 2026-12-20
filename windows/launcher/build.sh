#!/bin/bash
# Builds the launcher for both Windows architectures into dist/ (codify-x64.exe, codify-arm64.exe), where
# scripts/pretarball.sh picks it up. Needs Go; runs on any OS (Go cross-compiles).
set -e
cd "$(dirname "$0")"
mkdir -p dist
for arch in x64 arm64; do
  goarch=$([ "$arch" = x64 ] && echo amd64 || echo arm64)
  CGO_ENABLED=0 GOOS=windows GOARCH="$goarch" go build -trimpath -ldflags '-s -w' -o "dist/codify-$arch.exe" .
done
ls -l dist
