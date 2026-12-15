import type { Pattern, DocumentTypeDefinition, ValueType } from "../definition.js";
import type { ExtractedDocument, ExtractedValue, Row } from "../document.js";
import type { Token } from "../model.js";
import type { LayoutProfile } from "../profile/schema.js";
import type { CheckFn, CheckResult, CheckSettings } from "../checks/types.js";
import type { StatementFacts } from "../checks/cross.js";

/**
 * A pattern is the shape a family of documents shares (build plan: ledger, fields, hierarchy,
 * clauses). It brings what the generic engine cannot know: its checks, how a table row's cells
 * become values, and checks against other documents. A new document type picks a pattern; only a
 * new pattern changes engine code.
 */
export interface PatternModule {
  name: Pattern;
  /** Whether a definition of this pattern must have a table. */
  needsTable: boolean;
  /** The pattern's checks, by id ("ledger.balance_chain"); a definition lists the ones it wants. */
  checks: Record<string, CheckFn>;
  /**
   * Turn one table row's cells into values. Without it, each definition column is read by its type.
   * `typed` reads tokens as a type; `cell` gives a column's tokens.
   */
  typeRow?: (ctx: {
    cell: (name: string) => Token[] | undefined;
    typed: (type: ValueType, tokens: Token[] | undefined, opts?: { absolute?: boolean }) => ExtractedValue;
    profile: LayoutProfile;
    def: DocumentTypeDefinition;
    page: number;
  }) => Row;
  /** Checks against other documents of the same kind (ledger: statements of the same account). */
  crossDocument?: (doc: ExtractedDocument, others: StatementFacts[], settings: CheckSettings) => CheckResult[];
}
