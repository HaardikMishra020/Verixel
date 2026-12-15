import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scoreDocument, type DocumentScore, type ExtractionOutput, type KnownAnswer } from "./scorer.js";

/**
 * Score one run of the test set: known answers from <dir>/known-answers, outputs from
 * <dir>/outputs (or outputs-<run>). A known answer with no output scores as all missing.
 */
export function scoreRun(dir: string, run?: string): DocumentScore[] {
  const knownDir = join(dir, "known-answers");
  const outDir = join(dir, run ? `outputs-${run}` : "outputs");
  const files = existsSync(knownDir) ? readdirSync(knownDir).filter((f) => f.endsWith(".json")) : [];
  return files.map((f) => {
    const known = JSON.parse(readFileSync(join(knownDir, f), "utf8")) as KnownAnswer;
    const outPath = join(outDir, f);
    const out: ExtractionOutput = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : { id: known.id, fields: {}, rows: [] };
    return scoreDocument(known, out);
  });
}
