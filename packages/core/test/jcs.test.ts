/**
 * Unit Tests for Pure RFC 8785 JSON Canonicalization Scheme (JCS)
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeJson } from '../src/jcs.ts';

describe('RFC 8785 JSON Canonicalization Scheme', () => {
  describe('Primitives and Literals', () => {
    test('serializes null, true, and false', () => {
      assert.equal(canonicalizeJson(null), 'null');
      assert.equal(canonicalizeJson(true), 'true');
      assert.equal(canonicalizeJson(false), 'false');
    });

    test('handles undefined at top-level', () => {
      assert.equal(canonicalizeJson(undefined), undefined);
    });
  });

  describe('Number Serialization (ECMAScript 7.1.12.1)', () => {
    test('serializes integer and float numbers without whitespace', () => {
      assert.equal(canonicalizeJson(0), '0');
      assert.equal(canonicalizeJson(42), '42');
      assert.equal(canonicalizeJson(-42), '-42');
      assert.equal(canonicalizeJson(3.14159), '3.14159');
      assert.equal(canonicalizeJson(0.002), '0.002');
    });

    test('serializes negative zero (-0) as "0"', () => {
      assert.equal(canonicalizeJson(-0), '0');
      assert.equal(canonicalizeJson({ num: -0 }), '{"num":0}');
      assert.equal(canonicalizeJson([-0, 0, 1]), '[0,0,1]');
    });

    test('serializes exponential format with explicit sign', () => {
      assert.equal(canonicalizeJson(1e30), '1e+30');
      assert.equal(canonicalizeJson(1e-7), '1e-7');
    });

    test('rejects NaN, Infinity, and -Infinity', () => {
      assert.throws(() => canonicalizeJson(NaN), TypeError);
      assert.throws(() => canonicalizeJson(Infinity), TypeError);
      assert.throws(() => canonicalizeJson(-Infinity), TypeError);
      assert.throws(() => canonicalizeJson({ val: NaN }), TypeError);
      assert.throws(() => canonicalizeJson([Infinity]), TypeError);
    });
  });

  describe('String Serialization and Surrogate Handling (RFC 8785 §3.2.2.2)', () => {
    test('escapes control characters, double quotes, and backslashes', () => {
      assert.equal(canonicalizeJson('quote: " and backslash: \\'), '"quote: \\" and backslash: \\\\"');
      assert.equal(canonicalizeJson('newline\n and tab\t and cr\r'), '"newline\\n and tab\\t and cr\\r"');
      assert.equal(canonicalizeJson('\x00\x08\x0c\x1f'), '"\\u0000\\b\\f\\u001f"');
    });

    test('does NOT escape forward slashes', () => {
      assert.equal(canonicalizeJson('/a/b/c'), '"/a/b/c"');
      assert.equal(canonicalizeJson({ url: 'https://j-tech.sa/api' }), '{"url":"https://j-tech.sa/api"}');
    });

    test('preserves unescaped UTF-8 code points for Unicode and Arabic', () => {
      assert.equal(canonicalizeJson('J-Tech في المملكة العربية السعودية'), '"J-Tech في المملكة العربية السعودية"');
      assert.equal(canonicalizeJson('€ $ ¥ £'), '"€ $ ¥ £"');
    });

    test('preserves valid UTF-16 surrogate pairs (emojis)', () => {
      assert.equal(canonicalizeJson('🎉 🚀 🇸🇦'), '"🎉 🚀 🇸🇦"');
    });

    test('rejects lone high surrogates', () => {
      assert.throws(() => canonicalizeJson('\ud800'), TypeError);
      assert.throws(() => canonicalizeJson('prefix\ud800suffix'), TypeError);
      assert.throws(() => canonicalizeJson({ key: '\ud83d' }), TypeError);
    });

    test('rejects lone low surrogates', () => {
      assert.throws(() => canonicalizeJson('\udc00'), TypeError);
      assert.throws(() => canonicalizeJson('prefix\udc00suffix'), TypeError);
      assert.throws(() => canonicalizeJson(['\ude00']), TypeError);
    });
  });

  describe('Object Key Sorting (UTF-16 Code Unit Order)', () => {
    test('sorts keys lexicographically by UTF-16 code units', () => {
      const input = {
        b: 2,
        a: 1,
        c: 3,
      };
      assert.equal(canonicalizeJson(input), '{"a":1,"b":2,"c":3}');
    });

    test('sorts numeric string keys lexicographically (10 before 2)', () => {
      const input = {
        '2': 'two',
        '10': 'ten',
        '1': 'one',
      };
      // '1' (0x31) < '10' (0x31, 0x30) < '2' (0x32)
      assert.equal(canonicalizeJson(input), '{"1":"one","10":"ten","2":"two"}');
    });

    test('sorts Unicode keys strictly by UTF-16 code units', () => {
      const input = {
        '\u00e9': 'e-acute', // 0x00E9
        'e': 'latin-e',      // 0x0065
        'a': 'latin-a',      // 0x0061
      };
      // 'a' < 'e' < '\u00e9'
      assert.equal(canonicalizeJson(input), '{"a":"latin-a","e":"latin-e","\u00e9":"e-acute"}');
    });

    test('omits undefined, function, and symbol properties in objects', () => {
      const input = {
        valid: 'yes',
        undef: undefined,
        fn: () => 42,
        sym: Symbol('test'),
      };
      assert.equal(canonicalizeJson(input), '{"valid":"yes"}');
    });
  });

  describe('Array Serialization', () => {
    test('serializes empty and populated arrays', () => {
      assert.equal(canonicalizeJson([]), '[]');
      assert.equal(canonicalizeJson([1, 2, 3]), '[1,2,3]');
      assert.equal(canonicalizeJson(['b', 'a']), '["b","a"]');
    });

    test('serializes undefined, function, and symbol array items as null', () => {
      const input = [1, undefined, () => {}, Symbol('x'), 2];
      assert.equal(canonicalizeJson(input), '[1,null,null,null,2]');
    });
  });

  describe('RFC 8785 Appendix A Test Vectors', () => {
    test('conforms to RFC 8785 Appendix A test vector', () => {
      const input = {
        numbers: [333333333.3333333, 1e30, 4.5, 2e-3, -0, ' \u0060 '],
        string: "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"/",
        literals: [null, true, false],
      };
      const expected =
        '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,0," ` "],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}';
      assert.equal(canonicalizeJson(input), expected);
    });
  });

  describe('Complex Structures, toJSON, and Cycles', () => {
    test('supports toJSON methods (e.g. Date)', () => {
      const date = new Date('2026-11-07T12:00:00.000Z');
      assert.equal(canonicalizeJson({ timestamp: date }), '{"timestamp":"2026-11-07T12:00:00.000Z"}');
    });

    test('supports shared non-cyclic references (DAG)', () => {
      const shared = { name: 'J-Tech' };
      const root = { first: shared, second: shared };
      assert.equal(canonicalizeJson(root), '{"first":{"name":"J-Tech"},"second":{"name":"J-Tech"}}');
    });

    test('detects circular references and throws TypeError', () => {
      const cyclic: Record<string, unknown> = { a: 1 };
      cyclic.self = cyclic;
      assert.throws(() => canonicalizeJson(cyclic), TypeError);

      const cyclicArr: unknown[] = [1];
      cyclicArr.push(cyclicArr);
      assert.throws(() => canonicalizeJson(cyclicArr), TypeError);
    });

    test('omits object properties when toJSON() resolves to undefined', () => {
      assert.equal(canonicalizeJson({ a: { toJSON: () => undefined }, b: 1 }), '{"b":1}');
      assert.equal(canonicalizeJson({ a: 1, b: { toJSON: () => () => {} } }), '{"a":1}');
      assert.equal(canonicalizeJson({ a: 1, b: { toJSON: () => Symbol('sym') } }), '{"a":1}');
    });

    test('serializes array items as null when toJSON() resolves to undefined', () => {
      assert.equal(canonicalizeJson([{ toJSON: () => undefined }]), '[null]');
      assert.equal(canonicalizeJson([1, { toJSON: () => undefined }, 3]), '[1,null,3]');
      assert.equal(canonicalizeJson([1, { toJSON: () => () => {} }, 3]), '[1,null,3]');
    });

    test('detects self-referential or circular toJSON() and throws TypeError without stack overflow', () => {
      const rogue = { name: 'rogue', toJSON() { return this; } };
      assert.throws(
        () => canonicalizeJson(rogue),
        (err: unknown) => {
          assert.ok(err instanceof TypeError);
          assert.match((err as Error).message, /Circular reference detected/);
          return true;
        }
      );

      const cyclicA: any = { toJSON() { return cyclicB; } };
      const cyclicB: any = { toJSON() { return cyclicA; } };
      assert.throws(() => canonicalizeJson(cyclicA), TypeError);

      const nestedCycle: any = { toJSON() { return { child: nestedCycle }; } };
      assert.throws(() => canonicalizeJson(nestedCycle), TypeError);
    });
  });
});

