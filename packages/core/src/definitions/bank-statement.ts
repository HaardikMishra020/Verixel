import { defineDocumentType } from "../definition.js";

export const bankStatement = defineDocumentType({
  name: "bank_statement",
  version: 1,
  pattern: "ledger",
  issuerKind: "bank",
  fields: {
    account_number: { type: "account_number", required: true, sensitive: true,
      describe: "The account number, usually near the top", hint: "Often labelled A/c No." },
    account_holder: { type: "string", sensitive: true, describe: "The account holder's name" },
    ifsc: { type: "ifsc", describe: "The branch IFSC code", hint: "11 characters, fifth is zero" },
    period_from: { type: "date", required: true, describe: "First day of the statement period" },
    period_to: { type: "date", required: true, describe: "Last day of the statement period" },
    opening_balance: { type: "money", required: true, hint: "May be labelled Opening Balance or Balance B/F" },
    closing_balance: { type: "money", required: true, hint: "May be labelled Closing Balance or Balance C/F" },
  },
  table: {
    name: "transactions",
    columns: {
      date: "date",
      value_date: "date?",
      narration: "text",
      reference: "text?",
      debit: "money?",
      credit: "money?",
      balance: "money",
    },
  },
  checks: [
    "ledger.balance_chain",
    "ledger.opening_plus_moves_equals_closing",
    "ledger.dates_within_period",
    "ledger.dates_in_order",
    "ledger.no_duplicate_rows",
    { rule: "exactly one of debit, credit per row", compiled: { kind: "exactly_one_of", columns: ["debit", "credit"] } },
  ],
  export: ["xlsx", "csv"],
});

export const DEFINITIONS = { bank_statement: bankStatement } as const;
