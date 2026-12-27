// Reads what GitHub answers. A member that is missing or of another type gives an empty value, so
// one odd member does not cost the whole answer.

// The texts go to a model, which pays for each character it reads.
const TEXT_CHARACTERS_LIMIT = 20_000;
// An answer can hold 100 patches.
export const PATCH_CHARACTERS_LIMIT = 8_000;
const CUT_MARK = '\n[cut]';

const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const HALF_CHARACTER_AT_END = /[\ud800-\udbff]$/;

/** A member of the object itself, never one it inherits, such as `constructor`. */
export function ownMember(source: unknown, name: string): unknown {
  if (typeof source !== 'object' || source === null) return undefined;
  if (!Object.hasOwn(source, name)) return undefined;
  return (source as Record<string, unknown>)[name];
}

export function textField(source: unknown, name: string, limit = TEXT_CHARACTERS_LIMIT): string {
  const value = ownMember(source, name);
  if (typeof value !== 'string') return '';
  if (value.length <= limit) return value;
  return value.slice(0, limit).replace(HALF_CHARACTER_AT_END, '') + CUT_MARK;
}

export function numberField(source: unknown, name: string): number {
  const value = ownMember(source, name);
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function booleanField(source: unknown, name: string): boolean {
  return ownMember(source, name) === true;
}

export function dateField(source: unknown, name: string): string {
  const value = ownMember(source, name);
  return typeof value === 'string' && DATE.test(value) ? value : '';
}

export function listField(source: unknown, name: string): unknown[] {
  const value = ownMember(source, name);
  return Array.isArray(value) ? value : [];
}
