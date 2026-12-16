import { describe, expect, it } from "vitest";
import { compile } from "@compiler/compile";
import { compileToPortableWasm } from "@compiler/compile-wasm";

function wasm(source: string) {
  const output = compileToPortableWasm(source);
  const module = new WebAssembly.Module(output.wasm);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  expect(WebAssembly.Module.exports(module)).toEqual([{ name: "main", kind: "function" }]);
  return new WebAssembly.Instance(module).exports.main as (...args: number[]) => number;
}

describe("portable numeric core", () => {
  it.each([
    ["2147483648 + 1", 2147483649],
    ["65536 * 65536", 4294967296],
    ["(0 - 2147483648) - 1", -2147483649],
    ["1 / 2", 0.5],
    ["1 / (-0)", -Infinity],
    ["0 / 0", NaN],
    ["-0", -0],
    ["1e-250", 1e-250],
    ["(1.0 / 3.0) * 16777217", (1.0 / 3.0) * 16777217],
  ])("keeps binary64 precision for %s", (expression, expected) => {
    const source = "fn main(): number = " + expression;
    const js = new Function(compile(source, { strict: true }).js + "\nreturn main;")();
    expect(js()).toBe(expected);
    expect(wasm(source)()).toBe(expected);
  });

  it("keeps grouped negation and adjacent signs equivalent to JS", () => {
    const source = [
      "fn main(x: number): number {",
      "  if !(x > 0) { return -(x + 2) }",
      "  return -(-x)",
      "}",
    ].join("\n");
    const js = new Function(compile(source, { strict: true }).js + "\nreturn main;")();
    const portable = wasm(source);
    expect([js(-7), js(3), portable(-7), portable(3)]).toEqual([5, 3, 5, 3]);
  });

  it("uses typed calls, nested bindings and returns out of loops", () => {
    const source = [
      "fn small(n: number): boolean = n <= 0.75",
      "fn main(n: number): number {",
      "  let value = n",
      "  while value > 0.5 {",
      "    if small(value) == true { return value }",
      "    value = value / 2",
      "  }",
      "  return -value",
      "}",
    ].join("\n");
    expect([wasm(source)(3), wasm(source)(8), wasm(source)(-1)]).toEqual([0.75, -0.5, 1]);
    expect(compileToPortableWasm(source).wasm).toEqual(compileToPortableWasm(source).wasm);
  });

  it("does not evaluate a short-circuited boolean expression", () => {
    const source = [
      "fn recur(): boolean = recur()",
      "fn main(n: number): number {",
      "  if n == 0 && recur() { return 100 }",
      "  if n != 0 || recur() { return 5 } else { return 2 }",
      "}",
    ].join("\n");
    expect(wasm(source)(1)).toBe(5);
  });

  it("rejects code outside the checked core", () => {
    expect(() => wasm("fn main(x): number = x")).toThrow(/annotation/);
    expect(() => wasm("fn main(): number = 'cat'")).toThrow(/literals/);
    expect(() => wasm("fn main(): number { return }")).toThrow(/value/);
  });
});
