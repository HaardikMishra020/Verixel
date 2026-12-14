-- Arithmetic checks are exact by default: a one-paisa tolerance let a misread last digit
-- pass silently in the error-injection test (packages/core/test/profile.test.ts).
INSERT INTO settings (key, version, value, changed_by)
SELECT 'checks.money_tolerance_paise', coalesce(max(version), 0) + 1, '0', 'migration 002'
FROM settings WHERE key = 'checks.money_tolerance_paise';
