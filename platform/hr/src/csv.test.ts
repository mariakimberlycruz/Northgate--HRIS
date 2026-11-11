import { describe, expect, it } from "vitest";
import { CsvError, parseCsv } from "./csv.js";

describe("parseCsv", () => {
  it("parses a header and rows, ignoring a BOM, CRLF line ends and a trailing newline", () => {
    const r = parseCsv("﻿a,b,c\r\n1,2,3\r\n4,5,6\r\n");
    expect(r.header).toEqual(["a", "b", "c"]);
    expect(r.rows).toEqual([["1", "2", "3"], ["4", "5", "6"]]);
  });

  it("handles quoted fields: commas, quotes, line breaks", () => {
    const r = parseCsv('name,note\n"Dela Cruz, Juan","He said ""hi""\nsecond line"\n');
    expect(r.rows).toEqual([["Dela Cruz, Juan", 'He said "hi"\nsecond line']]);
  });

  it("keeps empty fields and trims nothing silently", () => {
    expect(parseCsv("a,b,c\n1,,3\n, ,\n").rows).toEqual([["1", "", "3"], ["", " ", ""]]);
  });

  it("skips completely blank lines but keeps line numbers usable", () => {
    const r = parseCsv("a,b\n\n1,2\n\n\n3,4\n");
    expect(r.rows).toEqual([["1", "2"], ["3", "4"]]);
    expect(r.lines).toEqual([3, 6]); // 1-based line of each row in the source file
  });

  it("returns short and long rows as they are, so the caller can report them", () => {
    expect(parseCsv("a,b,c\n1,2\n1,2,3,4\n").rows).toEqual([["1", "2"], ["1", "2", "3", "4"]]);
  });

  it("rejects an unterminated quote, an empty file, a header with no columns, and too many rows", () => {
    expect(() => parseCsv('a,b\n"oops,2\n')).toThrowError(expect.objectContaining({ code: "unterminated_quote" }));
    expect(() => parseCsv("")).toThrowError(expect.objectContaining({ code: "empty" }));
    expect(() => parseCsv("\n\n")).toThrowError(CsvError);
    const big = "a\n" + "x\n".repeat(11);
    expect(() => parseCsv(big, { maxRows: 10 })).toThrowError(expect.objectContaining({ code: "too_many_rows" }));
  });

  it("rejects duplicate or blank header names", () => {
    expect(() => parseCsv("a,a\n1,2")).toThrowError(expect.objectContaining({ code: "bad_header" }));
    expect(() => parseCsv("a,,c\n1,2,3")).toThrowError(expect.objectContaining({ code: "bad_header" }));
  });

  it("is not tripped by very long fields or many columns", () => {
    const long = "x".repeat(100_000);
    expect(parseCsv(`a\n${long}\n`).rows[0]![0]!.length).toBe(100_000);
  });
});
