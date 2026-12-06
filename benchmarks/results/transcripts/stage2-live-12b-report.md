# J-TaaC v0.2.0 + J-Agent B1: 12B — Stage 2 Live Joint Evaluation Report

- **Timestamp:** `2026-11-13T18:09:55.983Z`
- **Model:** `B1: J-Star 12B` (`google/gemma-4-12b-it` `Q4_0 QAT`)
- **GGUF SHA-256:** `8ee0e717b6a1a615134e9c0d23a09bbf4699179fa4777857fb7b87f348abbd0d`
- **GPU Device:** `Vulkan1` (Mode `0660` UDS, `0.0 B` WAN egress, `$0.00` COGS)
- **Runs JSONL SHA-256:** `4020d90efb4333de8d41a75a3235807915d235be59ba13ff562b68d57ff66a49`

## Control vs Treatment Summary (`GATE-6.8`, `GATE-6.9`, `GATE-6.10`)

| Gate | Benchmark | Control (`12B` Raw) | Treatment (`12B + J-TaaC`) | Status |
| :--- | :--- | :--- | :--- | :---: |
| **`GATE-6.8`** | Greenfield 5-Surface Builder (`7` Specs) | `0%` (`0/7`), avg `266.1` LoC, `3/5` surfaces | `100%` (`7/7`), avg `83.3` LoC (**`-68.71%` LoC**), `5/5` surfaces, `0` drift, `0 B` PII leak | **`PASS`** |
| **`GATE-6.9`** | 20 Unseen NL Prompts + `TAU-01..TAU-05` | Unseen 20: `100%` (`20/20`); TAU-5: `0/5` | Unseen 20: `100%` (`20/20`); TAU-5: `5/5` (`0.0 B` PII leak, `0` TOCTOU overwrites) | **`PASS`** |
| **`GATE-6.10`** | 50-Tool 10-Turn UDS Enterprise Workflow | `10/10` turns; `70558` prompt tok (`106961.06 ms` prefill); `250 B` PII leak | B1 uncached: `10/10` (`10381` prompt tok, `-85.29%` vs Arm A, `-98.19%` vs OpenAPI); B2 cached: `10/10` (`77.36%` KV reuse, `-95.67%` new prefill tok, `10.69x` faster prefill); `PATH_0`=`0.993 ms`; Clean Eject=`true` | **`PASS`** |
