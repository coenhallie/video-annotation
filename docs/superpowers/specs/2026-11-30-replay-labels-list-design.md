# A list of the match's human labels beside the 2D replay

Date: 2026-11-30

## Why

On the Pipeline output tab there is no quick way to see where in a match the
labels are, so checking whether each one triggers its animation on the pitch
means scrubbing and hoping. The ask: a vertical list of the match's labels in
the sidebar, and clicking one jumps the replay to 5 seconds before it and plays,
so you watch the animation come in.

"Labels" means exactly the labels marked human (`action_origin: "human"`). That
is the user's choice, and it is also the rule the match tracker plays moments
on (README, "Labels"), so the list and the pitch agree about what counts.

## How it works today, and the constraint

- The replay reads the pipeline export (`AWS_PIPELINE_DATA_KEY`, one JSONL
  record per frame, about 7.5 KB each) in byte ranges through
  `netlify/functions/aws-storage.cjs` (`kind=data`, a presigned URL valid for
  900 s). It only ever downloads the 10-second windows it is showing
  (`src/composables/usePipelineReplay.ts`). The live Manchester City vs PSG
  export is 893 MB.
- Labels live inside the records, in `state.actions`, as
  `{ action_type, action_origin, ... }`. Players also carry an `actions` array;
  those are not labels and the tracker never reads them.
- No list of labels exists anywhere. The labelling tool's own label store is not
  reachable (the data-analysis project hit the same wall:
  `~/projects/data-analysis/docs/2026-08-13-data-coverage-review.md`). So the
  only way to list them is to read the whole export once.
- What the data-analysis project measured over 32 matches
  (`~/projects/data-analysis/ingest/labels.py`): a human label sits on exactly
  one frame, a full match carries 0 to about 207 of them, mostly `Stop Play`,
  and some matches carry none. Since October 2026 an action object can carry
  extra keys (`action_confidence`, `action_framestate`). Malformed types seen:
  `"None"` and `""`.
- The tracker plays a labelled moment only when playback runs into the label,
  never on a seek. That is why the jump lands 5 s early and then plays.
- The replay's clock is seconds since the export's first record: replay time =
  record `t` minus the first record's `t`, where `t` is the LAST `timestamp` in
  the record's `frame_data[0].frame_uuid` window (`readRecord` in
  `src/lib/pipelineData/frameWindow.ts`). The timeline below the replay shows
  that same clock.
- Netlify: perspecto.ai is on the Accio Research Pro team, which includes
  background functions (15 minutes, checked through the API on 2026-11-30).
  Functions run in us-east-2; the data object is in S3 eu-west-2.

## Goals

- A **Labels** tab in the editor sidebar, next to Annotations and History,
  listing every human label in the match in time order: its time on the replay
  clock and its text.
- Clicking a label seeks the replay to 5 s before it (0 if the label is in the
  first 5 s) and plays.
- The list is instant for everyone once a match has been scanned. The 893 MB
  export is read once per version of the file, on the server, never by each
  viewer's browser.
- While the first scan runs, the user can see it: a spinner and "Finding labels
  in this match…" in the tab, and a small spinner on the tab name so it shows
  from the Annotations or History tab too (the user's idea).

## Non-goals

- AI labels, in any mode, Demo included.
- Markers for labels on the timeline.
- Filtering or grouping the list.
- Following playback (highlighting the label the replay is passing).
- Editing labels, or writing anything back to the export or the labelling tool.
- The Video tab and comparisons.
- Any change to the match tracker package.

## Anti-goals (a failure even if it technically works)

- The list disagrees with the pitch about what a label is: a row for something
  the tracker does not treat as a human label, or a human label missing.
- The scan slows the replay or makes any browser download the export.
- A click that silently does nothing.

## Approaches considered

- **A. Each browser scans the export itself, cached on the device.** No backend
  work, but 893 MB per person, per device, per match, minutes on a slow
  connection, competing with the replay's own reads while it runs. Rejected:
  the list is slow exactly when you want it.
- **B. A server function scans once per version of the export and stores the
  list in Supabase. Chosen.** Instant for everyone after the first scan; the
  first opener waits roughly half a minute behind a visible spinner. Costs a
  table, a background function and a service key in Netlify.
- **C. The pipeline team writes a small labels file next to the export.** The
  cleanest, but out of our hands. B's table and UI can later be fed from such a
  file without the list changing.

## The design

### Storage

One Supabase row per pipeline data object, holding the whole list. The list is
small (hundreds of entries at most), always read whole and always replaced
whole, so a row per label would add nothing but partial states.

Table `pipeline_label_scans` (a new migration in `migrations/`):

| column | meaning |
|---|---|
| `pipeline_id` text, primary key | the output video id: the `aws:` video id without its prefix |
| `object_size` bigint | size of the export this scan read; together with `object_etag` it identifies the file version |
| `object_etag` text, null | the object's ETag when the probe can read it |
| `status` text | `scanning`, `done` or `failed` |
| `started_at`, `finished_at` timestamptz | |
| `first_t` double | `t` of the export's first record, as `readRecord` reads it |
| `labels` jsonb | ordered array, one entry per label (below) |
| `error` text, null | why a scan failed, for the developer; not shown to users verbatim |

Each label entry: `{ t, frameCount, action }`, where `t` is the record's
absolute time, `frameCount` its `frame_count`, and `action` the whole action
object as the export has it (so a later team or player column needs no rescan).

Access:

- SELECT: `anon` and `authenticated`, where a `videos` row with
  `"videoId" = 'aws:' || pipeline_id` is visible to the caller (an EXISTS
  subquery, so the `videos` policies decide). Share-link viewers, signed in or
  not, read the list (the user's decision): a signed-out viewer of a public
  video sees its labels, and nobody reads the labels of a video they cannot
  see.
- No INSERT, UPDATE or DELETE for `anon` or `authenticated`. Only the function
  writes, with the service role.
- Claiming a scan is atomic and server-side (a function callable by the service
  role only, or an equivalent single statement): it succeeds when there is no
  row, the row is `failed`, the row is `done` for a different size or ETag, or
  the row has been `scanning` for more than 15 minutes. Otherwise it reports
  that a scan is already running or done, and the caller does nothing.
- `src/types/generated/supabase.ts` is regenerated from production after the
  migration is applied, never hand-edited.

### The scan: `netlify/functions/pipeline-labels-background`

A Netlify background function (the `-background` suffix; it answers 202 at once
and runs up to 15 minutes).

1. Takes `outputVideoId` (same allowlist regex as `aws-storage`) and the
   caller's JWT if there is one. Checks visibility exactly as `aws-storage`'s
   `checkVisibility` does, its anonymous fallback included, so a share-link
   viewer who is the first to open a match starts the scan. This exposes
   nothing new: the same caller can already download the whole export through
   `aws-storage`. The claim rule keeps it to one scan at a time per file.
2. Gets the presigned data URL and probes size and ETag the same way
   `aws-storage` does (the probe reads no ETag today; it gains that). The key
   template, presigning, probe and visibility query are shared with
   `aws-storage.cjs`, not copied.
3. Claims the scan (above). If the claim fails, exits.
4. Streams the object and never holds it: line by line across chunk boundaries.
   When the presigned URL expires mid-read (it lasts 900 s), it gets a fresh one
   and resumes with a `Range` request from the byte it reached.
5. Per record: the first record `readRecord` would accept gives `first_t`. A
   record whose line contains `"human"` is parsed as JSON; each entry of
   `state.actions` with `action_origin` equal to `human` (compared the way the
   tracker compares it: trimmed, case-insensitive) is a label, unless its
   `action_type` is empty. A `"None"` type is kept: the tracker treats it as a
   human label and prints "None" bottom left, so leaving it out would break the
   anti-goal. The pitch skips only an empty type. Player `actions` arrays are
   ignored.
   Lines without `"human"` are only read for `first_t`, never parsed.
6. A label is a run of consecutive records carrying the same human
   `action_type`; it is listed once, at the run's first record. Today every run
   is one frame long, but this keeps the list right if a future export holds a
   label across frames.
7. Writes `done` with `first_t`, `labels`, size and ETag in one update. Any
   failure writes `failed` with the error.

Needs a new Netlify env var, `SUPABASE_SERVICE_ROLE_KEY`, set by the user. It is
used by this function only; `aws-storage`'s refusal of a service-role key in
`SUPABASE_ANON_KEY` stays as it is.

### The client

A composable (for example `usePipelineLabels`) owned by `EditorView`, beside
`pipelineReplay`:

- Starts when the Pipeline output tab is first opened for a pipeline video whose
  replay found data (not on editor open: most projects have no pipeline data),
  for every viewer who can open that tab: signed in, or on a share link, signed
  in or not.
- Reads the row. `done` for the export the replay has open (same size): show
  the list. Missing, `failed`, `done` for another size, or `scanning` for more
  than 15 minutes: call the function, then poll the row every few seconds until
  it is `done` or `failed`. `scanning`: poll.
- The export's size is the one the replay already learned from
  `getPipelineDataSource`; it is not fetched again for this.
- Converts each label to replay time: `t - first_t`.

The tab (`SidebarTabs`, a `LabelsPanel` component, `SidebarTab` gains
`'labels'`):

- Visible only while the Pipeline output tab is the active surface AND its
  replay has found data (`state === 'ready'`). The Pipeline output tab exists
  on every single-video project, plain uploads included, so without the second
  condition most projects would show a Labels tab with nothing behind it. While
  the replay loads, has no data, or failed, there is no Labels tab; it appears
  once the pitch does. Leaving the Pipeline output tab (or losing the ready
  state) while Labels is selected shows Annotations, derived the same way
  `activeSidebarPanel` already derives it, without overwriting the stored choice.
- Share-link viewers get the Labels tab too. Today they get no tab bar at all,
  because History is their only other tab and it is hidden from them
  (`showHistoryTab`). So the tab bar shows whenever at least one tab beside
  Annotations is available: for them, Annotations and Labels, without History.
  `SidebarTabs` takes the tabs to show rather than a fixed list.
- Scanning: a spinner and "Finding labels in this match…"; the tab name carries
  a small spinner.
- Done with labels: one row per label, in time order: the time in the timeline's
  format, then the label text as the pitch's bottom-left text shows it (the
  `action_type` as the export has it).
- Done with none: "No human labels in this match."
- Failed: a short message and "Try again", which claims a new scan.
- Click: seek to `max(0, time - 5)`, then play. The clicked row stays marked
  until another is clicked. If drawing mode is on, clicking a label ends it
  first, as playing mid-stroke would move the frame under the stroke. Rows are
  disabled until the replay is ready, so a click is never dropped.

## Calls I made (correct any)

- Label text shown exactly as the export writes it (`EventType.THROW_IN`,
  `Stop Play`), so a row matches the text on the pitch.
- Only labels with an empty type are left out; `"None"` is listed, because the
  pitch shows it.
- The Labels tab appears only once the replay has found data, not on every
  project's Pipeline output tab.
- Share-link viewers, signed in or not, get the tab and can start the first
  scan (the user's decision; the mechanics are mine).
- The scan starts on first opening the Pipeline output tab, not on opening the
  Labels tab, so the list is usually ready by the time you look.
- Clicking a label ends drawing mode.

## Left to the builder

- Exact names, the polling interval, the time format helper to reuse, the claim
  function's SQL, and how the shared function code is laid out (keeping in mind
  that Netlify treats each top-level entry of `netlify/functions` as a
  function).
- How the scanner reuses `readRecord`'s timestamp rule across the TypeScript app
  and the CommonJS function, provided the two cannot drift (one implementation,
  or a test that runs both over the same records).

## Constraints

- Work happens on `feat/replay-labels` from master, in
  `.claude/worktrees/replay-labels`. The main checkout's uncommitted
  `feat/replay-diagnostics` work is left alone.
- Built and verified against production (the user's decision, 2026-11-30). The
  local app has no database of its own; `.env` points at production.
  - The migration is applied to production mid-build, as soon as it is
    written and tested. It only adds a table nothing in the live app reads,
    so perspecto.ai does not change. The generated types are then regenerated
    from production, so no pending-types stopgap is needed.
  - The user puts `SUPABASE_SERVICE_ROLE_KEY` in the local `.env`
    (gitignored, never committed, never printed).
  - Locally, the scan gets its presigned URL through the live `aws-storage`
    proxy on perspecto.ai (the recipe in the memory notes on reaching live
    match data from localhost), since the local `AWS_STORAGE_API_KEY` is
    revoked. It writes the real City vs PSG row into production.
- Deploying perspecto.ai and pushing remain separate steps, done only when the
  user asks. Shipping then needs two manual steps: set
  `SUPABASE_SERVICE_ROLE_KEY` on Netlify, deploy.
- Plain `npm run dev` runs no functions. Local end-to-end runs the function
  through `netlify dev` or a thin local stand-in that calls the same handler.

## Verification

- Unit tests: the scanner over chunked input (lines split across chunks, a
  human label on a player's `actions` that must be ignored, malformed types,
  multi-frame runs, URL expiry and resume), the claim rules, the composable's
  states, and the tab (rows, empty, scanning, failed, click seeks to `t - 5` and
  plays, the drawing-mode case).
- The scanner over the real February export
  (`~/projects/football-visualisation/data.jsonl`): no human labels, so an empty
  list and the right `first_t`. Over a synthetic export with human labels, and
  over the live City vs PSG export through the local relay, to see a real list.
- Against production: the access rules checked with a rolled-back dry run as
  `authenticated` and `anon` (a non-owner can read; `anon` reads a public
  video's labels and not a private one's; nobody but the service role can
  write).
- The share path, signed out: a second dev server with
  `VITE_DEV_AUTH_BYPASS=false` on a share link to the City vs PSG match. The
  old share fixtures were deleted on 2026-10-19, so this needs a share link (and
  a public video) in production; creating one is a production change the user
  is asked about first.
- In the app, on the real City vs PSG match: open it with no row yet, watch the
  first scan's spinner (tab and tab name), see the list fill, click labels and
  confirm each animation plays as the replay runs into it. Reopen and confirm
  the list is instant. Held to the pixel-level UI bar, in light and dark.
