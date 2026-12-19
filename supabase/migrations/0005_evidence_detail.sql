-- Persist human-readable evidence detail alongside each evidence row so the
-- incident page can reload the previous investigation's full evidence after
-- a refresh. Older rows keep NULL and render "(evidence detail unavailable)".
alter table public.evidence add column if not exists summary text;
alter table public.evidence add column if not exists similarity double precision;

-- Refresh PostgREST's schema cache so the new columns are visible.
notify pgrst, 'reload schema';
