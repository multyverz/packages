import path from 'node:path'

export function validSegment(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value) && value !== '.' && value !== '..'
}

export function assetPath(raw: string): string | null {
  // Check before normalization so that "dir/../file" cannot silently become "file".
  if (/[\\\0:]/.test(raw) || raw.split('/').includes('..')) return null
  const normalized = path.posix.normalize(raw.replace(/^\/+/, ''))
  return normalized === '.' || normalized.endsWith('/') ? null : normalized
}
