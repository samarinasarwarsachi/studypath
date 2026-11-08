-- StudyPath: accept real AND dummy DOIs while the app is being built. Idempotent.
-- To go back to real DOIs only, replace the CHECK below with the pattern from migration 001
-- and set DOI_STRICT=1 in backend/.env (and VITE_DOI_STRICT=1 in frontend/.env).
ALTER TABLE resources DROP CONSTRAINT IF EXISTS resources_doi_check;
ALTER TABLE resources DROP CONSTRAINT IF EXISTS resources_doi_relaxed;
ALTER TABLE resources ADD CONSTRAINT resources_doi_relaxed
  CHECK (doi IS NULL OR (char_length(doi) BETWEEN 3 AND 200 AND doi !~ '\s'));