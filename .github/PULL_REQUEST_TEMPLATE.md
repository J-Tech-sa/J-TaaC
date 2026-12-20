> **Security Notice:** Do **NOT** open a public pull request or issue for an unpatched security vulnerability. Report suspected vulnerabilities privately through [GitHub Security Advisories](https://github.com/J-Tech-sa/J-TaaC/security/advisories/new) as documented in [`SECURITY.md`](../SECURITY.md).

## Summary

<!-- Briefly describe the problem solved, the behavioral change, and affected packages. -->

## Related Issue

<!-- Fixes #... -->

## Pre-Merge Checklist

- [ ] `pnpm verify:gates` passes (`0` license, supply-chain, brand, or hygiene violations)
- [ ] `pnpm build` and `pnpm typecheck` succeed cleanly across all workspaces
- [ ] `pnpm --workspace-concurrency=1 -r test` passes with zero skipped or stubbed assertions
- [ ] Every new or updated `defineTool()` includes deterministic in-memory `goldenTests` (and `verifyUndo: true` with `computeStateHash` for reversible mutations)
- [ ] **Saudi PDPL Article 29:** `0.0 B` raw PII leaked into prompts, HTTP/MCP/UDS frames, error messages, telemetry, or SQLite WAL logs; tests and fixtures use synthetic data only
- [ ] **Browser-Safe Client Boundaries:** `@j-tech-sa/taac`, `@j-tech-sa/taac-http/client`, and `@j-tech-sa/taac-ui` root contain zero `node:*` imports, and `@j-tech-sa/taac-ui` root remains strictly framework-neutral (React/Solid isolated to `/react` and `/solid`)
- [ ] **Brand Spelling:** `J-Tech`, `J-TaaC`, `J-Decision`, `J-Sigma`, `J-Airlock`, `J-Agent`, `J-Star`, and `J-Cyber` are written consistently in English Latin letters across code, copy, and docs per [`TRADEMARKS.md`](../TRADEMARKS.md)
- [ ] New or updated behavior is covered by real behavioral tests in `node:test`
