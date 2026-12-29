#!/bin/bash
# Uploads the installers and tarballs of .build to the releases bucket (oclif.update.s3 in package.json).
# Credentials: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (and AWS_S3_ENDPOINT, AWS_REGION for a non AWS bucket), from the
# environment or from .env.
set -e

if [ -f .env ]; then
  export $(cat .env | xargs)
fi

cd .build

# The targets scripts/pkg.ts built (PKG_TARGETS), macOS and Linux by default
TARGETS="${PKG_TARGETS:-darwin-arm64,darwin-x64,linux-x64,linux-arm64}"

if [[ ",$TARGETS," == *",darwin-"* ]]; then
  oclif upload macos
fi
oclif upload tarballs -t "$TARGETS"
