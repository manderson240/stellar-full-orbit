// RFC 8785 JSON canonicalization. Strings and numbers use ECMAScript serialization, which is what
// the RFC specifies. Keys sort by UTF-16 code units, which is the default string comparison.

export class JcsError extends Error {
  name = 'JcsError';
}

export function canonicalize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new JcsError(`not a finite number: ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
  }
  throw new JcsError(`cannot canonicalize a ${typeof value}`);
}
