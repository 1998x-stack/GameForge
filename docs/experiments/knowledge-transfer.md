# Controlled A/B/C Knowledge-Transfer Experiment (GF-023 / WP10)

Status: **mechanism implemented and tested; real model trials are `BLOCKED`**
pending an approved experiment budget and an authorized live executor. The
only tracked example result is an explicitly labeled deterministic stub. It is
not a model result and must never be quoted as one.

This mechanism follows [the master plan](../gameforge-master-plan.md) §6/§8:
same task inputs, same model and budget caps, preregistered arms, paired seeds,
failures and all started trials kept in the denominator, Wilson 95% intervals,
no repeated ticks as independent samples, and no simulations presented as real
results.

## Files

| Path | Purpose |
|---|---|
| `experiments/knowledge-transfer/preregistration.json` | Preregistered arms, tasks, seeds, model, budgets, statistics and anti-fabrication policy |
| `scripts/knowledge-transfer-experiment.mjs` | Prereg validation, paired plan, statistics, dry-run stub, BLOCKED live path and result verification |
| `scripts/knowledge-transfer-experiment.test.mjs` | Automated tests for all of the above |
| `experiments/knowledge-transfer/dry-run-result.json` | Deterministic offline stub result (clearly marked `stub: true`, `mode: "dry-run-stub"`) |

## Arms and why they are comparable

All three arms run the same preregistered tasks with the same model
(`iagent/standard`), provider (`iagent`), temperature (`0.2`), token/call caps,
task prompts, repository baseline, independent verifier, and paired seed set.
Each trial gets a fresh workspace with no cross-arm memory. The only
manipulated variable is the knowledge injected before the task:

| Arm | Name | Injected knowledge | Purpose |
|---|---|---|---|
| A | No knowledge baseline | Task prompt + baseline + verifier only | Measures what the model can do with no project knowledge |
| B | Generic documentation | A + `workspace/docs/game-dev-guide.md`, `game-patterns.md`, `gotchas.md` | Isolates the effect of generic static docs |
| C | Structured knowledge index | B + `docs/knowledge/index.json` and the regression test names/commits/tags it links to | Isolates the effect of the curated lesson → test → commit chain from GF-022 |

B and C share the generic docs, so B→C is the incremental contribution of the
structured index; A→B is the contribution of generic docs; A→C is the combined
effect. The preregistration validator rejects two arms with the same
configuration fingerprint and checks the intended A/B/C semantics.

## Preregistration contents

`preregistration.json` fixes before any paid run:

- `experimentId`, `registeredAt`, `hypothesis`
- three arms with distinct `configuration` objects
- task list with concrete prompt, success criteria and an existing tracked
  verifier path (Garden Defense placement repair, Garden Defense replay/restore
  repair, provider credential-binding repair)
- paired seed set `[1, 2, 3]` (each task × seed is run under all three arms)
- `model: "iagent/standard"`, `provider: "iagent"`, `temperature: 0.2`
- `minTrialsPerArm: 3` and per-trial/per-experiment budget caps
  (`maxModelCallsPerTrial: 2`, `maxTokensPerTrial: 20000`,
  `maxTotalTokens: 540000`, `budgetApprovalRequired: true`)
- deterministic trial order: ascending `sha256(experimentId|task|seed|arm)`
- statistics: Wilson 95% interval, median/p95, exact paired sign test,
  Bonferroni across the three pairwise comparisons
- anti-fabrication policy for BLOCKED trials, stub labeling and denominator

Changing anything requires a new preregistration version/hash; results bind the
preregistration file SHA-256. Pilot/task repetition is exploratory: three tasks
× three seeds does not support general claims about other tasks.

## Running

Node 22+; no model calls occur in dry-run, verify or blocked live mode.

```bash
# Deterministic offline stub (synthetic metrics, clearly labeled)
node scripts/knowledge-transfer-experiment.mjs --dry-run \
  --output experiments/knowledge-transfer/dry-run-result.json

# Verify a result file: plan, fields, statuses, budgets, recomputed summary
node scripts/knowledge-transfer-experiment.mjs --verify \
  experiments/knowledge-transfer/dry-run-result.json

# Explicit BLOCKED live request: records BLOCKED trials, zero calls, no fabricated data
node scripts/knowledge-transfer-experiment.mjs --live --output /tmp/blocked.json
echo $?   # 3 = BLOCKED
```

`--live` always records every planned trial as `BLOCKED` with zero model calls,
`tokens: null`, `cost: null`, `elapsedMs: 0` and a `blockedReason`. The reason
is one of `authorization-and-budget-not-approved`, `authorization-not-approved`,
`budget-not-approved` (depending on `--authorize-live` / `--budget-approved`)
or `live-executor-not-configured` when both flags are present but no trusted
executor is wired. No stub data is written into a live result.

**Current BLOCKED status:** real trials have not been executed because no
formal experiment budget/authorization has been approved for this task and the
runner intentionally does not call a provider itself. The trusted live
executor must be integrated and authorized separately before real trials; until
then WP10 remains `partial` and GF-023's real-experiment note stays BLOCKED.

## Statistics

`summarize(prereg, trials)` computes per arm:

- `n` (planned/recorded trials), `started` (non-`BLOCKED`), `blocked`
- `successes`, `successRate = successes / started` (`null` when `started = 0`)
- `wilson95` = Wilson score interval at 95% over `started` trials (`null` for
  zero samples)
- `counts` for every status: `PASS`, `FAIL`, `TIMEOUT`, `BLOCKED`,
  `INFRASTRUCTURE`, `PROVIDER`, `BUDGET`, `AUTHORIZATION`, `UNKNOWN`
- `tokens` and `cost`: `{ measured, missing, median, p95 }`. Median averages the
  two middle values; p95 is nearest-rank. Missing/null cost is reported as
  missing, never zero-filled. Cost stays `null` for the stub and whenever no
  billing conversion is available.
- `modelCalls` total

It also computes pairwise paired sign-test summaries (`A→B`, `A→C`, `B→C`)
over matched task/seed pairs, excluding blocked pairs and reporting the
excluded count, with two-sided exact p and Bonferroni adjustment. These are
accounting helpers, not proof of significance or improvement; no positive
result is required to close the mechanism.

## Result validation (`--verify`)

A result is rejected when any of these fail:

- required fields (`schemaVersion`, `experimentId`, `preregistrationSha256`,
  `mode`, `stub`, `classification`, `modelCalls`, `plan`, `trials`, `summary`)
- `plan` differs from the deterministic preregistered plan
- a trial is missing, duplicated, extra, or mismatched on arm/task/seed
- unknown status, missing `blockedReason` on `BLOCKED`, non-zero calls/tokens on
  `BLOCKED`, negative/oversized tokens, calls over the cap
- `stub` flag inconsistent with mode; dry-run without stub/NOT-real labeling
- summary differs from the summary recomputed from trials (this catches
  fabricated sample counts, success rates and status counts)

## Tests

`node --test scripts/knowledge-transfer-experiment.test.mjs` covers distinct arm
configurations, preregistration completeness, paired plan coverage and order,
known Wilson values and invalid inputs, summary with failures/zero samples/
missing cost, deterministic stub labeling and validation, explicit BLOCKED live
paths, rejection of missing fields/fabricated counts/tampered summaries, and
CLI exit codes.
