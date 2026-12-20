# Contributing to `J-TaaC`

Thank you for contributing to **`J-TaaC`** (*`J-Tech` Tools-as-a-Core*). Every pull request must uphold the standing engineering rules in [`./AGENTS.md`](./AGENTS.md) so the SDK stays lean, deterministic, reversible, and enterprise-safe.

---

## Prerequisites & Workspace Rules

- **Node.js:** `>= 22.0.0` (uses native `node:sqlite`, `node:test`, and native TypeScript stripping)
- **Package Manager:** `pnpm >= 9.0.0` (`nodeLinker: isolated` and `blockExoticSubdeps: true` in [`./pnpm-workspace.yaml`](./pnpm-workspace.yaml))
- **Strict 5-Package Ceiling:** All published SDK code lives strictly inside the `5` packages (`packages/core`, `packages/adapter-http`, `packages/adapter-mcp`, `packages/adapter-ui`, `packages/adapter-j-agent`). Do **not** split into micro-packages or introduce runtime coupling to `J-Agent` or external design-system packages.

---

## Engineering Requirements for Every Change

1. **Zero Stubs & Mandatory `goldenTests`:**
   - Never merge placeholder handlers, empty `catch {}` blocks, or code-in-JSON strings.
   - Every `defineTool()` definition must include deterministic `goldenTests` backed by injected mock `ports` (including `computeStateHash` when `verifyUndo: true`).
2. **Thin `MIT` Engine Seams (`< 200` LOC per seam):**
   - Delegate wire plumbing (`zod`, `@standard-schema/spec`, `hono`, `@modelcontextprotocol/sdk`, `@tanstack/form-core`) behind `< 200`-LOC seams without hard-forking upstream repos, importing LLM client SDKs, or embedding agent chat memory.
3. **Permissive Non-PRC Supply Chain:**
   - Every third-party dependency must carry an approved permissive license (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, `BlueOak-1.0.0`, `CC0-1.0`, `Unlicense`), `sha512-` lockfile integrity from `https://registry.npmjs.org/`, and zero PRC-origin dependencies or endpoints.
4. **Reversibility, RBAC & PDPL Privacy:**
   - Mutating tools must implement `dryRun`, `execute`, and `undo` (or declare `irreversibleReason`), enforce `admin > team > user > auditor`, and tag sensitive fields with `pii()` under **Saudi PDPL Article 29** so `0.0 B` raw PII leaks to AI/MCP/UDS/SQLite WAL logs; use `100%` synthetic test fixtures in all tests and examples.
5. **Model-Agnostic Context Budgets & Browser Boundary:**
   - Keep compact tool catalog summaries `<= 15` tokens/tool and on-demand schema hydration `<= 850` tokens.
   - Declare side effects via typed `ports` (`0` global DB/`process.env` singletons).
   - Keep `@j-tech-sa/taac`, `@j-tech-sa/taac-http/client` (`@j-tech-sa/taac-http` client exports), and `@j-tech-sa/taac-ui` `100%` browser-bundler-safe (`0` `node:*` imports).
6. **UI, Accessibility & Brand Discipline:**
   - Always write `J-Tech`, `J-TaaC`, `J-Decision`, `J-Sigma`, `J-Airlock`, `J-Agent`, `J-Star`, and `J-Cyber` in **English Latin letters** across all languages per [`./TRADEMARKS.md`](./TRADEMARKS.md).
   - Keep `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`) brand-neutral by default, inherit `--jt-*` / `--jd-*` CSS variables with zero package coupling, maintain `1:1` React/Solid parity, forbid keyboard-shortcut badges and global `keydown` shortcut listeners, enforce a single primary CTA per step, and use plain outcome-first UI copy.
7. **Behavioral Testing:**
   - Write real behavioral unit and integration tests using `node:test` and `node:assert/strict` (primitive/boolean DOM assertions for Happy-DOM UI tests). Do **not** add `fs.readFileSync` source-string grepping tests.
8. **Publishable Hygiene:**
   - Never commit secrets, machine-local workstation paths, or internal notes inside `README.md`, `packages/*/README.md`, or `packages/*/src/**`.

---

## Mandatory Sequential Verification Before Opening a PR

Run every check **sequentially (one at a time)** across macOS, Linux, and Windows before committing:

```bash
# 1. Supply-chain, permissive license, Non-PRC, Brand & publish hygiene gates
pnpm verify:gates

# 2. Strict TypeScript check & full workspace build
pnpm typecheck
pnpm build

# 3. Pack clean dist-only release tarballs into .tarballs/
pnpm pack:release

# 4. Run all workspace package & example tests sequentially
pnpm --workspace-concurrency=1 -r test

# 5. Run benchmark test suites & CPU release gates
node --test --test-concurrency=1 'benchmarks/test/**/*.test.ts'
node benchmarks/run-cpu-gates.ts
```

> **Optional Linux Memory-Cap Tip:** On Linux workstations with `systemd`, you may wrap any heavy check above with `systemd-run --user --scope -p MemoryMax=2G -p MemorySwapMax=0 <command>` to enforce a `2 GB` per-command RAM ceiling.

`J-TaaC` is licensed under the **`Apache-2.0`** License ([`./LICENSE`](./LICENSE) · [`./NOTICE`](./NOTICE)). Publishable workspace packages under `packages/*` declare `"publishConfig": { "access": "public" }` and enforce a `pnpm`-only `npm_execpath` check in `"prepublishOnly"` (so `workspace:*` specifiers resolve before `pnpm build && pnpm typecheck`), while the root workspace manifest and `examples/*` remain `"private": true`.
