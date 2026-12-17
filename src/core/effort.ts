import type { Config } from './config.ts';

export interface FileSize {
  path: string;
  additions: number;
  deletions: number;
}

// Counts straight from GitHub. `files` is capped at 100 entries, so the totals are kept separately.

export interface PrSize {
  additions: number;
  deletions: number;
  files: FileSize[];
}

export type EffortBucket = 'XS' | 'S' | 'M' | 'L' | 'XL';

export interface Effort {
  bucket: EffortBucket;
  minutes: number;
  lines: number;
  files: number;
}

// `*` stays inside one path segment, `**` crosses segments, and a pattern with no slash matches
// the file name anywhere.

function globToRegExp(glob: string): RegExp {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*$/, '\u0001')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(glob.includes('/') ? `^${body}$` : `(?:^|/)${body}$`);
}

export function isIgnoredPath(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}

const BUCKETS: [number, EffortBucket][] = [[5, 'XS'], [15, 'S'], [30, 'M'], [60, 'L']];

// Lines and files in ignored paths, such as lockfiles and snapshots, cost nothing. Each remaining
// file adds a little for switching context. Minutes round up to the next 5, so the number doesn't
// pretend to be precise.

export function estimateEffort(size: PrSize, config: Config): Effort {
  const ignored = size.files.filter((file) => isIgnoredPath(file.path, config.effort.ignorePaths));
  const ignoredLines = ignored.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  const lines = Math.max(0, size.additions + size.deletions - ignoredLines);
  const files = Math.max(0, Math.max(size.files.length, 0) - ignored.length);
  const raw = 3 + files * 0.5 + (lines / 100) * config.effort.minutesPer100Lines;
  const minutes = Math.max(5, Math.ceil(raw / 5) * 5);
  const bucket = BUCKETS.find(([limit]) => minutes <= limit)?.[1] ?? 'XL';
  return { bucket, minutes, lines, files };
}
