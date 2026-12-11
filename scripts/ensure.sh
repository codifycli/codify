if command -v codify >/dev/null 2>&1; then
  echo "Codify is already installed, skipping."
elif command -v curl >/dev/null 2>&1; then
  curl -fsSL https://releases.codifycli.com/install.sh | bash
else
  # Ubuntu Desktop ships wget but not curl
  wget -qO- https://releases.codifycli.com/install.sh | bash
fi
