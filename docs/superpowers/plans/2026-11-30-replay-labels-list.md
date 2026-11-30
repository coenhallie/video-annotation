# Replay Labels List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Labels tab beside the 2D replay that lists every human label in the match; clicking one seeks the replay to 5 s before it and plays.

**Architecture:** A Netlify background function streams the pipeline export once per file version, collects the human labels with the same timestamp rule the replay uses (`readRecord`), and stores the list in one Supabase row (`pipeline_label_scans`). The editor reads that row (polling while a scan runs), converts each label to replay time (`t - firstT`) and shows it in a new sidebar tab. All scan logic lives in `src/lib/pipelineLabels/` so it is typechecked and unit tested; the function file only wires environment and HTTP.

**Tech Stack:** Vue 3.5 + TypeScript, Vitest (jsdom for components), Supabase Postgres + RLS (migrations in `migrations/`, applied with `supabase db query --linked -f`), Netlify Functions (v1 `handler`, background via the `-background` filename suffix, Node 22).

**Spec:** `docs/superpowers/specs/2026-11-30-replay-labels-list-design.md`

## Global Constraints

- Work only in the worktree `/Users/coenhallie/projects/video-annotation/.claude/worktrees/replay-labels` on branch `feat/replay-labels`. Never touch the main checkout (it holds uncommitted `feat/replay-diagnostics` work).
- No `netlify deploy` of any kind (the checkout is linked to the live site), no `git push`. Production DB changes only in Task 3 and Task 10, which the user approved on 2026-11-30.
- Never print secrets: the service-role key, the access token, presigned URLs. Never commit `.env`.
- Never use `git stash`.
- Commit messages and code comments: no em dash (use a plain dash), and no `Co-Authored-By` trailer (the user's global rule overrides the harness).
- `src/types/generated/supabase.ts` is regenerated with `npm run gen:types`, never edited by hand.
- The human-label rule, verbatim from the spec: an entry of a record's `state.actions` whose `action_origin`, trimmed and lowercased, equals `human`; skipped only when its `action_type` is empty; `"None"` is kept. Player/team `actions` arrays are never read.
- A label is a run of consecutive records carrying the same human `action_type`, listed once at the run's first record.
- Replay time of a label = `t - firstT`, where both come from `readRecord` (`src/lib/pipelineData/frameWindow.ts`).
- Exact numbers: lead before a label `5` s; client poll every `3000` ms; no claim seen `30000` ms after a request means failed; a `scanning` row older than `16` minutes is dead (Netlify's background limit is 15).
- Exact copy: tab name `Labels`; scanning `Finding labels in this match…`; empty `No human labels in this match.`; failed `Could not find the labels for this match.` with a button `Try again`.
- Label text in a row is the `action_type` exactly as the export has it.
- The Labels tab shows only while the Pipeline output surface is active and `pipelineReplay.state === 'ready'`, for signed-in and share-link viewers alike.
- Files under `src/lib/pipelineLabels/` (and what they import from `src/lib/pipelineData/`) use relative imports only, never the `@/` alias, and import nothing but types from packages: the Netlify function bundles them with esbuild, which does not know the alias.
- Match the codebase's comment style: comments explain why, in full sentences.
- Per-task test command: `npx vitest run <paths>`. Whole-branch gate: `npm run check` (typecheck, lint, tests).

## Review Focus

1. A match with no human labels (the February export is one): the tab must settle on `No human labels in this match.`, never spin forever. Pinned in Task 7 and Task 8.
2. Switching to another video while a scan is being polled: timers stop and the old match's list never appears on the new one. Pinned in Task 7.
3. Two viewers opening the same unscanned match at once: exactly one scan runs and both get the list. Pinned in Task 3's dry run (second claim returns null).
4. A label in the first 5 s of the export: the seek lands on 0, not a negative time. Pinned in Task 9.
5. The function refusing a caller (no visibility, missing env) answers 202 anyway, since it is a background function: the client must fall to the failed state with `Try again` after 30 s rather than spin. Pinned in Task 7.

---

### Task 1: Human label rules

**Files:**
- Create: `src/lib/pipelineLabels/humanLabels.ts`
- Create: `src/lib/pipelineLabels/__tests__/labelFixture.ts`
- Test: `src/lib/pipelineLabels/__tests__/humanLabels.test.ts`

**Interfaces:**
- Consumes: `ReplayRecord`, `readRecord` from `src/lib/pipelineData/frameWindow.ts`.
- Produces:
  - `interface PipelineLabel { t: number; frameCount: number; action: Record<string, unknown> }`
  - `function humanActionsOf(record: ReplayRecord): Array<Record<string, unknown>>`
  - `class LabelRunCollector { push(record: ReplayRecord | null): void; readonly labels: PipelineLabel[] }` where `push(null)` means "a record with no human label" and ends every open run.
  - Fixture `labelLine(o: { frameCount: number; t: number; actions?: object[]; teamActions?: object[] }): string`, one JSONL line in the real export shape: `state.actions`, `teams: [{ team_id: 0, players: [], actions: teamActions }]`, `frame_data[0].frame_count`, and a `frame_uuid` window of two entries whose LAST timestamp is `t` (the first is `t - 0.32`).

- [ ] **Step 0: Set up the worktree (once, before any task)**

```bash
cd /Users/coenhallie/projects/video-annotation/.claude/worktrees/replay-labels
npm ci
cp ../../../.env .env
mkdir -p supabase && cp -R ../../../supabase/.temp supabase/.temp
npm run check
```

Expected: install succeeds (match tracker 0.30.0 from GitHub Packages), `npm run check` passes on untouched master. If it does not, stop and report: the baseline must be green before anything is added.

- [ ] **Step 1: Write the failing tests**

```ts
describe('humanActionsOf', () => {
  it('keeps human actions however origin is cased or padded', ...)
    // origins 'human', ' Human ', 'HUMAN' -> 3 kept; 'ai' and a missing origin -> dropped
  it('skips an empty action_type and keeps "None"', ...)
    // types '' and '   ' dropped; 'None' kept
  it('never reads team or player actions', ...)
    // labelLine({ teamActions: [{ action_type: 'Goal', action_origin: 'human' }] }) -> []
  it('returns the action object whole, extra keys included', ...)
    // { action_type: 'Corner', action_origin: 'human', action_confidence: 0.9 } -> toEqual that object
});
describe('LabelRunCollector', () => {
  it('lists a label once, at the first record of its run', ...)
    // 3 consecutive records with human 'Stop Play' at t 10, 10.04, 10.08 -> one label { t: 10, frameCount: <first> }
  it('lists a label again after a record without it', ...)
    // 'Stop Play', push(null), 'Stop Play' -> two labels
  it('lists two different labels on one record, in export order', ...)
  it('keeps labels in the order the records came', ...)
});
```

Build each `ReplayRecord` with `readRecord(labelLine(...))!`.

- [ ] **Step 2: Run** `npx vitest run src/lib/pipelineLabels/__tests__/humanLabels.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `humanLabels.ts`.** Origin test: `String(a.action_origin ?? '').trim().toLowerCase() === 'human'` (the tracker's own rule, `actionLabels.ts`). Empty test: `String(a.action_type ?? '').trim() === ''`. Read actions from `record.frame.state?.actions` only, tolerating a missing or non-array value. Runs are keyed by `action_type` string.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `git add src/lib/pipelineLabels && git commit -m "Pipeline labels: the human label rule and label runs"`

### Task 2: Streaming export scanner

**Files:**
- Create: `src/lib/pipelineLabels/scanExport.ts`
- Test: `src/lib/pipelineLabels/__tests__/scanExport.test.ts`

**Interfaces:**
- Consumes: `readRecord`, `LabelRunCollector`, `PipelineLabel`, `labelLine`.
- Produces:
  - `interface ScanSource { open(fromByte: number, retry: boolean): Promise<ReadableStream<Uint8Array>> }` (`retry` is true on every open after the first, so the source can get a fresh URL).
  - `interface ScanResult { firstT: number; labels: PipelineLabel[] }`
  - `function scanExport(source: ScanSource, opts?: { maxRetries?: number }): Promise<ScanResult>`; `maxRetries` defaults to `5`. Throws `Error('Pipeline data file holds no records')` when no line is a record, and rethrows the last stream error once retries run out.

- [ ] **Step 1: Write the failing tests** (a helper streams a string as `Uint8Array` chunks of a chosen size, optionally erroring after N bytes):

```ts
it('finds the labels and the first record time', ...)
  // 6 lines, human 'Corner' on line 4 at t 1212.0, first line t 1208.4
  // -> { firstT: 1208.4, labels: [{ t: 1212.0, frameCount: ..., action: {...} }] }
it('gives the same result whatever the chunk size', ...)
  // chunk sizes 1, 7, 4096 and whole -> toEqual each other
it('takes firstT from the first line readRecord accepts', ...)
  // first line '{"not":"a record"}' -> firstT is line 2's t
it('reads a last line with no trailing newline', ...)
it('resumes from the start of the broken line after a stream error', ...)
  // error after 300 bytes once -> open called with (lineStartOffsetOfBrokenLine, true); result equals the clean scan
it('gives up after maxRetries errors', ...)
  // always errors -> rejects; open called 1 + 5 times
it('rejects a file with no records', ...)
```

- [ ] **Step 2: Run** `npx vitest run src/lib/pipelineLabels/__tests__/scanExport.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `scanExport`.** Split on newline BYTES (`0x0A`) so the absolute byte offset of the pending partial line is always known; that offset is where a resume opens, and the partial is discarded. Decode one line at a time (`TextDecoder`). Until `firstT` is known, run `readRecord` on each line. After that, a line is parsed only when `/human/i` matches its text; otherwise `collector.push(null)`. A parsed line that `readRecord` rejects also counts as `push(null)`. The retry counter is total, not per position.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Run the scanner over the real February export** with a throwaway vitest file in the scratchpad (not committed) that opens `~/projects/football-visualisation/data.jsonl` as a Node stream. Expected: `labels` is `[]` (the file has no human labels), `firstT` equals the `t` of its first line read with `readRecord`, and the run takes seconds, not minutes.

- [ ] **Step 6: Commit** `git commit -m "Pipeline labels: stream an export and collect its human labels"`

### Task 3: The table, its access rules, and the claim (production)

**Files:**
- Create: `migrations/20261130_pipeline_label_scans.sql`
- Modify: `src/types/generated/supabase.ts` (regenerated only)
- Modify: `src/types/supabase.ts` (`ColumnOverrides`)

**Interfaces:**
- Produces, in `public`:
  - Table `pipeline_label_scans`: `"pipelineId" text PRIMARY KEY` (CHECK `~ '^[A-Za-z0-9_-]+$'`), `"scanId" uuid NOT NULL`, `"objectSize" bigint NOT NULL`, `"objectEtag" text`, `status text NOT NULL` (CHECK in `scanning`, `done`, `failed`), `"startedAt" timestamptz NOT NULL DEFAULT now()`, `"finishedAt" timestamptz`, `"firstT" double precision`, `labels jsonb NOT NULL DEFAULT '[]'`, `error text`.
  - `claim_pipeline_label_scan(p_pipeline_id text, p_object_size bigint, p_object_etag text) RETURNS uuid`: the new `scanId`, or NULL when not claimed. EXECUTE for `service_role` only.
  - In `src/types/supabase.ts`: `pipeline_label_scans: { status: 'scanning' | 'done' | 'failed'; labels: PipelineLabel[] }` added to `ColumnOverrides`, with the constraint comments the file's convention asks for.

- [ ] **Step 1: Write the migration.** RLS enabled; one policy `FOR SELECT TO anon, authenticated USING (EXISTS (SELECT 1 FROM public.videos v WHERE v."videoId" = 'aws:' || pipeline_label_scans."pipelineId"))`; no write policies. The claim is one statement, so two callers cannot both win:

```sql
INSERT INTO public.pipeline_label_scans AS s
  ("pipelineId", "scanId", "objectSize", "objectEtag", status, "startedAt")
VALUES (p_pipeline_id, gen_random_uuid(), p_object_size, p_object_etag, 'scanning', now())
ON CONFLICT ("pipelineId") DO UPDATE
  SET "scanId" = EXCLUDED."scanId", "objectSize" = EXCLUDED."objectSize",
      "objectEtag" = EXCLUDED."objectEtag", status = 'scanning',
      "startedAt" = now(), "finishedAt" = NULL, error = NULL
  WHERE s.status = 'failed'
     OR (s.status = 'scanning' AND s."startedAt" < now() - interval '16 minutes')
     OR (s.status = 'done' AND (s."objectSize" <> EXCLUDED."objectSize"
         OR (s."objectEtag" IS NOT NULL AND EXCLUDED."objectEtag" IS NOT NULL
             AND s."objectEtag" <> EXCLUDED."objectEtag")))
RETURNING s."scanId"
```

`REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`. Head the file with the why, as the other migrations do.

- [ ] **Step 2: Dry-run against production, rolled back.** A scratchpad SQL file: `BEGIN;` the migration; then, as `service_role`, insert a fixture row for one existing `aws:` video and one id with no video; then the checks below; `ROLLBACK;`. Run with `supabase db query --linked -f <file>`. Wrap each expected failure in a `DO` block that catches the error and raises a NOTICE, so one failure does not abort the rest. Expected:
  - first claim for a new id returns a uuid; a second immediate claim returns NULL;
  - after setting the row `done`, a claim with the same size returns NULL and one with another size returns a uuid; a `failed` row is claimable;
  - `SET LOCAL ROLE authenticated`: reads the row of the existing video, cannot INSERT, UPDATE or DELETE, cannot execute the claim;
  - `SET LOCAL ROLE anon`: reads the row only when that video is public (check a public and a private `aws:` video if both exist; report if not), cannot write or claim;
  - nobody reads the row whose id has no `videos` row.

- [ ] **Step 3: Apply for real**, tell the user it is being applied, then: `supabase db query --linked -f migrations/20261130_pipeline_label_scans.sql`. Verify with a query on `pg_policies` and `information_schema.routine_privileges` that the policy and the grants are as written.

- [ ] **Step 4: Regenerate types** `npm run gen:types`, add the `ColumnOverrides` entry, run `npm run typecheck`. Expected: PASS, and `git diff src/types/generated/supabase.ts` adds only the new table and function.

- [ ] **Step 5: Commit** `git add migrations src/types && git commit -m "Pipeline labels: the scans table, its read rule and the claim (applied to prod)"`

### Task 4: Share the storage helpers, and read the ETag

**Files:**
- Create: `netlify/lib/pipelineStorage.cjs`
- Modify: `netlify/functions/aws-storage.cjs` (move code out, `require('../lib/pipelineStorage.cjs')`)
- Test: `netlify/functions/__tests__/pipelineStorage.test.ts`; `netlify/functions/__tests__/aws-storage.test.ts` must pass unchanged

**Interfaces:**
- Produces (CommonJS exports): `OUTPUT_VIDEO_ID`, `keyFor(kind, outputVideoId)`, `storageUrl(lambdaBaseUrl, filepath)` (the `/api/v1/storage/<encoded>/no-redirect` URL), `extractUrl(text)`, `probeObject(url) -> Promise<{ size, acceptsRanges, etag } | null>` (`etag` is the response's `etag` header or `null`), `headerValue(headers, name)`, `keyRole(key)`, `checkVisibility(outputVideoId, supabaseUrl, anonKey, authHeader)`. Moved verbatim, comments included; only `etag` is new.
- `netlify/lib/` sits outside the functions directory on purpose: Netlify treats every top-level entry of `netlify/functions` as a function.

- [ ] **Step 1: Write the failing test** `probeObject` returns `etag: '"abc"'` from a 206 carrying an `etag` header, and `etag: null` without one; `storageUrl('https://l', 'a/b c.jsonl')` equals `'https://l/api/v1/storage/a%2Fb%20c.jsonl/no-redirect'`.
- [ ] **Step 2: Run** `npx vitest run netlify/functions/__tests__`. Expected: the new test FAILS, the old ones pass.
- [ ] **Step 3: Move the helpers, add `etag`, make `aws-storage.cjs` require them.** Its responses do not change (the data envelope stays `{ url, size, acceptsRanges }`).
- [ ] **Step 4: Run** the same command. Expected: all PASS, `aws-storage.test.ts` untouched.
- [ ] **Step 5: Commit** `git commit -m "Storage function: share its helpers, and read the ETag when probing"`

### Task 5: The scan, end to end, with its dependencies injected

**Files:**
- Create: `src/lib/pipelineLabels/runLabelScan.ts`
- Test: `src/lib/pipelineLabels/__tests__/runLabelScan.test.ts`

**Interfaces:**
- Consumes: `scanExport`, `ScanResult`, `PipelineLabel`.
- Produces:

```ts
export interface DataObject { url: string; size: number; etag: string | null; acceptsRanges: boolean }
export interface ScanDeps {
  isVisible(outputVideoId: string, authHeader: string | undefined): Promise<'allow' | 'deny' | 'error'>;
  presign(outputVideoId: string, authHeader: string | undefined): Promise<DataObject | null>;
  claim(pipelineId: string, size: number, etag: string | null): Promise<string | null>;
  finish(pipelineId: string, scanId: string, result: ScanResult): Promise<void>;
  fail(pipelineId: string, scanId: string, error: string): Promise<void>;
  fetch: typeof fetch;
}
export type ScanOutcome = 'invalid-id' | 'denied' | 'no-data' | 'already' | 'done' | 'failed';
export function runLabelScan(outputVideoId: string, authHeader: string | undefined, deps: ScanDeps): Promise<ScanOutcome>;
```

- [ ] **Step 1: Write the failing tests** with fake deps (each a `vi.fn`):
  - `'../x'` -> `'invalid-id'`, no dep called (same regex as `OUTPUT_VIDEO_ID`);
  - visibility `'deny'` or `'error'` -> `'denied'`, `presign` not called;
  - `presign` null -> `'no-data'`, `claim` not called;
  - `claim` null -> `'already'`, `fetch` not called;
  - happy path: `fetch` answers `Range: bytes=0-` with a fixture export -> `finish` called once with `{ firstT, labels }` from the fixture, outcome `'done'`;
  - the stream breaks once -> `presign` called a second time, the resume request carries `Range: bytes=<line start>-`, outcome `'done'`;
  - a response other than 206 for a resume, or 200/206 for the first read -> handled as in Step 3;
  - the scan throws an error whose message contains the presigned URL -> `fail` called with a message where it reads `<url>` instead, outcome `'failed'`, `finish` not called.
- [ ] **Step 2: Run** `npx vitest run src/lib/pipelineLabels/__tests__/runLabelScan.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The `ScanSource` opens with `fetch(url, { headers: { Range: 'bytes=<from>-' } })`; the first open accepts 200 or 206, a resume accepts only 206; anything else throws. On `retry`, `presign` again for a fresh URL (the old one may have expired); an object that does not accept ranges cannot resume, so a retry from a byte other than 0 throws. The error stored by `fail` is `message.replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Pipeline labels: run one scan from claim to stored result"`

### Task 6: The Netlify background function

**Files:**
- Create: `netlify/functions/pipeline-labels-background.mts`
- Create: `tsconfig.netlify.json`
- Modify: `package.json` (`typecheck` script)
- Test: `netlify/functions/__tests__/pipeline-labels-background.test.ts`

**Interfaces:**
- Consumes: `runLabelScan`, `ScanDeps`, `DataObject` (Task 5); the helpers of Task 4.
- Produces:
  - `export function depsFromEnv(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): ScanDeps | null` (null when a variable is missing or `SUPABASE_SERVICE_ROLE_KEY`'s `keyRole` is not `'service_role'`);
  - `export function createHandler(makeDeps: () => ScanDeps | null): (event: { queryStringParameters?: Record<string, string> | null; headers?: Record<string, string> }) => Promise<{ statusCode: number }>`;
  - `export const handler = createHandler(() => depsFromEnv(process.env, fetch))`.
- Env read: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (new), `AWS_STORAGE_API_KEY`, `AWS_STORAGE_API_URL`, `AWS_PIPELINE_DATA_KEY` (via `keyFor`).
- Writes go to PostgREST with `apikey` and `Authorization: Bearer <service key>`: claim = `POST /rest/v1/rpc/claim_pipeline_label_scan` with `{ p_pipeline_id, p_object_size, p_object_etag }`; finish and fail = `PATCH /rest/v1/pipeline_label_scans?pipelineId=eq.<id>&scanId=eq.<scanId>` with `Prefer: return=minimal`, setting `status`, `finishedAt` (ISO now), and `firstT` + `labels` (finish) or `error` (fail).

- [ ] **Step 1: Write the failing tests** (a URL-routed `fetch` mock, as in `aws-storage.test.ts`):
  - `depsFromEnv` returns null with no service key, and null when the service key's role is `anon`;
  - the claim request carries the service key in both headers and the exact body;
  - the finish PATCH URL filters on both `pipelineId` and `scanId`;
  - the caller's `authorization` header reaches the visibility query;
  - `handler` answers `{ statusCode: 202 }` in every case, including when `depsFromEnv` is null (logged with `console.error`, nothing fetched).
- [ ] **Step 2: Run** `npx vitest run netlify/functions/__tests__/pipeline-labels-background.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, plus `tsconfig.netlify.json` (`extends ./tsconfig.json`, `include: ["netlify/**/*.mts", "src/lib/pipelineLabels/**/*.ts"]`, `compilerOptions: { types: ["node"], allowJs: true, checkJs: false }`) and `"typecheck": "vue-tsc --noEmit && tsc -p tsconfig.netlify.json"`.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Bundle check, no deploy.** `npx netlify functions:build --src netlify/functions --functions <scratchpad>/fns`. Expected: a bundle for `pipeline-labels-background` next to `aws-storage`; unzip it and confirm with `node -e` that its entry exports a `handler` function. If the build cannot bundle a `.mts` v1 handler, stop and report rather than reshaping the function.
- [ ] **Step 6: Commit** `git commit -m "Pipeline labels: the background function that scans a match once"`

### Task 7: Client service and composable

**Files:**
- Create: `src/services/pipelineLabelService.ts`
- Create: `src/composables/usePipelineLabels.ts`
- Test: `src/composables/__tests__/usePipelineLabels.test.ts`

**Interfaces:**
- Produces:

```ts
// pipelineLabelService.ts
export interface LabelScanRow { status: 'scanning' | 'done' | 'failed'; objectSize: number; startedAt: string; firstT: number | null; labels: PipelineLabel[] }
export function fetchLabelScan(pipelineId: string): Promise<LabelScanRow | null>; // throws on a query error
export function requestLabelScan(pipelineId: string): Promise<void>; // POST, Authorization only when a session exists (getOptimizedSession); throws unless 2xx

// usePipelineLabels.ts
export type LabelsState = 'idle' | 'loading' | 'scanning' | 'ready' | 'failed';
export interface ListedLabel { key: string; time: number; text: string }
export function usePipelineLabels(opts: {
  pipelineId: Ref<string | null>;
  objectSize: Ref<number | null>;
  service?: { fetchLabelScan: typeof fetchLabelScan; requestLabelScan: typeof requestLabelScan };
  pollMs?: number;            // 3000
  requestTimeoutMs?: number;  // 30000
  staleMs?: number;           // 16 * 60 * 1000
  now?: () => number;         // Date.now
}): { state: Readonly<Ref<LabelsState>>; labels: Readonly<Ref<ListedLabel[]>>; start(): void; retry(): void; stop(): void };
```

Rules: `start()` is a no-op unless `state` is `idle` and `pipelineId` is set. `done` with `objectSize` equal to the replay's -> `ready`. A row the client did not cause is `scanning` and fresh (`now() - Date.parse(startedAt) < staleMs`) -> keep polling. Anything else -> request, remember the row's `startedAt` at that moment as the baseline, and poll: a row whose `startedAt` differs from the baseline is this request's scan (`scanning` keeps polling, `done` -> `ready`, `failed` -> `failed`); no such row within `requestTimeoutMs` -> `failed`; still `scanning` `staleMs` after the request -> `failed`. A failed poll read is retried at the next tick. `time = Math.max(0, label.t - firstT)`, `text = String(label.action.action_type)`, `key = String(index)`; sorted by time, stable. A change of `pipelineId` stops every timer and returns to `idle` with no labels.

- [ ] **Step 1: Write the failing tests** (fake timers, fake service):
  - `done`, same size -> `ready`, `requestLabelScan` never called, labels converted and sorted (fixture `firstT 1000`, labels at 1062.5 and 1010 -> times 10 then 62.5);
  - `done` with zero labels -> `ready` with `[]` (Review Focus 1);
  - `done`, other size -> request, then the new `done` -> `ready`;
  - no row -> request -> rows `scanning` then `done` on later polls -> `ready` after the poll that saw `done`;
  - `failed` row -> request; a fresh `scanning` row by someone else -> no request, polls;
  - a `scanning` row 17 minutes old -> request;
  - request accepted but the row never changes -> `failed` at 30 s (Review Focus 5);
  - `requestLabelScan` throws -> `failed`; `retry()` from `failed` -> requests again;
  - `pipelineId` changes mid-poll -> `idle`, labels `[]`, no further `fetchLabelScan` calls after advancing timers (Review Focus 2).
- [ ] **Step 2: Run** `npx vitest run src/composables/__tests__/usePipelineLabels.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the service (Supabase client from `@/composables/useSupabase`, `.maybeSingle()`) and the composable. One `setTimeout` chain, never overlapping reads.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Pipeline labels: read the match's labels, asking for a scan when there are none"`

### Task 8: The Labels panel and a tab bar that takes its tabs

**Files:**
- Create: `src/components/LabelsPanel.vue`
- Modify: `src/components/SidebarTabs.vue`
- Modify: `src/types/component-interfaces.ts:234` (`SidebarTab` gains `'labels'`)
- Test: `src/components/__tests__/labelsPanel.test.ts`; update `src/components/__tests__/sidebarTabs.test.ts`

**Interfaces:**
- Consumes: `LabelsState`, `ListedLabel` (Task 7); `formatTime` from `src/utils/formatters.ts`.
- Produces:
  - `LabelsPanel` props `{ state: LabelsState; labels: ListedLabel[]; selectedKey: string | null }`, emits `select(label: ListedLabel)` and `retry()`. Rows are buttons, `data-testid="label-row"`, time then text, the selected one `aria-current="true"`. `data-testid` on the states: `labels-scanning`, `labels-empty`, `labels-failed`.
  - `SidebarTabs` props `{ modelValue: SidebarTab; tabs: SidebarTab[]; busy?: SidebarTab[] }`. Tab names: Annotations, History, Labels. A busy tab carries a small spinner (`data-testid="sidebar-tab-busy-<id>"`, `aria-hidden`) after its name and `aria-busy="true"` on its button.

- [ ] **Step 1: Write the failing tests.** Panel: scanning shows the spinner and exactly `Finding labels in this match…`; `idle` and `loading` show the spinner too; ready with none shows `No human labels in this match.`; failed shows `Could not find the labels for this match.` and a `Try again` button that emits `retry`; ready with two labels renders two rows, `62.5` renders as `1:02`, clicking a row emits `select` with that label, the selected row has `aria-current`. Tabs: renders exactly the tabs passed, in order; `busy: ['labels']` shows the spinner only on Labels; existing select and re-click tests keep passing with `tabs` passed.
- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/labelsPanel.test.ts src/components/__tests__/sidebarTabs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Style the panel and its rows from the sidebar's existing list rows (`AnnotationPanel`, `ActivityTimeline`) in light and dark; the spinner is the one `PipelineOutputSurface` uses for buffering, sized for the tab text.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Labels panel, and sidebar tabs given by the editor"`

### Task 9: Wire it into the editor

**Files:**
- Create: `src/utils/sidebarTabs.ts`, `src/utils/labelSeek.ts`
- Modify: `src/views/EditorView.vue` (openFetcher ~line 280, the sidebar state ~line 1050-1085, the activeSurface watcher ~line 1833, the sidebar template ~line 2278-2370)
- Test: `src/utils/__tests__/sidebarTabs.test.ts`, `src/utils/__tests__/labelSeek.test.ts`

**Interfaces:**
- Produces:
  - `sidebarTabsFor(o: { signedIn: boolean; shared: boolean; labelsAvailable: boolean }): SidebarTab[]` -> `annotations`, then `history` when signed in and not shared, then `labels` when available.
  - `activePanelFor(chosen: SidebarTab, available: SidebarTab[]): SidebarTab` -> `chosen` when available, else `'annotations'`.
  - `LABEL_LEAD_S = 5`; `playFromLabel(replay: Pick<PipelineReplay, 'seek' | 'play'>, labelTime: number, endDrawing: () => void): Promise<void>`: `endDrawing()`, then `await replay.seek(Math.max(0, labelTime - LABEL_LEAD_S))`, then `replay.play()`.
- In `EditorView.vue`: a `pipelineDataSize` ref (null at the start of each `openFetcher` call, `source.size` once known); `pipelineOutputId` (the `aws:` id without its prefix, or null); `pipelineLabels = usePipelineLabels({ pipelineId: pipelineOutputId, objectSize: pipelineDataSize })`; `start()` when `pipelineEverOpened` and `pipelineReplay.state === 'ready'`; `labelsAvailable = hasPipelineSurface && activeSurface === 'pipeline' && pipelineReplay.state === 'ready'`; `sidebarTabs` from `sidebarTabsFor` (signedIn = `!!user`, shared = `isSharedVideo || isSharedComparison`); `activeSidebarPanel = activePanelFor(sidebarTab, sidebarTabs)` replacing the `showHistoryTab` derivation (keep its comments' reasoning); the tab bar renders when `sidebarTabs.length > 1`, busy `['labels']` while `pipelineLabels.state` is `scanning`, `loading` or `idle`; `selectedLabelKey` resets on video change; a row click calls `playFromLabel(pipelineReplay, label.time, drawingCanvasPipeline.disableDrawingMode)`.

- [ ] **Step 1: Write the failing tests.** `sidebarTabsFor`: signed in, not shared, labels -> `['annotations','history','labels']`; shared signed out with labels -> `['annotations','labels']`; shared without labels -> `['annotations']`. `activePanelFor('labels', ['annotations','history'])` -> `'annotations'`. `playFromLabel`: time 42 -> seek(37) then play, in that order (play only after the seek promise resolves); time 3 -> seek(0) (Review Focus 4); `endDrawing` runs before seek.
- [ ] **Step 2: Run** `npx vitest run src/utils/__tests__/sidebarTabs.test.ts src/utils/__tests__/labelSeek.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the utils and the EditorView wiring.**
- [ ] **Step 4: Run** `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Editor: a Labels tab beside the replay that jumps to each label"`

### Task 10: Run it for real (production data)

**Files:** none committed. Scratch only, in the scratchpad.

- [ ] **Step 1: Check the key.** `grep -c '^SUPABASE_SERVICE_ROLE_KEY=' .env` prints `1` (never print the value). If not, stop and ask the user to add it to `/Users/coenhallie/projects/video-annotation/.claude/worktrees/replay-labels/.env`.
- [ ] **Step 2: Confirm there is no row yet** for the City vs PSG pipeline id (`select status from pipeline_label_scans` via `supabase db query --linked`). If one exists from testing, report it before going on.
- [ ] **Step 3: Start the local stand-in.** A scratch `labels-dev-server.mts`, run with `npx vite-node`, listening on `127.0.0.1:5201`: answers `POST /.netlify/functions/pipeline-labels-background` with 202 at once and runs `createHandler` with `depsFromEnv` built from `.env` (mapping `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` to the function's names), except `presign`, which calls `https://perspecto.ai/.netlify/functions/aws-storage?outputVideoId=<id>&kind=data` with the caller's `Authorization` and then `probeObject` on the URL it returns (the local AWS key is revoked). A scratch vite config imports `vite.config.js` and proxies `/.netlify/functions/pipeline-labels-background` to `127.0.0.1:5201` and every other `/.netlify/functions` path to `https://perspecto.ai` (`changeOrigin: true`), on port 5199 (the memory recipe, so the signed-in browser session applies).
- [ ] **Step 4: First open.** In Chrome (chrome-devtools-axi), open the City vs PSG match, switch to Pipeline output. Expected: once the pitch shows, the Labels tab appears with a spinner on its name; inside, the scanning state; the list fills in well under 15 minutes; the row in production is `done` with `labels` length equal to the list's rows.
- [ ] **Step 5: Cross-check the list independently.** Get the export's presigned URL through a one-shot relay that writes it to a 0600 scratch file without printing it, stream it with `curl` into a short Python count of human `state.actions` entries (runs collapsed, empty types skipped). Expected: the same count and the same first and last label times as the row.
- [ ] **Step 6: Click labels.** At least three, of different types, including one near the start. Expected each time: the replay jumps to 5 s before the label, plays, and the label's animation appears as the replay runs into it. Screenshot the tab in light and dark and hold it to the pixel-level bar (alignment, truncation of long label text, spinner size and baseline, focus ring).
- [ ] **Step 7: Reopen** the match. Expected: the list is there without a spinner.
- [ ] **Step 8: Share path, signed out.** Needs a share link to the City vs PSG match in production; ask the user before creating one. Then a second vite with `VITE_DEV_AUTH_BYPASS=false` and the same proxy config: the Labels tab shows next to Annotations, without History, and clicking works.
- [ ] **Step 9: Report**: what was verified, what was not, and the two ship steps left for the user (set `SUPABASE_SERVICE_ROLE_KEY` on Netlify, deploy when asked).
