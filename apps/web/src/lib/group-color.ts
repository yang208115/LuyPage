const GROUP_COLORS = [
  '#3b82f6', // Cobalt Blue
  '#10b981', // Emerald
  '#f59e0b', // Amber
  '#8b5cf6', // Violet
  '#ec4899', // Rose
  '#06b6d4', // Cyan
  '#f97316', // Orange
  '#14b8a6', // Teal
] as const;

export function groupAccentColor(seed: string): string {
  if (seed === 'ungrouped') return '#94a3b8';
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return GROUP_COLORS[Math.abs(hash) % GROUP_COLORS.length]!;
}
