# Cumulative Knowledge Index (GF-022 / WP05)

`docs/knowledge/index.json` is the tracked, machine-verifiable chain:

```
lesson -> regression test (file + case name) -> real commit -> tracked evidence
```

It exists so later game work, repairs and experiments can find the cheap
regression test that guards a past failure instead of rediscovering it. The
index is intentionally small, append-oriented and validated in CI.

## Files

| Path | Purpose |
|---|---|
| `docs/knowledge/index.json` | Tracked index, one entry per lesson |
| `scripts/knowledge-index.mjs` | Validator and CLI (`--verify`) |
| `scripts/knowledge-index.test.mjs` | Automated tests for the validator and the real index |
| `docs/evidence/r1.4-*.json` | Sanitized R1.4 evidence manifests cited by entries |

## Schema (schemaVersion 1)

```jsonc
{
  "schemaVersion": 1,
  "updatedAt": "2027-01-02",          // YYYY-MM-DD
  "entries": [
    {
      "id": "gf-025-provider-credential-binding", // unique identifier, 3-80 chars
      "title": "Credentials only reach their own host",
      "lesson": "Concrete actionable rule, 10-1200 chars",
      "scope": "provider/security",             // 2-120 chars
      "tests": [
        {
          "file": "__tests__/security.test.ts", // tracked test file
          "name": "resolves the default endpoint per provider and rejects mismatched hosts"
        }
      ],
      "commits": ["338d83928b688feee3935339cd144b9ca4eb0175"], // full 40-char SHAs
      "evidence": ["docs/evidence/r1.4-wp01-wp02-002.json"],    // tracked files
      "tags": ["provider", "credentials", "GF-025"],
      "addedAt": "2027-01-02"
    }
  ]
}
```

Required fields: `id`, `title`, `lesson`, `scope`, `tests`, `commits`,
`evidence`, `tags`, `addedAt`. Unknown fields are rejected.

## Validation rules

`node scripts/knowledge-index.mjs --verify [--root DIR] [--index PATH]`
exits non-zero when any rule fails:

- the index file itself must be git-tracked, valid JSON and `schemaVersion: 1`
- entry ids are unique; fields match the schema; dates are `YYYY-MM-DD`
- every `tests.file` is a tracked `*.test.*` / `*.spec.*` file and the exact
  `name` really appears as a `test(...)` / `it(...)` declaration in that file
- every test pair is unique within an entry and across the whole index
- every commit is a full 40-character SHA that exists in this repository and
  is an ancestor of `HEAD`
- every evidence path exists and is git-tracked
- no duplicate commits, evidence paths or tags inside an entry

The validator checks existence, not that a test currently passes. The normal
`npm test`/CI run executes the referenced tests, so a broken test breaks CI
independently of the index.

## How to add an entry

1. Land the fix and its regression test first. Commit messages should use the
   normal imperative `fix(...)` / `feat(...)` scope and include the real SHA.
2. Copy any sanitized evidence manifest under `docs/evidence/` (never include
   credentials, raw model requests or private runtime state).
3. Append an entry to `docs/knowledge/index.json` using the exact test case
   string from the test file and the full commit SHA(s). Use the GF id in
   `tags` when the lesson closes a risk from the master plan.
4. Run `node scripts/knowledge-index.mjs --verify` and
   `node --test scripts/knowledge-index.test.mjs`.
5. Run the normal gates (`npx vitest run --maxWorkers=2`, the Node gate tests,
   typecheck/lint) before committing.

## How it is referenced by tests and gates

- `package.json` `test` runs `scripts/knowledge-index.test.mjs` (validator
  unit tests plus verification of the real index) and
  `scripts/garden-defense-gates.test.mjs` (the gate regression tests cited by
  GF-009/GF-010/GF-013 entries).
- `.github/workflows/ci.yml` quality job runs
  `node scripts/knowledge-index.mjs --verify` on every push/PR.
- WP10 controlled knowledge-transfer experiments use this index as arm C
  (structured knowledge + linked regressions); arm B receives plain docs and
  arm A receives no knowledge. See `docs/experiments/knowledge-transfer.md`.

## Scope and limits

The index records durable engineering lessons, not a substitute for running
the full test suite. A test name link detects accidental deletion or rename;
it cannot prove the test would still catch a semantically equivalent
regression. Mutation gates remain the stronger evidence for behavior oracles.
