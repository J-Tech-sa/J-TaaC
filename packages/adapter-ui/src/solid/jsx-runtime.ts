// SPDX-License-Identifier: Apache-2.0
import type { Component, JSX as SolidJSX } from 'solid-js';
import hClient from 'solid-js/h';
import type { JSX as HyperJSX } from 'solid-js/h/jsx-runtime';
import { createComponent, escape, isServer, ssrElement } from 'solid-js/web';

/**
 * TypeScript JSX namespace bridging SolidJS client and SSR element types for
 * `@j-tech-sa/taac-ui/solid/jsx-runtime`.
 */
export namespace JSX {
  /** SolidJS rendered JSX element type. */
  export type Element = SolidJSX.Element;
  /** SolidJS reactive array element type. */
  export type ArrayElement = SolidJSX.ArrayElement;
  /** Class component constraint expected by TypeScript JSX checking. */
  export type ElementClass = HyperJSX.ElementClass;
  /** Props property lookup interface for class components. */
  export type ElementAttributesProperty = HyperJSX.ElementAttributesProperty;
  /** Children property mapping for JSX elements. */
  export type ElementChildrenAttribute = HyperJSX.ElementChildrenAttribute;
  /** Shared intrinsic JSX attributes (`ref`, etc.). */
  export type IntrinsicAttributes = HyperJSX.IntrinsicAttributes;
  /** Intrinsic HTML/SVG element tag map for SolidJS JSX. */
  export type IntrinsicElements = HyperJSX.IntrinsicElements;
  /** Inline style property map for SolidJS elements. */
  export type CSSProperties = HyperJSX.CSSProperties;
  /** Standard HTML element attributes for SolidJS JSX. */
  export type HTMLAttributes<T> = HyperJSX.HTMLAttributes<T>;
  /** Standard SVG element attributes for SolidJS JSX. */
  export type GSVGAttributes<T> = HyperJSX.GSVGAttributes<T>;
  /** Lowercase DOM event handler attributes for SolidJS JSX. */
  export type CustomEventHandlersLowerCase<T> = HyperJSX.CustomEventHandlersLowerCase<T>;
  /** CamelCase DOM event handler attributes for SolidJS JSX. */
  export type CustomEventHandlersCamelCase<T> = HyperJSX.CustomEventHandlersCamelCase<T>;
  /** Custom SolidJS `use:` directive registry type. */
  export type Directives = HyperJSX.Directives;
}

const $SSR_EL = Symbol('taac-ssr-el');
const ATTR_MAP: Readonly<Record<string, string>> = {
  className: 'class',
  htmlFor: 'for',
  tabIndex: 'tabindex',
  readOnly: 'readonly',
  noValidate: 'novalidate',
  colSpan: 'colspan',
  rowSpan: 'rowspan',
  inputMode: 'inputmode',
  autoComplete: 'autocomplete',
  spellCheck: 'spellcheck',
};

/** JSX fragment wrapper returning its children unchanged across SolidJS client and SSR. */
export function Fragment(props: { readonly children?: JSX.Element | HyperJSX.Element | undefined }): JSX.Element {
  return (props?.children ?? null) as JSX.Element;
}

function unwrapVal(v: unknown): unknown {
  let cur = v;
  while (typeof cur === 'function' && cur.length === 0 && !(cur as { [$SSR_EL]?: boolean })[$SSR_EL]) {
    cur = (cur as () => unknown)();
  }
  return cur;
}

function ssrNode(type: unknown, rawProps: Record<string, unknown> | null | undefined): JSX.Element {
  const thunk = (): unknown => {
    const props = rawProps ?? {};
    if (type === Fragment) return props.children;
    if (typeof type === 'function') {
      const compProps: Record<string, unknown> = {};
      const descs = Object.getOwnPropertyDescriptors(props);
      for (const k of Object.keys(descs)) {
        const d = descs[k]!;
        if (Array.isArray(d.value)) {
          const list = d.value as unknown[];
          Object.defineProperty(compProps, k, {
            get: () =>
              list.map((item) => {
                let c = item;
                while (typeof c === 'function' && (c as { [$SSR_EL]?: boolean })[$SSR_EL]) {
                  c = (c as () => unknown)();
                }
                return c;
              }),
            enumerable: true,
            configurable: true,
          });
        } else if (
          k !== 'ref' &&
          !k.startsWith('on') &&
          typeof d.value === 'function' &&
          d.value.length === 0 &&
          (d.value as { [$SSR_EL]?: boolean })[$SSR_EL] === true
        ) {
          const fn = d.value as () => unknown;
          Object.defineProperty(compProps, k, { get: () => fn(), enumerable: true, configurable: true });
        } else {
          Object.defineProperty(compProps, k, d);
        }
      }
      return createComponent(type as Component<Record<string, unknown>>, compProps);
    }
    if (typeof type === 'string') {
      const elemProps: Record<string, unknown> = {};
      let children: unknown;
      const descs = Object.getOwnPropertyDescriptors(props);
      for (const k of Object.keys(descs)) {
        if (k === 'ref' || k === 'key' || k.startsWith('on')) continue;
        const d = descs[k]!;
        const raw = d.get ? d.get.call(props) : d.value;
        if (k === 'children') {
          children = raw;
          continue;
        }
        const val = unwrapVal(raw);
        const attr = ATTR_MAP[k] ?? k;
        if (attr === 'style') {
          if (val && typeof val === 'object') {
            const st: Record<string, string | number> = {};
            for (const [sk, sv] of Object.entries(val as Record<string, unknown>)) {
              const uv = unwrapVal(sv);
              if (uv !== undefined && uv !== null && uv !== false && uv !== '') {
                st[sk.startsWith('--') ? sk : sk.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)] =
                  uv as string | number;
              }
            }
            elemProps.style = st;
          } else if (typeof val === 'string') {
            elemProps.style = val;
          }
        } else if (attr.startsWith('aria-') || attr === 'spellcheck' || attr === 'draggable') {
          if (val !== undefined && val !== null) elemProps[attr] = String(val);
        } else if (val !== undefined && val !== null && val !== false) {
          elemProps[attr] = val;
        }
      }
      if (type === 'textarea' && children === undefined && elemProps.value !== undefined) {
        children = String(elemProps.value);
        delete elemProps.value;
      }
      return ssrElement(
        type,
        elemProps,
        children !== undefined ? (escape as (v: unknown) => unknown)(children) : undefined,
        false
      );
    }
    return '';
  };
  (thunk as unknown as Record<symbol, boolean>)[$SSR_EL] = true;
  return thunk as unknown as JSX.Element;
}

function normalizeStyleObject(rawStyle: unknown): unknown {
  if (!rawStyle || typeof rawStyle !== 'object') return rawStyle;
  const out: Record<string, unknown> = {};
  for (const [sk, sv] of Object.entries(rawStyle as Record<string, unknown>)) {
    if (sv !== undefined && sv !== null && sv !== false && sv !== '') {
      const kebab = sk.startsWith('--') ? sk : sk.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      out[kebab] = sv;
    }
  }
  return out;
}

function normalizeClientElementProps(props: Record<string, unknown>): Record<string, unknown> {
  const desc = Object.getOwnPropertyDescriptor(props, 'style');
  if (!desc) return props;
  const nextProps = Object.defineProperties({}, Object.getOwnPropertyDescriptors(props)) as Record<string, unknown>;
  if (desc.get) {
    const origGet = desc.get;
    Object.defineProperty(nextProps, 'style', {
      get: () => normalizeStyleObject(origGet.call(props)),
      enumerable: true,
      configurable: true,
    });
  } else if (typeof desc.value === 'function') {
    const fn = desc.value as () => unknown;
    nextProps.style = () => normalizeStyleObject(fn());
  } else if (desc.value && typeof desc.value === 'object') {
    nextProps.style = normalizeStyleObject(desc.value);
  }
  return nextProps;
}

function normalizeClientComponentProps(props: Record<string, unknown>): Record<string, unknown> {
  const descs = Object.getOwnPropertyDescriptors(props);
  let changed = false;
  for (const k of Object.keys(descs)) {
    const d = descs[k]!;
    if (k.startsWith('on') && typeof d.value === 'function' && d.value.length === 0) {
      const fn = d.value as (...args: unknown[]) => unknown;
      descs[k] = {
        value: (arg: unknown) => fn(arg),
        enumerable: true,
        configurable: true,
        writable: true,
      };
      changed = true;
    }
  }
  return changed ? Object.defineProperties({}, descs) : props;
}

/** Isomorphic automatic JSX factory routing to SSR thunks on the server and `solid-js/h` on the client. */
export function jsx(type: unknown, props?: Record<string, unknown> | null): JSX.Element {
  if (isServer) return ssrNode(type, props);
  const raw = props ?? {};
  const clientProps =
    typeof type === 'string'
      ? normalizeClientElementProps(raw)
      : typeof type === 'function'
      ? normalizeClientComponentProps(raw)
      : raw;
  return (hClient as unknown as (t: unknown, p?: unknown) => JSX.Element)(type, clientProps);
}

/** Multi-child automatic JSX factory alias for `jsx()`. */
export const jsxs = jsx;

/** Development automatic JSX factory alias for `jsx()`. */
export const jsxDEV = jsx;

/** Classic hyperscript factory routing to SSR thunks on the server and `solid-js/h` on the client. */
export function h(type: unknown, ...rest: unknown[]): JSX.Element {
  if (!isServer) {
    const first = rest[0];
    const isPlainProps =
      first !== null &&
      typeof first === 'object' &&
      !Array.isArray(first) &&
      !(typeof Element !== 'undefined' && first instanceof Element) &&
      !('t' in (first as object));
    if (isPlainProps) {
      const normFirst =
        typeof type === 'string'
          ? normalizeClientElementProps(first as Record<string, unknown>)
          : typeof type === 'function'
          ? normalizeClientComponentProps(first as Record<string, unknown>)
          : first;
      return (hClient as unknown as (t: unknown, ...r: unknown[]) => JSX.Element)(
        type,
        normFirst,
        ...rest.slice(1)
      );
    }
    return (hClient as unknown as (t: unknown, ...r: unknown[]) => JSX.Element)(type, ...rest);
  }
  const first = rest[0];
  const hasProps =
    first !== null && typeof first === 'object' && !Array.isArray(first) && !('t' in (first as object));
  const props: Record<string, unknown> = hasProps
    ? Object.defineProperties({}, Object.getOwnPropertyDescriptors(first))
    : {};
  const childArgs = hasProps || (first == null && rest.length > 0) ? rest.slice(1) : rest;
  if (childArgs.length > 0) props.children = childArgs.length === 1 ? childArgs[0] : childArgs;
  return ssrNode(type, props);
}
/** Default export alias for the isomorphic SolidJS hyperscript factory `h()`. */
export default h;
