-- pipeline_label_scans: the human labels in a pipeline export, found once and
-- shared by everyone (2026-11-30).
--
-- The editor's Labels tab lists every human label in a match beside the 2D
-- replay. No list of them exists anywhere: each one sits inside the per-frame
-- records of the export (`state.actions`), which runs to about 900 MB for a
-- full match, and the replay only ever reads the ten seconds it is showing.
-- So a Netlify background function (pipeline-labels-background) reads the
-- whole export once per version of the file and stores the list here.
--
-- One row per export, holding the whole list as jsonb: a match carries a few
-- hundred human labels at most, the list is always read whole and always
-- replaced whole, so a row per label would only add partial states.
--
-- Design: docs/superpowers/specs/2026-11-30-replay-labels-list-design.md
--
-- Idempotent: safe to run twice.

BEGIN;

CREATE TABLE IF NOT EXISTS public.pipeline_label_scans (
    -- The output video id: the `aws:` video id without its prefix. Not a
    -- reference to videos.id, because the labels belong to the export, and a
    -- videos row can be deleted and made again for the same export. Held to
    -- the shape the storage function accepts.
    "pipelineId" text PRIMARY KEY CHECK ("pipelineId" ~ '^[A-Za-z0-9_-]+$'),
    -- Which claim the row belongs to. A scan writes its result only while its
    -- own claim stands, so a scan taken for dead and claimed again cannot
    -- overwrite the newer one when it finally finishes.
    "scanId" uuid NOT NULL,
    -- Size and ETag of the export the scan read: together, the file version.
    "objectSize" bigint NOT NULL CHECK ("objectSize" >= 0),
    "objectEtag" text,
    status text NOT NULL CHECK (status IN ('scanning', 'done', 'failed')),
    "startedAt" timestamptz NOT NULL DEFAULT now(),
    "finishedAt" timestamptz,
    -- `t` of the export's first record: the replay's clock starts there, so a
    -- label's time on that clock is its `t` minus this.
    "firstT" double precision,
    -- [{ t, frameCount, action }], in file order; `action` is the label
    -- object exactly as the export has it.
    labels jsonb NOT NULL DEFAULT '[]'::jsonb,
    -- Why a scan failed, for developers. Never holds a URL.
    error text
);

-- Read: whoever can see the pipeline video can read its labels, signed in or
-- on a share link. The EXISTS runs under the caller's own role, so the videos
-- policies decide, and nobody reads the labels of a video they cannot see.
--
-- Write: no policy at all. Only the scan function writes, with the service
-- role, which bypasses RLS.
ALTER TABLE public.pipeline_label_scans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Viewers of a pipeline video can read its labels" ON public.pipeline_label_scans;
CREATE POLICY "Viewers of a pipeline video can read its labels" ON public.pipeline_label_scans
    FOR SELECT TO anon, authenticated
    USING (EXISTS (
        SELECT 1 FROM public.videos v
        WHERE v."videoId" = 'aws:' || pipeline_label_scans."pipelineId"
    ));

-- Claim a scan: one statement, so two viewers opening the same unscanned
-- match at once cannot both start one. Returns the new scanId, or NULL when
-- there is nothing to do: a scan is running, or the list is already there for
-- this version of the export.
--
-- A scan may be (re)claimed when there is no row, the last one failed, the
-- list is for another version of the export (a different size, or a
-- different ETag where both are known), or a scan has been running for more
-- than 16 minutes. Netlify stops a background function at 15, so by then it
-- is dead.
CREATE OR REPLACE FUNCTION public.claim_pipeline_label_scan(
    p_pipeline_id text,
    p_object_size bigint,
    p_object_etag text
) RETURNS uuid
LANGUAGE sql
SET search_path = public
AS $$
    INSERT INTO public.pipeline_label_scans AS s
        ("pipelineId", "scanId", "objectSize", "objectEtag", status, "startedAt")
    VALUES (p_pipeline_id, gen_random_uuid(), p_object_size, p_object_etag, 'scanning', now())
    ON CONFLICT ("pipelineId") DO UPDATE
        SET "scanId" = EXCLUDED."scanId",
            "objectSize" = EXCLUDED."objectSize",
            "objectEtag" = EXCLUDED."objectEtag",
            status = 'scanning',
            "startedAt" = now(),
            "finishedAt" = NULL,
            error = NULL
        WHERE s.status = 'failed'
           OR (s.status = 'scanning' AND s."startedAt" < now() - interval '16 minutes')
           OR (s.status = 'done' AND (
                  s."objectSize" <> EXCLUDED."objectSize"
               OR (s."objectEtag" IS NOT NULL AND EXCLUDED."objectEtag" IS NOT NULL
                   AND s."objectEtag" <> EXCLUDED."objectEtag")))
    RETURNING s."scanId";
$$;

REVOKE ALL ON FUNCTION public.claim_pipeline_label_scan(text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pipeline_label_scan(text, bigint, text) TO service_role;

COMMIT;
