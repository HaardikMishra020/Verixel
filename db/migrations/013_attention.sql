-- Checks across statements (Phase 5.6): "attention" is a result that needs a person without being a failure
-- (a gap between statement periods, an overlap, a transaction on two statements).
ALTER TABLE check_results DROP CONSTRAINT IF EXISTS check_results_outcome_check;
ALTER TABLE check_results ADD CONSTRAINT check_results_outcome_check
  CHECK (outcome IN ('passed','failed','not_applicable','could_not_run','attention'));
