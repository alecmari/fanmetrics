-- Stage 3: structured quality + error state for Creative Analysis.
-- Adds the columns the renderer needs to distinguish "validated" from
-- "needs_review" output (substance-checked, not just schema-passing) and
-- to render short, classified error messages instead of raw stderr.
--
-- Additive only — `final_validation_ok` on creative_post_analyses is
-- preserved for backward compatibility with existing readers.

ALTER TABLE creative_post_analyses
  ADD COLUMN quality_status         TEXT;
ALTER TABLE creative_post_analyses
  ADD COLUMN pipeline_validation_ok INTEGER;
ALTER TABLE creative_post_analyses
  ADD COLUMN substance_score        REAL;

ALTER TABLE creative_analysis_jobs
  ADD COLUMN error_info_json        TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_creative_analyses_quality
  ON creative_post_analyses (quality_status);
