-- Preserve every historical lead, note, and email when legacy duplicate submission_id values exist.
-- Keep the earliest lead (MIN(id)) with its original submission_id so future retries return the
-- original lead ID, and clear submission_id on later duplicate copies so the unique index can build.
UPDATE leads
SET submission_id = NULL
WHERE submission_id IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id)
    FROM leads
    WHERE submission_id IS NOT NULL
    GROUP BY submission_id
  );

-- Enforce uniqueness for non-null submission IDs while allowing multiple NULL values.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id_unique
  ON leads (submission_id)
  WHERE submission_id IS NOT NULL;
