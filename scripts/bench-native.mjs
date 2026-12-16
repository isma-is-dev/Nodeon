// Measure complete invocations of real CLI artifacts, not just codegen.
// No timing assertions: shared runners are noisy, and correctness is independent.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(root, "bin", "nodeon-self.js");
const source = join(root, "examples", "native-fractal.no");
const rustSource = join(root, "examples", "native-fractal-reference.rs");
const rustc = process.env.RUSTC || "rustc";
const side = Number(process.argv[2] ?? "1536");
const rounds = Number(process.argv[3] ?? "7");
const shift = 0.03125;
if (process.argv.length > 4 || !Number.isInteger(side) || side < 1 || side > 4096 ||
    !Number.isInteger(rounds) || rounds < 3 || rounds > 31) {
  console.error("Usage: npm run bench:native -- [side 1..4096] [rounds 3..31]");
  process.exitCode = 1;
} else {
  benchmark();
}

function benchmark() {
  const dir = mkdtempSync(join(tmpdir(), "nodeon-bench-"));
  const js = join(dir, "fractal.js");
  const jsRunner = join(dir, "run-js.cjs");
  const wasm = join(dir, "fractal.wasm");
  const wasmRunner = join(dir, "run-wasm.cjs");
  const suffix = platform() === "win32" ? ".exe" : ".native";
  const native = join(dir, "nodeon" + suffix);
  const reference = join(dir, "reference" + suffix);
  const env = { ...process.env, NODEON_CACHE: "none" };
  const exec = (command, args, timeout = 30_000) =>
    execFileSync(command, args, { cwd: dir, encoding: "utf8", timeout, env, windowsHide: true }).trim();
  const build = (flags, output) => exec(process.execPath, [cli, "build", ...flags, source, output], 150_000);

  try {
    const rustVersion = exec(rustc, ["--version"]);
    build([], js);
    build(["--wasm", "--portable"], wasm);
    build(["--native"], native);
    exec(rustc, [
      "--edition=2021", "-C", "opt-level=3", "-C", "codegen-units=1", "-C", "panic=abort",
      "-C", "strip=symbols", "-o", reference, rustSource,
    ], 150_000);

    // Both Node.js runners load a prebuilt artifact. The trusted JS example
    // generated from this checkout declares main rather than exporting it.
    const runner = [
      'const { readFileSync } = require("node:fs");',
      'const code = readFileSync(process.argv[2]);',
      'const args = process.argv.slice(3).map(Number);',
    ].join("\n");
    writeFileSync(jsRunner, runner + '\nconsole.log(new Function(code.toString() + "\\nreturn main")()(...args));\n');
    writeFileSync(wasmRunner, runner + '\nconsole.log(new WebAssembly.Instance(new WebAssembly.Module(code)).exports.main(...args));\n');

    const targets = [
      { name: "Nodeon JS / Node.js", cmd: process.execPath, args: [jsRunner, js], artifact: js },
      { name: "Nodeon WASM Core / Node.js", cmd: process.execPath, args: [wasmRunner, wasm], artifact: wasm },
      { name: "Nodeon native", cmd: native, args: [], artifact: native },
      { name: "Handwritten Rust -O", cmd: reference, args: [], artifact: reference },
    ];
    function run(target, size, offset) {
      const t0 = performance.now();
      const stdout = exec(target.cmd, [...target.args, String(size), String(offset)]);
      const elapsed = performance.now() - t0;
      assert.match(stdout, /^\d+(?:\.0)?$/, target.name + " must print one nonnegative checksum");
      const checksum = Number(stdout);
      assert.ok(Number.isSafeInteger(checksum), target.name + " checksum is not a safe integer");
      return { checksum, elapsed };
    }

    // Correctness checks also establish that paths and interpreters work before timing.
    for (const [size, offset] of [[0, 0], [1, 0], [8, 0], [19, -0.5], [160, 0.015625], [side, shift]]) {
      const expected = run(targets[3], size, offset).checksum;
      for (const target of targets.slice(0, 3)) {
        const got = run(target, size, offset).checksum;
        assert.equal(got, expected, target.name + " checksum at (" + size + ", " + offset + ")");
      }
    }

    const expected = run(targets[3], side, shift).checksum;
    const startup = measure(0, 0);
    const workload = measure(side, expected);
    console.log("Host: " + platform() + "/" + arch() + " · " + (cpus()[0]?.model ?? "unknown CPU"));
    console.log("Node.js " + process.version + " · V8 " + process.versions.v8 + " · " + rustVersion);
    console.log(side + " × " + side + " pixels · shift " + shift + " · checksum " + expected);
    console.log(rounds + " fresh processes per target; timings include startup and loading, not compilation.");
    console.table(targets.map((target, i) => ({
      target: target.name,
      "artifact bytes": statSync(target.artifact).size,
      "startup p50 ms": +median(startup[i]).toFixed(2),
      "workload p50 ms": +median(workload[i]).toFixed(2),
      "workload range ms": Math.min(...workload[i]).toFixed(2) + "–" + Math.max(...workload[i]).toFixed(2),
    })));

    function measure(size, checksum) {
      const samples = targets.map(() => []);
      // Rotate the running order instead of giving one target every cold turn.
      for (let round = 0; round < rounds; round++) {
        for (let index = 0; index < targets.length; index++) {
          const i = (round + index) % targets.length;
          const result = run(targets[i], size, shift);
          assert.equal(result.checksum, checksum, targets[i].name + " during timing");
          samples[i].push(result.elapsed);
        }
      }
      return samples;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
