import { describe, expect, it } from "vitest";
import { compileToRust } from "@compiler/compile-native";

describe("checked native core", () => {
  it("lowers a typed numeric program without forwarding source identifiers", () => {
    const rust = compileToRust([
      "fn shift(value: number, points: boolean): number {",
      "  if points { return value + 1.5 } else { return -value }",
      "}",
      "fn main(x: number): number = shift(x, true)",
    ].join("\n"));
    expect(rust).toContain("#![forbid(unsafe_code)]");
    expect(rust).toMatch(/fn kernel_0\(mut v_0: f64, mut v_1: bool\) -> f64/);
    expect(rust).toContain("kernel_0(v_0, true)");
    expect(rust).not.toContain("shift");
    expect(compileToRust("fn main(): number = 1e-250")).toContain("1e-250_f64");
  });

  it.each([
    ["fn broken() { let x = }", /syntax error/i],
    ["import fs from 'node:fs'\nfn main(): number = 0", /ImportDeclaration/],
    ["fn main(): number = comptime 1", /ComptimeExpression/],
    ["fn main(): number = '6'", /finite number and boolean/],
    ["fn main(x): number = x", /parameter 'x'/],
    ["fn main(n: number) = n", /return type of 'main'/],
    ["fn main(n: boolean): boolean = n", /define fn main/],
    ["fn main(): number = 2 ?? 3", /unsupported operator/],
    ["fn main(n: number): number {\n  if n { return 0 }\n  return 1\n}", /2:3: expected boolean/],
    ["fn main(n: number): number {\n  if n > 0 { return 1 }\n}", /every path/],
    ["fn main(): number = unknown(1)", /unknown function/],
    ["fn f(n: number): number = n\nfn main(): number = f()", /expects 1 arguments/],
    ["fn main(): number {\n  const n = 1\n  n = 2\n  return n\n}", /cannot assign to const/],
    ["fn main(): number {\n  let n = 1\n  n = true\n  return n\n}", /expected number, got boolean/],
    ["fn main(n: number): number {\n  const n = 1\n  return n\n}", /duplicated or shadows/],
    ["fn main(n: number): number {\n  if n > 0 { let t = n }\n  return t\n}", /unknown local 't'/],
  ])("diagnoses %s rather than emitting a partial program", (source, message) => {
    expect(() => compileToRust(source)).toThrow(message);
  });
});
