import { describe, expect, it } from "vitest";
import { bankStatement, maskForLog, maskSensitive, maskText, sensitiveValues, type ExtractedDocument } from "../src/index.js";

const v = (raw: string) => ({ raw, value: raw, grounding: ["e"], page: 1 });
const doc: ExtractedDocument = {
  documentType: "bank_statement", version: 1, profileState: "trusted", rows: [],
  fields: { account_number: v("0000 1234 5678"), account_holder: v("Asha  Rao"), ifsc: v("SYNB0001234") },
};

describe("masking sensitive fields", () => {
  it("takes the values of fields the definition marks sensitive, and only those", () => {
    expect(sensitiveValues(doc, bankStatement)).toEqual([
      { field: "account_number", text: "0000 1234 5678" }, { field: "account_holder", text: "Asha  Rao" },
    ]);
  });

  it("masks known values ignoring case and spacing, then digit runs and e-mails; amounts stay", () => {
    const known = sensitiveValues(doc, bankStatement);
    expect(maskSensitive("NEFT CR from ASHA RAO a/c 0000 1234 5678 asha@example.com 12,500.00", known))
      .toBe("NEFT CR from [account_holder] a/c [account_number] [email] 12,500.00");
    expect(maskText("A/C 000012345678")).toBe("A/C XXXXXXXX5678");
    expect(maskForLog("document failed: account 000012345678")).toBe("document failed: account XXXXXXXX5678");
  });
});
