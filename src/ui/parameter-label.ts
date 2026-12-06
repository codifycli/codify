/**
 * Words written in a fixed case wherever they appear in a label (ex: sshKeyPath => SSH key path). Keys are lowercase.
 */
const FIXED_CASE_WORDS: Record<string, string> = Object.fromEntries([
  'API', 'ARN', 'AWS', 'CA', 'CLI', 'CPU', 'CSV', 'DNS', 'GPG', 'GPU', 'GUI', 'HTTP', 'HTTPS', 'ID', 'IDE', 'IDs', 'IP', 'JDK',
  'JSON', 'JVM', 'MCP', 'npm', 'NAT', 'OS', 'PGP', 'PID', 'RAM', 'SDK', 'SDKs', 'SHA', 'SSH', 'SSL', 'SSRF', 'TLS', 'TTL', 'UI',
  'URI', 'URL', 'URLs', 'UUID', 'VCS', 'VM', 'VPN', 'XML', 'YAML', 'macOS', 'iOS', 'GitHub', 'GitLab', 'Git',
].map((word) => [word.toLowerCase(), word]));

/** Abbreviations replaced by words */
const EXPANDED_WORDS: Record<string, string> = { cwd: 'working directory', dir: 'directory', dirs: 'directories' };

/** Units at the end of a name are shown in parentheses (ex: backoffMs => Backoff (ms)) */
const UNITS = new Set(['kb', 'kbps', 'mb', 'ms', 's', 'sec', 'seconds', 'secs']);

/**
 * A readable label for a parameter: the schema's title when it has one, otherwise the name split into words.
 * Ex: nodeVersions => Node versions, sshKeyPath => SSH key path, skip_existing => Skip existing.
 */
export function parameterLabel(name: number | string, title?: unknown): string {
  if (typeof title === 'string' && title.trim()) {
    return title.trim();
  }

  if (typeof name === 'number') {
    return `#${name + 1}`;
  }

  const words = name
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_\-.]+/)
    .filter(Boolean);

  if (words.length === 0) {
    return name;
  }

  const last = words.at(-1)!.toLowerCase();
  const unit = words.length > 1 && UNITS.has(last) ? last : undefined;
  if (unit) {
    words.pop();
  }

  const label = words
    .flatMap((word) => EXPANDED_WORDS[word.toLowerCase()]?.split(' ') ?? [word])
    .map((word, idx) => {
      const fixed = FIXED_CASE_WORDS[word.toLowerCase()];
      if (fixed) {
        return fixed;
      }

      // Words that are all capitals in the name (ex: TTY) stay that way
      if (word.length > 1 && word === word.toUpperCase() && /[A-Z]/.test(word)) {
        return word;
      }

      const lower = word.toLowerCase();
      return idx === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(' ');

  return unit ? `${label} (${unit})` : label;
}
