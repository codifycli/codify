/** `<1s`, `42s`, `3m 05s`, `1h 03m` */
export function formatDuration(ms: number): string {
  if (ms < 1000) {
    return '<1s';
  }

  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) {
    return `${hours}h ${(minutes % 60).toString().padStart(2, '0')}m`;
  }

  return minutes > 0 ? `${minutes}m ${(seconds % 60).toString().padStart(2, '0')}s` : `${seconds}s`;
}
