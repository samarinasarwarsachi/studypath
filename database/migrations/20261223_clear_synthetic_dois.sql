BEGIN;

-- 10.5555/sp.* identifiers were synthetic application placeholders, not
-- registered Crossref DOIs. Remove them rather than presenting them as real.
UPDATE public.resources
SET doi = NULL
WHERE lower(doi) LIKE '10.5555/sp.%';

COMMIT;
