-- Phase 4.4: what the second, independent OCR reading saw when it differs from the first, so the
-- reason ("two readings disagree: 8,340.00 and 3,340.00") survives later rechecks.
ALTER TABLE extracted_values ADD COLUMN IF NOT EXISTS second_reading text;
