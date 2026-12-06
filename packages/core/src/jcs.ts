// SPDX-License-Identifier: Apache-2.0
/**
 * Pure RFC 8785 JSON Canonicalization Scheme (JCS)
 *
 * Implements deterministic canonical JSON serialization per RFC 8785:
 * - UTF-16 code unit lexicographical key sorting: keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
 * - ECMAScript 7.1.12.1 number serialization: -0 serialized as "0", NaN/Infinity rejected
 * - Explicit lone/unpaired surrogate code point rejection per RFC 8785 §3.2.2.2
 * - Zero whitespace
 * - 100% pure TypeScript, zero external dependencies, zero Node built-ins.
 */

import { isCallerCredentialsPort } from './policy/credentials.ts';

function validateStringSurrogates(str: string): void {
  const len = str.length;
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= len) {
        throw new TypeError(`RFC 8785: Lone high surrogate at string index ${i}`);
      }
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        throw new TypeError(`RFC 8785: Lone high surrogate at string index ${i} followed by non-low-surrogate`);
      }
      i++; // Skip the valid paired low surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError(`RFC 8785: Lone low surrogate at string index ${i}`);
    }
  }
}

function resolveToJSON(
  val: unknown,
  ancestors: Set<object>
): { value: unknown; pushed: object[] } {
  const pushed: object[] = [];
  let current = val;
  try {
    while (
      current !== null &&
      typeof current === 'object' &&
      typeof (current as { toJSON?: () => unknown }).toJSON === 'function'
    ) {
      if (ancestors.has(current)) {
        throw new TypeError('RFC 8785: Circular reference detected');
      }
      ancestors.add(current);
      pushed.push(current);
      current = (current as { toJSON: () => unknown }).toJSON();
    }
    return { value: current, pushed };
  } catch (err) {
    for (const obj of pushed) {
      ancestors.delete(obj);
    }
    throw err;
  }
}

function canonicalizeInternal(value: unknown, ancestors: Set<object>): string {
  if (value === null) {
    return 'null';
  }

  if (value === undefined) {
    return undefined as unknown as string;
  }

  const type = typeof value;

  if (type === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (type === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new TypeError(`RFC 8785: Non-finite numbers (NaN, Infinity) are forbidden: ${num}`);
    }
    // Negative zero (-0) MUST be serialized as '0' per RFC 8785 §3.2.2.3
    if (num === 0) {
      return '0';
    }
    return String(num);
  }

  if (type === 'string') {
    const str = value as string;
    validateStringSurrogates(str);
    return JSON.stringify(str);
  }

  if (type === 'object') {
    const current = value as Record<string, unknown>;

    if (ancestors.has(current)) {
      throw new TypeError('RFC 8785: Circular reference detected');
    }

    ancestors.add(current);

    try {
      if (Array.isArray(current)) {
        let out = '[';
        for (let i = 0; i < current.length; i++) {
          if (i > 0) out += ',';
          const rawItem = current[i];
          if (isCallerCredentialsPort(rawItem)) {
            out += 'null';
            continue;
          }
          const { value: item, pushed } = resolveToJSON(rawItem, ancestors);
          try {
            if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
              out += 'null';
            } else {
              out += canonicalizeInternal(item, ancestors);
            }
          } finally {
            for (const obj of pushed) {
              ancestors.delete(obj);
            }
          }
        }
        out += ']';
        return out;
      }

      const keys = Object.keys(current).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      let out = '{';
      let first = true;

      for (const key of keys) {
        validateStringSurrogates(key);
        const rawVal = current[key];
        if (isCallerCredentialsPort(rawVal)) {
          continue;
        }
        const { value: val, pushed } = resolveToJSON(rawVal, ancestors);
        try {
          if (val === undefined || typeof val === 'function' || typeof val === 'symbol') {
            continue;
          }
          if (!first) out += ',';
          first = false;
          out += JSON.stringify(key) + ':' + canonicalizeInternal(val, ancestors);
        } finally {
          for (const obj of pushed) {
            ancestors.delete(obj);
          }
        }
      }

      out += '}';
      return out;
    } finally {
      ancestors.delete(current);
    }
  }

  throw new TypeError(`RFC 8785: Unsupported data type: ${type}`);
}

/**
 * Serializes any JSON data structure into RFC 8785 Canonical JSON.
 */
export function canonicalizeJson(value: unknown): string {
  if (isCallerCredentialsPort(value)) {
    return undefined as unknown as string;
  }
  const ancestors = new Set<object>();
  const { value: resolved, pushed } = resolveToJSON(value, ancestors);
  try {
    if (resolved === undefined) {
      return undefined as unknown as string;
    }
    return canonicalizeInternal(resolved, ancestors);
  } finally {
    for (const obj of pushed) {
      ancestors.delete(obj);
    }
  }
}
