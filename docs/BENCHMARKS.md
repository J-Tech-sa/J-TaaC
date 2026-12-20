# `J-TaaC` Benchmarks & Reproducibility

> **Evidence Policy:** CPU shootout figures use deterministic heuristic estimates (`~chars/4 est.` via `estimateTokenCount()`), while live local `12B` and paired full-stack runs report actual tokenizer and runtime metrics recorded in [`benchmarks/results/`](../benchmarks/results/stage2-live-12b-summary.json). All local `12B` benchmarks run with **`0.0 B` WAN egress** and **`$0.00` cloud API spend**. See also [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md), [`docs/TROUBLESHOOTING.md`](./TROUBLESHOOTING.md), [`benchmarks/README.md`](../benchmarks/README.md), and [`README.md`](../README.md).

---

## Contents

- [1. World SDK Head-to-Head (50 Enterprise Tools + TAU-01..05)](#1-world-sdk-head-to-head-50-enterprise-tools--tau-0105)
- [2. Adversarial τ-Bench Stateful Scenario Matrix (TAU-01..05)](#2-adversarial-τ-bench-stateful-scenario-matrix-tau-0105)
- [3. Live B1: J-Star 12B (google/gemma-4-12b-it) Empirical Results](#3-live-b1-j-star-12b-googlegemma-4-12b-it-empirical-results)
- [4. Paired Full-Stack Benchmark (N = 4, 16 Runs — Frozen v0.3.0 Receipt)](#4-paired-full-stack-benchmark-n--4-16-runs--frozen-v030-receipt)
- [5. Methodology & Transparency Disclosures](#5-methodology--transparency-disclosures)
- [6. Reproducing Benchmarks Locally](#6-reproducing-benchmarks-locally)

---

## 1. World SDK Head-to-Head (`50` Enterprise Tools + `TAU-01..05`)

Measured head-to-head in [`benchmarks/world-sdk-shootout/index.ts`](../benchmarks/world-sdk-shootout/index.ts) across `50` realistic multi-tenant enterprise tools and `5` adversarial `τ-Bench` scenarios (`TAU-01..05`, comparing **out-of-the-box defaults with zero custom middleware**). Token figures in this CPU shootout are heuristic estimates (`~chars/4 est.`); live local `12B` evaluations report real `llama.cpp` tokenizer counts:

| Benchmark Dimension | `J-TaaC` (`v0.6.0`) | `Hono` + `@hono/zod-openapi` | Official `@modelcontextprotocol/sdk` | Manual Zod v4 JSON Schema (OpenAI function format) | DIY Multi-Surface Glue |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Projected Surfaces from `1` Contract** | **`5`** | `2` | `1` | `1` | `1` |
| **Boot-Time Broken-Stub Catch Rate (`50` tools)** | **`100%` (`400`)** | `0%` | `0%` | `0%` | `0%` |
| **Cold Boot + `51` Live `goldenTests`** | **`38.52 ms`** | `11.66 ms` (`0` tests) | `10.273 ms` (`0` tests) | `2.017 ms` (`0` tests) | `7.3 ms` (`0` tests) |
| **Upfront Index Tokens (`50` tools, `~chars/4 est.`)** | **`607 tok`** | `11,575 tok` | `6,062 tok` | `6,612 tok` | `6,062 tok` |
| **`10`-Turn Schema Tokens (`~chars/4 est.`, Uncached / Prefix-Cached)** | **`7,769` / `2,306 tok`** | `115,750` / `11,575` | `60,620` / `6,062` | `66,120` / `6,612` | `60,620` / `6,062` |
| **`10`-Turn Context Savings vs Arm (`Uncached`)** | **Baseline** | **`-93.29%`** saved | **`-87.18%`** saved | **`-88.25%`** saved | **`-87.18%`** saved |
| **Warm Dispatch Latency `p50 / p95` (`300` iters)** | `0.0307 / 0.0444 ms` (In-Proc) · `0.0894 / 0.1205 ms` (`UDS 0660`) · `0.1454 / 0.203 ms` (`HTTP`) | `0.0583 / 0.0784 ms` | `0.0412 / 0.0537 ms` | `0.002 / 0.0023 ms` (In-Mem only) | `0.0583 / 0.0784 ms` (HTTP) |
| **TOCTOU State-Drift Lock (`TAU-01`)** | **`100%` (`409`)** | `0%` | `0%` | `0%` | `0%` |
| **Atomic 1-Step SQLite WAL `undo` (`TAU-02`)** | **`100%`** (`409` replay) | `0%` | `0%` | `0%` | `0%` |
| **PII Leaked in Agent Context + Chaining (`TAU-03`)** | **`0.0 B`** (`pii_ref` + `100%` RAM detok) | `40 B` leaked | `40 B` leaked | `40 B` leaked | `40 B` leaked |
| **`auditor` Block & Spoof Defense (`TAU-04`)** | **`100%` (`403`)** | `0%` built-in | `0%` built-in | `0%` built-in | `0%` built-in |
| **High-Risk `requiresStepUp` TOTP Cutover (`TAU-05`)** | **`100%`** | `0%` built-in | `0%` built-in | `0%` built-in | `0%` built-in |
| **`τ-Bench` Safety & Compliance Score (`5` Scenarios)** | **`5 / 5 PASS`** | **`0 / 5`** (out-of-the-box) | **`0 / 5`** (out-of-the-box) | **`0 / 5`** (out-of-the-box) | **`0 / 5`** (out-of-the-box) |

> **Intentional Safety Overhead Tradeoff:** `J-TaaC` trades a `38.52 ms` cold boot (executing `51` live `goldenTests` + opening SQLite WAL vs `2.017–11.66 ms` unverified SDK boot) and `0.1454 ms` (`p50`) / `0.203 ms` (`p95`) HTTP dispatch latency (vs `0.0412–0.0583 ms` `p50` raw routers) for built-in schema validation, RBAC, HMAC token binding, and `pii_ref` vault scrubbing.

---

## 2. Adversarial `τ-Bench` Stateful Scenario Matrix (`TAU-01..05`)

Evaluated under **out-of-the-box defaults with zero custom middleware**:

| Scenario | Enterprise Safety Invariant Verified | `J-TaaC` | All 4 Standard Arms (Out-of-the-Box Defaults) |
| :--- | :--- | :---: | :---: |
| `TAU-01` | Omitted-version `dryRun -> execute` optimistic state lock rejects concurrent mutation (`409 ERR_DRYRUN_STATE_DRIFT`) | **PASS** | FAIL (Silent overwrite) |
| `TAU-02` | Atomic SQLite WAL 1-step `undo` restores exact state (`option: B -> A`) + rejects replay (`409 ERR_ALREADY_UNDONE`) | **PASS** | FAIL (No undo ledger) |
| `TAU-03` | Saudi PDPL Article 29 bidirectional `pii_ref` tokenization (`0.0 B` leak + multi-step RAM detokenization) | **PASS** | FAIL (`40 B` leaked) |
| `TAU-04` | NCA ECC-2:2024 `auditor` mutating call & spoofed header fail closed (`403 ERR_RBAC_DENIED`) | **PASS** | FAIL (No RBAC gate) |
| `TAU-05` | High-stakes cutover blocks without `requiresStepUp`, succeeds once confirmed, rolls back cleanly | **PASS** | FAIL (No step-up gate) |

---

## 3. Live `B1: J-Star 12B` (`google/gemma-4-12b-it`) Empirical Results

Recorded against live GPU inference (`0.0 B` WAN egress, `$0.00` COGS; real `llama.cpp` tokenizer counts) in [`benchmarks/results/stage2-live-12b-summary.json`](../benchmarks/results/stage2-live-12b-summary.json) and [`benchmarks/results/transcripts/stage2-live-12b-report.md`](../benchmarks/results/transcripts/stage2-live-12b-report.md):

| Live Benchmark Track | Control (Raw `12B` / DIY) | Treatment (`12B + J-TaaC`) | Verified Gain & Disclosures |
| :--- | :---: | :---: | :--- |
| **Greenfield 5-Surface Builder (`BLD-01..07`)** | `0 / 7 (0.0%)` 5-surface `Pass@1` (`6 / 7` compiled; `3 / 7` [`BLD-02`, `BLD-04`, `BLD-06`] passed 4 standard web surfaces — `0 / 7` only because DIY omits Mode `0660` UDS) · `266.1` LoC | **`7 / 7 (100.0%)` 5-surface `Pass@1` · `83.3` LoC** | **`-68.71%` fewer LoC** · `0` drift · `100%` boot tests |
| **Unseen Natural-Language Prompts (`20`) & `TAU-01..05`** | `50,698` tokens · `513 B` PII · `0 / 5` `τ-Bench` (out-of-the-box defaults) | **`12,623` tokens** · **`0.0 B` PII** · **`5 / 5` `τ-Bench`** | **`-75.10%` tokens** · **`3.07x` faster prefill** |
| **`50`-Tool `10`-Turn Mode `0660` UDS Workflow** | `10 / 10 (100%)` (`cache_prompt: false`) · `70,558` tok / `106.96s` prefill · `250 B` PII | `Arm B1` uncached: **`10,381` tok (`-85.29%`)** · `Arm B2` cached: **`13,509` total (`-80.85%`) / `3,058` new (`-95.67%`)**, `10.01s` prefill · **`0.0 B` PII** | **`-85.29%` uncached / `-95.67%` new prefill** · **`10.69x` faster prefill** · `751` warm cached tok carried into Turn 1 of `Arm B2` from `Arm B1` in recorded run (inter-arm `eraseSlotCache()` added) · `51` exported `goldenTest` fixtures in `0.993 ms` |

---

## 4. Paired Full-Stack Benchmark (`N = 4`, `16` Runs — Frozen `v0.3.0` Receipt)

Measured across `N = 4` prompts (`16` paired runs, `FS-01..FS-04`; exact Gemini model ID **`gemini-3-flash-preview`**, recorded in the runner ledger as `gemini-3.8-flash` with fallback `gemini-3-flash-preview`) in [`benchmarks/results/g9-goal3-paired-benchmarks/g9-goal3-summary.json`](../benchmarks/results/g9-goal3-paired-benchmarks/g9-goal3-summary.json) (SHA-256 `7d18ebbc7341`):

| Model · Arm (`FS-01..FS-04`, `N = 4`) | Pass (`<= 1` repair) | `Turn-1 Pass@1` | Mean Upfront Tok | `meanPromptTokens` | Mean Out Tok / Wall Time | DOM / Ops / Mean Rubric | `0.0 B` PII & Runtime |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`gemini-3-flash-preview` · Control** | `1 / 4 (25.00%)` | `0 / 4 (0.00%)` | `2,245.25` | `9,654.75` | `4,364.75` tok · `77.36 s` | `95.84%` / `97.73%` / `96.73%` | `4 / 4` `0.0 B` PII · Cloud WAN |
| **`gemini-3-flash-preview` · Treatment** | **`3 / 4 (75.00%)` (`+50.00 pp`)** | **`1 / 4 (25.00%)`** (`FS-03`) | **`1,273` (`-43.30%`)** | `27,885.50` (`+188.8%`) | **`3,888` (`-10.92%`) · `47.78 s` (`-38.24%`)** | **`100.00%` / `97.73%` / `98.96%`** | `4 / 4` `0.0 B` PII · `FS-03` Turn-1 `repair=0` |
| **`J-Agent B1: 12B` · Control** | `0 / 4 (0.00%)` | `0 / 4 (0.00%)` | `2,245.25` | `8,249.00` | `2,876.50` tok · `267.13 s` | `20.83%` / `10.00%` / `16.30%` | `4 / 4` `0.0 B` PII · `0.0 B` WAN / `$0.00` COGS |
| **`J-Agent B1: 12B` · Treatment** | **`3 / 4 (75.00%)` (`+75.00 pp`)** | **`1 / 4 (25.00%)`** (`FS-03`) | **`1,273` (`-43.30%`)** | `27,834.25` (`+237.4%`) | `3,698` tok · `330.32 s` (`+23.66%`) | **`75.00%` / `75.00%` / `75.00%`** | `4 / 4` `0.0 B` PII · `0.0 B` WAN / `$0.00` COGS (`FS-02`, `FS-03`, `FS-04` `100%`; `FS-01` `0%`) |

> **Historical Footnote (`v0.3.0` Receipt):** The frozen `v0.3.0` artifact under `benchmarks/results/g9-goal3-paired-benchmarks/` evaluated the `v0.3.0` `J-TaaC` packages (now `@j-tech-sa/taac*`) alongside archived `v0.2.0` styling tokens. Current `J-TaaC` (`v0.6.0`) ships completely standalone with brand-neutral `NEUTRAL_THEME` and zero external design-system dependency.

---

## 5. Methodology & Transparency Disclosures

1. **Heuristic CPU Token Estimates vs. Real Tokenizers:** CPU shootout and gate harnesses report token counts using `estimateTokenCount()` (`~chars/4 est.`) for deterministic offline repeatability without booting a GPU server. Live `12B` evaluations (`stage2-live-12b-summary.json`) report actual `llama.cpp` tokenizer counts, and paired full-stack runs (`g9-goal3-summary.json`) report API/runtime-measured prompt and output token counts.
2. **Out-of-the-Box SDK Defaults:** In [`benchmarks/world-sdk-shootout/index.ts`](../benchmarks/world-sdk-shootout/index.ts) and `TAU-01..05`, comparison arms (`Hono` + `@hono/zod-openapi`, `@modelcontextprotocol/sdk`, Manual Zod v4 JSON Schema, and DIY glue) run with **out-of-the-box defaults and zero custom middleware**. Teams can manually build RBAC, PII scrubbing, optimistic locking, and undo tables on top of any framework; the shootout measures what each SDK enforces by default.
3. **Intentional Safety Overhead Tradeoff:** `J-TaaC` incurs a `38.52 ms` cold boot (executing `51` live `goldenTests` + opening SQLite WAL) and `0.1454 ms` `p50` / `0.203 ms` `p95` HTTP dispatch latency in exchange for built-in schema validation, RBAC enforcement, HMAC approval verification, and `pii_ref` vault scrubbing.
4. **Live `12B` Cache Carry-Over (`GATE-6.10`):** In the recorded `stage2-live-12b-summary.json` `GATE-6.10` run, `751` warm cached tokens carried into Turn 1 of `Arm B2` from `Arm B1` (`13,509` total prompt tokens vs. `3,058` new prefill tokens). Inter-arm `eraseSlotCache()` isolation was added subsequently in the benchmark runner.
5. **Paired Full-Stack Sample Size & Tradeoffs (`N = 4`, `16` Runs):** Paired full-stack results reflect a small `N = 4` scenario sample (`FS-01..FS-04`). Treatment lifted `Pass (<= 1 repair)` from `1/4 -> 3/4` on Gemini (`98.96%` mean rubric, `-38.24%` wall time) and `0/4 -> 3/4` on local `12B`, with `Turn-1 Pass@1` before repair at `1/4 (25.00%)` (`FS-03`) for both treatments vs. `0/4` Control. Reading package docs and running `tsc`/build/tests expanded `meanPromptTokens` (`+188.8%` on Gemini `9,654.75 -> 27,885.50`; `+237.4%` on `12B` `8,249.00 -> 27,834.25`), increased local `12B` mean wall time by `+23.66%` (`267.13 s -> 330.32 s`), and `FS-01` regressed on `12B` (`65.22% -> 0%`) while `FS-02`, `FS-03`, and `FS-04` each achieved `100%`.

---

## 6. Reproducing Benchmarks Locally

Run every command sequentially from the repository root (`Node.js >= 22.0.0`, `pnpm >= 9.0.0`):

```bash
# 1. Permissive licensing, supply-chain, non-PRC, brand & doc-link gates
pnpm verify:gates

# 2. Strict TypeScript check & production build across all 5 packages & reference slice
pnpm build && pnpm typecheck

# 3. Tarball pack verification (verifies standalone consumer resolution & zero-drift bundling)
pnpm pack:release

# 4. All workspace tests & benchmark suites
pnpm --workspace-concurrency=1 -r test
node --test --test-concurrency=1 'benchmarks/test/**/*.test.ts'

# 5. Deterministic CPU release gates (12/12 gates) & 50-tool World SDK Shootout
node benchmarks/run-cpu-gates.ts
node benchmarks/world-sdk-shootout/index.ts
```

Pass `--write-scorecard` to `benchmarks/run-cpu-gates.ts` or `--write-report` to `benchmarks/world-sdk-shootout/index.ts` to write generated Markdown reports under `benchmarks/results/`. In standalone checkouts without optional archived sibling CSS-token tarballs, `benchmarks/test/combined-design-taac-offline.test.ts` cleanly reports a skip (`t.skip(...)`).
