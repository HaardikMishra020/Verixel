import { describe, expect, it } from "vitest";
import { formatPaise, parseDate, parseIfsc, parseMoney, parsePan, readTyped, signedPaise } from "../src/index.js";

const paise = (s: string) => {
  const r = parseMoney(s);
  if (!r.ok) throw new Error(r.reason);
  return signedPaise(r);
};

describe("money", () => {
  it.each([
    ["1,23,456.78", 12345678],
    ["12,34,56,789.00", 123456789_00],
    ["1,234,567.89", 123456789],
    ["1234.5", 123450],
    ["₹ 5,000.00", 500000],
    ["Rs. 500", 50000],
    ["INR 1,00,000", 10000000],
    ["0.75", 75],
    [".75", 75],
    ["23,121.13", 2312113],
  ])("reads %s", (text, expected) => expect(paise(text)).toBe(expected));

  it.each([
    ["1,234.00 Dr", -123400],
    ["1,234.00Cr", 123400],
    ["1,234.00 CR.", 123400],
    ["Dr 500.00", -50000],
    ["(1,234.00)", -123400],
    ["-1,234.00", -123400],
    ["1,234.00-", -123400],
    ["(500.00) Dr", 50000],
  ])("reads direction in %s", (text, expected) => expect(paise(text)).toBe(expected));

  it.each(["", "abc", "1,2,3", "12,3456.00", "1.234", "1,234.567", "1,23,4567"])("rejects %j", (text) => {
    expect(parseMoney(text).ok).toBe(false);
  });

  it("formats with Indian grouping", () => {
    expect(formatPaise(12345678)).toBe("1,23,456.78");
    expect(formatPaise(123456789_00)).toBe("12,34,56,789.00");
    expect(formatPaise(-50)).toBe("-0.50");
    expect(formatPaise(99900)).toBe("999.00");
  });

  it("reads debit/credit columns as absolute amounts", () => {
    expect(readTyped("money", "1,000.00 Dr", { absolute: true })).toEqual({ ok: true, value: 100000 });
  });
});

describe("date", () => {
  it.each([
    ["05/04/2024", "2024-04-05"],
    ["5-4-2024", "2024-04-05"],
    ["05.04.24", "2024-04-05"],
    ["05-Apr-2024", "2024-04-05"],
    ["05 APR 24", "2024-04-05"],
    ["5 April 2024", "2024-04-05"],
    ["05-Sept-2024", "2024-09-05"],
    ["Apr 5, 2024", "2024-04-05"],
    ["2024-04-05", "2024-04-05"],
    ["29/02/2024", "2024-02-29"],
  ])("reads %s day-first", (text, iso) => expect(parseDate(text)).toEqual({ ok: true, iso }));

  it.each(["31/04/2024", "29/02/2023", "13/13/2024", "05-Foo-2024", "yesterday"])("rejects %s", (text) => {
    expect(parseDate(text).ok).toBe(false);
  });
});

describe("formats", () => {
  it("checks IFSC", () => {
    expect(parseIfsc("hdfc0001234")).toEqual({ ok: true, value: "HDFC0001234" });
    expect(parseIfsc("HDFC1001234").ok).toBe(false);
  });
  it("checks PAN", () => {
    expect(parsePan("ABCDE1234F").ok).toBe(true);
    expect(parsePan("ABCD1234F").ok).toBe(false);
  });
});
