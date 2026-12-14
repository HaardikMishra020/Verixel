/**
 * The eleven steps a file moves through. Only `investigate` (6) and `second_reading` (8) may call
 * an AI model, and only when no saved layout fits or a page is hard to read. Everything here is a
 * fixed sequence run as background jobs, not an agent.
 */
export const STEPS = [
  "intake",          // 1  stored with hash, duplicates linked, password asked
  "identify",        // 2  split pages, page kinds, document type and issuer, decline unknowns
  "quality_gate",    // 3  page scores, distrust lying text layers
  "document_model",  // 4  words/lines/cells with stable IDs (parser service)
  "match_profile",   // 5  fingerprint → trusted profile means code-only reading
  "investigate",     // 6  AI: propose a profile by element IDs (phase 3)
  "read",            // 7  apply profile; parse money and dates by type
  "second_reading",  // 8  AI/OCR: independent reading on hard pages (phase 4)
  "check",           // 9  run the definition's checks; pin failures
  "suggest_repair",  // 10 single-explanation repairs, never silent (phase 4)
  "review",          // 11 straight through if all Verified (plus audit sample), else queue
] as const;

export type Step = (typeof STEPS)[number];

export interface PipelineJob {
  fileId: string;
  documentId?: string;
  password?: string;
}

export type StepHandler = (job: PipelineJob) => Promise<{ next: Step | "done" | "stop"; note?: string }>;
