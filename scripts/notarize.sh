#!/bin/bash
# Notarizes and staples the macOS installers in .build/dist/macos.
#
# Credentials: an App Store Connect API key when APPLE_NOTARY_KEY_FILE, APPLE_NOTARY_KEY_ID and APPLE_NOTARY_ISSUER_ID
# are set (the Release workflow), otherwise the "notary-tool" keychain profile (see README.md).
set -e

if [ -n "$APPLE_NOTARY_KEY_FILE" ]; then
  CREDENTIALS=(--key "$APPLE_NOTARY_KEY_FILE" --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER_ID")
else
  CREDENTIALS=(--keychain-profile "notary-tool")
fi

shopt -s nullglob
files=(./.build/dist/macos/*.pkg)
if [ ${#files[@]} -eq 0 ]; then
  echo "notarize.sh: no .pkg files in ./.build/dist/macos (run npm run pkg first)" >&2
  exit 1
fi

for filename in "${files[@]}"; do
  echo "Uploading and notarizing $filename with Apple... (5-10 minutes)"
  RESULT=$(xcrun notarytool submit "$filename" "${CREDENTIALS[@]}" --wait -f json)

  echo "Notary tool submit completed with result:"
  echo "$RESULT"

  SUBMISSION_ID=$(jq -r '.id' <<< "$RESULT")
  STATUS=$(jq -r '.status' <<< "$RESULT")
  xcrun notarytool log "$SUBMISSION_ID" "${CREDENTIALS[@]}"

  if [ "$STATUS" != "Accepted" ]; then
    echo "notarize.sh: $filename was not accepted (status: $STATUS). See the log above." >&2
    exit 1
  fi

  echo "Stapling notary to $filename"
  xcrun stapler staple "$filename"
  echo "Done stapling"
done
