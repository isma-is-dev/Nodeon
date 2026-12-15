// Run both artifacts emitted by the actual CLI, never the compiler's internal IR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { reference } from "../examples/life-reference.mjs";

const cli = fileURLToPath(new URL("../bin/nodeon-self.js", import.meta.url));
const source = fileURLToPath(new URL("../examples/life.no", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "nodeon-life-"));

function build(output, ...flags) {
  execFileSync(process.execPath, [cli, "build", ...flags, source, output], {
    cwd: scratch, stdio: "inherit", timeout: 30_000,
    env: { ...process.env, NODEON_CACHE: "none" },
  });
  return readFileSync(join(scratch, output));
}

try {
  // life.no is a fixed, trusted example from this checkout, not user input.
  // Its JS functions are local to the script rather than ES module exports.
  const js = build("life.js").toString("utf8");
  const simulateJS = new Function(js + "\nreturn simulate;")();
  const module = new WebAssembly.Module(build("life.wasm", "--wasm"));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const simulateWasm = new WebAssembly.Instance(module).exports.simulate;
  assert.equal(typeof simulateWasm, "function");

  const cases = [0, 1, 2, 3, 4, 8, 16];
  console.log("ticks\tJS\tWASM\treference");
  for (const ticks of cases) {
    const expected = reference(ticks);
    const actual = { js: simulateJS(ticks), wasm: simulateWasm(ticks) };
    console.log([ticks, actual.js, actual.wasm, expected].join("\t"));
    assert.deepEqual(actual, { js: expected, wasm: expected }, `Mismatch after ${ticks} ticks`);
  }
  console.log(`Matched all ${cases.length} inputs on both backends.`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
