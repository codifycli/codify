#!/bin/bash
# Adds the Codify apt repository (releases.codifycli.com/apt) and installs Codify, on Debian, Ubuntu and the
# distributions based on them:
#
#   wget -qO- https://releases.codifycli.com/apt/setup.sh | sudo bash
#   curl -fsSL https://releases.codifycli.com/apt/setup.sh | sudo bash
#
# The same steps as the manual instructions (codifycli.com/docs/installation): the signing key in
# /etc/apt/keyrings/codify.gpg, the source in /etc/apt/sources.list.d/codify.list, then apt installs the codify package.
# Running it again is safe. The Release workflow uploads this file to apt/setup.sh with every stable release.

# Everything is in a function that runs on the last line, so a download cut short runs nothing
main() {
  set -euo pipefail

  local key_url='https://releases.codifycli.com/apt/codify.gpg'
  local keyring='/etc/apt/keyrings/codify.gpg'
  local source_file='/etc/apt/sources.list.d/codify.list'
  local source_line="deb [signed-by=${keyring}] https://releases.codifycli.com/apt stable main"

  if [ "$(id -u)" -ne 0 ]; then
    echo 'Run this as root: wget -qO- https://releases.codifycli.com/apt/setup.sh | sudo bash' >&2
    exit 1
  fi

  if ! command -v apt-get > /dev/null; then
    echo 'apt-get was not found. The Codify apt repository is for Debian, Ubuntu and the distributions based on them.' >&2
    echo 'Other ways to install Codify: https://codifycli.com/docs/installation' >&2
    exit 1
  fi

  local key
  key="$(mktemp)"
  # The path is put in now: the trap runs after main returns, when its locals are gone
  trap "rm -f '$key'" EXIT

  echo "Downloading the Codify signing key"
  if command -v curl > /dev/null; then
    curl -fsSL "$key_url" -o "$key"
  elif command -v wget > /dev/null; then
    wget -qO "$key" "$key_url"
  else
    echo 'Neither curl nor wget is installed. Install one of them (sudo apt install wget) and run this again.' >&2
    exit 1
  fi

  install -d -m 0755 /etc/apt/keyrings
  install -m 0644 "$key" "$keyring"
  echo "$source_line" > "$source_file"
  chmod 0644 "$source_file"
  echo "Added the Codify apt repository ($source_file)"

  # Only the Codify source: another repository that fails to update shouldn't stop the install
  apt-get update -o Dir::Etc::sourcelist="$source_file" -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0
  apt-get install -y codify

  if [ -e /usr/local/bin/codify ]; then
    echo
    echo 'Note: a copy of Codify from the install script is in /usr/local/bin, which comes first on the PATH, so it'
    echo 'still runs instead of the apt package. Remove it with:'
    echo '  sudo /bin/bash -c "$(curl -fsSL https://releases.codifycli.com/uninstall.sh)"'
  fi

  echo
  echo "Codify is installed: run codify to get started. Update it with: sudo apt update && sudo apt install codify"
}

main "$@"
