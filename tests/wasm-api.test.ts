// Exercise the source-level API, not just the unoptimized IR in wasm.test.ts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileToWasm, compileToWat } from "@compiler/compile-wasm";

function instantiate(source: string) {
  const { wasm, exports } = compileToWasm(source);
  const module = new WebAssembly.Module(wasm);
  expect(exports).toEqual(WebAssembly.Module.exports(module)
    .filter((entry) => entry.kind === "function").map((entry) => entry.name));
  return new WebAssembly.Instance(module, {}).exports;
}

describe("WebAssembly source API", () => {
  it("retains the simulation's writes, including the index calculations", () => {
    const source = readFileSync(resolve(__dirname, "../examples/life.no"), "utf8");
    const { simulate } = instantiate(source);
    expect([0, 1, 2, 3, 4, 8, 16].map((n) => (simulate as Function)(n)))
      .toEqual([0, 3, 4, 4, 4, 4, 4]);
  });

  it("keeps the address type when iterating over records", () => {
    const { total } = instantiate(`fn total() {
      const people = [{v:3}, {v:4}]
      let t = 0
      for p in people { t = t + p.v }
      return t
    }`);
    expect((total as Function)()).toBe(7);
  });

  it("lowers integer interpolation for WebAssembly, not for JS", () => {
    const { label, memory } = instantiate('fn label() { let n = 30\n return `Age: ${n}` }');
    const address = (label as Function)();
    const buffer = (memory as WebAssembly.Memory).buffer;
    const length = new DataView(buffer).getUint32(address, true);
    expect(new TextDecoder().decode(new Uint8Array(buffer, address + 8, length))).toBe("Age: 30");
  });

  it("reports the module's actual function exports after constant hoisting", () => {
    const { add } = instantiate("const k = 7\nfn add(n) { return n + k }");
    expect((add as Function)(3)).toBe(10);
  });

  for (const compile of [compileToWasm, compileToWat]) {
    it(`${compile.name} rejects partial programs and unsupported constructs`, () => {
      expect(() => compile('fn good() {return 1}\nfn bad() {let x = }')).toThrow(/syntax error/i);
      expect(() => compile('fn bad() {return "unfinished }')).toThrow(/syntax error/i);
      expect(() => compile("fn f() { return 1 ?? 9 }")).toThrow(/\?\?/);
      expect(() => compile('fn f() { return !"" }')).toThrow(/posicion de verdad|no puede ocupar/);
      expect(() => compile('import { x } from "./lib.no"\nfn f() { return x }')).toThrow(/import/i);
      expect(() => compile("fn f() { return 1 }\nf()")).toThrow(/top.level/i);
    });
  }
});
