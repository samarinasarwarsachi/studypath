-- StudyPath: research-paper fields (used by "Add a paper" and by paper search).
-- Run in the Supabase SQL Editor AFTER schema.sql. Safe to re-run.
INSERT INTO research_fields (name) VALUES
  ('AI/ML'),
  ('Cyber Security'),
  ('Data Science'),
  ('Software Engineering'),
  ('Computer Networks'),
  ('Databases'),
  ('Algorithms & Theory'),
  ('Human-Computer Interaction'),
  ('Robotics'),
  ('Bioinformatics')
ON CONFLICT (name) DO NOTHING;