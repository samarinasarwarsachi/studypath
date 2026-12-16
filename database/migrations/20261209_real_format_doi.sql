-- StudyPath: turn the old auto-generated DOIs (SP-2026-34E4FB2C) into real DOI format (10.5555/sp.2026.34e4fb2c). Idempotent.
-- Only rows that still have the old SP-<year>-<8 hex> shape are changed. The 8-hex part is kept, so every new value stays unique.
-- The existing CHECK (resources_doi_relaxed) already allows these values (3-200 characters, no spaces).
UPDATE resources
SET doi = '10.5555/sp.' || lower(split_part(doi, '-', 2)) || '.' || lower(split_part(doi, '-', 3))
WHERE doi ~ '^SP-([0-9]{4}|NA)-[0-9A-Fa-f]{8}$'
  AND NOT EXISTS (
    SELECT 1 FROM resources o
    WHERE o.id <> resources.id
      AND lower(o.doi) = '10.5555/sp.' || lower(split_part(resources.doi, '-', 2)) || '.' || lower(split_part(resources.doi, '-', 3))
  );