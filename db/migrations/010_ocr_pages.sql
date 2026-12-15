-- Phase 4.3: pages read by OCR. A picture page whose words came from OCR has text layer 'ocr'
-- ('none' is a picture that was not read: blank, too poor, or OCR switched off).
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_text_layer_trust_check;
ALTER TABLE pages ADD CONSTRAINT pages_text_layer_trust_check
  CHECK (text_layer_trust IN ('trusted', 'distrusted', 'none', 'unknown', 'ocr'));
