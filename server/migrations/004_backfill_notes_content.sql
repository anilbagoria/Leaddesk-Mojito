-- Backfill legacy notes missed by migration 003 (which filtered `content IS NOT NULL`).
-- Only populate rows where content is still NULL and body has data.
UPDATE notes SET content = body WHERE content IS NULL AND body IS NOT NULL;
