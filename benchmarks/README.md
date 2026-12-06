# `J-TaaC` Benchmarks & Reproducibility Guide

This directory contains reproducible CPU release-gate harnesses, the 50-tool World SDK Shootout, behavioral benchmark verification suites, and recorded live local `12B` and paired full-stack benchmark artifacts.

---

## 1. Reproducing CPU Benchmarks & Test Suites

Run every command from the repository root (`Node.js >= 22.0.0`, `pnpm >= 9.0.0`):

```bash
# 1. Reproducible CPU release gates (GATE-6.1..6.7, GATE-6.11..6.12; verifies recorded live 12B summary artifacts if present)
node benchmarks/run-cpu-gates.ts

# 2. 50-tool World SDK Shootout + TAU-01..TAU-05 stateful safety gauntlet
node benchmarks/world-sdk-shootout/index.ts

# 3. Complete benchmark verification suite (9 suites)
node --test --test-concurrency=1 'benchmarks/test/*.test.ts'
```

- Pass `--write-scorecard` to `benchmarks/run-cpu-gates.ts` or `--write-report` to `benchmarks/world-sdk-shootout/index.ts` to write generated Markdown reports under `benchmarks/results/`.
- **Optional Historical CSS-Token Sibling Skipping:** `benchmarks/test/combined-design-taac-offline.test.ts` checks optional offline CSS-token host tarball compatibility only when archived sibling tarballs are explicitly mounted (`J_DESIGN_TARBALLS_DIR`). When running in a standalone `J-TaaC` checkout without those optional tarballs, that test cleanly reports a skip (`t.skip(...)`) rather than failing.

---

## 2. Recorded Empirical Artifacts

| Artifact | Scope & Contents | Integrity Check |
| :--- | :--- | :--- |
| [`results/stage2-live-12b-summary.json`](./results/stage2-live-12b-summary.json) | Live local **`B1: J-Star 12B`** (`google/gemma-4-12b-it` `Q4_0` QAT over Mode `0660` UDS, `0.0 B` WAN egress, `$0.00` COGS): `GATE-6.8` (`BLD-01..07` builder mode), `GATE-6.9` (`20` unseen NL prompts + `TAU-01..05`), and `GATE-6.10` (`50`-tool `10`-turn UDS + `51` golden-test workflow fixtures + Clean Eject), backed by `results/stage2-live-12b-runs.jsonl` and `results/transcripts/stage2-live-12b-report.md`. | Verified via SHA-256 in `benchmarks/run-cpu-gates.ts` and `benchmarks/test/live-12b-stage2-results.test.ts` |
| [`results/g9-goal3-paired-benchmarks/g9-goal3-summary.json`](./results/g9-goal3-paired-benchmarks/g9-goal3-summary.json) | Frozen `v0.3.0` historical paired full-stack receipt (`N = 4` prompts `FS-01..FS-04`, `16` total paired runs, evaluating `@j-tech/taac*` `v0.3.0` alongside archived `v0.2.0` UI styling tokens): cloud `gemini-3-flash-preview` (recorded as `gemini-3.8-flash` / fallback `gemini-3-flash-preview`) and offline local `J-Agent B1: 12B`, backed by `g9-goal3-runs.jsonl` and `.sha256` digests. | Verified via `g9-goal3-summary.json.sha256` and `g9-goal3-runs.jsonl.sha256` |

---

## 3. Methodology & Transparency Disclosures

1. **Heuristic CPU Token Estimates vs. Real Tokenizers:**
   - The CPU-only `world-sdk-shootout` and CPU gate harnesses report token counts using `estimateTokenCount()` (`~chars/4 est.`) so results remain deterministic without booting a GPU model server.
   - Live local `12B` evaluations (`stage2-live-12b-summary.json`) report actual `llama.cpp` tokenizer prompt/completion/cache counts, and the paired full-stack runs (`g9-goal3-summary.json`) report API/runtime-measured prompt and output token counts.
2. **Out-of-the-Box SDK Defaults in Head-to-Head Comparisons:**
   - In `benchmarks/world-sdk-shootout/index.ts` and `TAU-01..05`, comparison arms (`Hono` + `@hono/zod-openapi`, `@modelcontextprotocol/sdk`, Manual Zod v4 JSON Schema, and DIY multi-surface glue) run with their **out-of-the-box defaults and zero custom middleware**. Teams can layer custom RBAC, PII scrubbing, optimistic locking, and undo tables onto any HTTP/MCP framework manually; the shootout measures what each SDK enforces by default out of the box.
3. **Intentional Safety Overhead Tradeoff:**
   - `J-TaaC` trades a longer cold boot (`38.52 ms` executing `51` live `goldenTests` and opening SQLite WAL vs. `2.017–11.66 ms` unverified SDK boot) and slightly higher warm HTTP dispatch latency (`0.1454 ms` p50 / `0.203 ms` p95 vs. `0.0412–0.0583 ms` p50 on bare routers) in exchange for built-in schema validation, RBAC enforcement, HMAC approval token verification, and `pii_ref` vault scrubbing.
4. **Live `12B` Cache Carry-Over Note (`GATE-6.10`):**
   - In the recorded `stage2-live-12b-summary.json` `GATE-6.10` run, `751` warm cached tokens carried into Turn 1 of `Arm B2` from `Arm B1` (`13,509` total prompt tokens vs. `3,058` new prefill tokens). Inter-arm `eraseSlotCache()` isolation was added subsequently in the benchmark runner.
5. **Paired Full-Stack Sample Size & Tradeoffs (`N = 4`, `16` Runs):**
   - Paired full-stack results in `g9-goal3-summary.json` reflect a small `N = 4` scenario sample (`FS-01..FS-04`).
   - Treatment lifted `Pass (<= 1 repair)` from `1/4 -> 3/4` on Gemini (`98.96%` mean rubric, `-38.24%` wall time) and `0/4 -> 3/4` on local `12B` (`0.0 B` WAN / `$0.00` COGS), with `Turn-1 Pass@1` before repair at `1/4 (25.00%)` (`FS-03`) for both treatments vs. `0/4` Control.
   - Tradeoffs recorded honestly: reading package documentation and running build/test loops expanded `meanPromptTokens` (`+188.8%` on Gemini `9,654.75 -> 27,885.50`; `+237.4%` on `12B` `8,249.00 -> 27,834.25`), increased local `12B` mean wall time by `+23.66%` (`267.13 s -> 330.32 s`), and `FS-01` regressed on `12B` (`65.22% -> 0%`) while `FS-02`, `FS-03`, and `FS-04` each achieved `100%`.
