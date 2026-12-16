import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// CI runs tests before building. Build a private copy so a pre-existing dist/
// cannot hide a missing bundle, and the test never cleans a developer's dist/.
const root = resolve(__dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "nodeon wasm cli "));
const project = join(scratch, "compiler");
const cli = join(project, "bin/nodeon-self.js");

beforeAll(() => {
  for (const item of ["src", "bootstrap", "scripts/build.js", "bin/nodeon-self.js", "bin/nodeon.js"]) {
    cpSync(join(root, item), join(project, item), { recursive: true });
  }
  const output = execFileSync(process.execPath, ["scripts/build.js", "--verify"], {
    cwd: project,
    env: { ...process.env, NODE_PATH: join(root, "node_modules") },
    stdio: "pipe",
    timeout: 90_000, encoding: "utf8",
  });
  expect(output).toContain("Fixpoint verified");
}, 95_000);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function invoke(entry: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd: scratch, encoding: "utf8", timeout: 15_000,
    env: { ...process.env, NODEON_CACHE: "none" },
  });
  if (result.error) throw result.error;
  return result;
}

const run = (...args: string[]) => invoke(cli, ...args);

it("runs the standalone smoke example and supports the deprecated binary", () => {
  const example = join(root, "examples/hello.no");
  const result = run("run", example);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Hello Ismael");
  expect(result.stdout).toContain("x = 3");
  const legacy = join(project, "bin/nodeon.js");
  const version = invoke(legacy, "--version");
  expect(version.status, version.stderr).toBe(0);
  expect(version.stdout).toBe(run("--version").stdout);
  const oldBuild = invoke(legacy, "build", example, "hello.js");
  expect(oldBuild.status, oldBuild.stderr).toBe(0);
  expect(readFileSync(join(scratch, "hello.js"), "utf8")).toContain("greet(");
}, 30_000);

describe("nodeon build --wasm", () => {
  it("advertises the target and builds a standalone module by default", () => {
    expect(run("--help").stdout).toContain("--wasm");
    writeFileSync(join(scratch, "calc.no"), "export fn add(a,b) { return a + b }");
    const result = run("build", "--wasm", "calc.no");
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(scratch, "calc.js"))).toBe(false);
    const module = new WebAssembly.Module(readFileSync(join(scratch, "calc.wasm")));
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { add } = new WebAssembly.Instance(module).exports;
    expect((add as Function)(19, 23)).toBe(42);
  });

  it("builds the checked core as a memoryless module without losing numeric precision", () => {
    const name = "wide.no";
    writeFileSync(join(scratch, name), "fn main(): number = 2147483648 + 1");
    const result = run("build", "--wasm", "--portable", name);
    expect(result.status, result.stderr).toBe(0);
    const module = new WebAssembly.Module(readFileSync(join(scratch, "wide.wasm")));
    expect(WebAssembly.Module.exports(module)).toEqual([{ name: "main", kind: "function" }]);
    expect((new WebAssembly.Instance(module).exports.main as Function)()).toBe(2147483649);
    expect(run("build", "--portable", name).stderr).toContain("--portable requires --wasm");
  }, 15_000);

  it("runs the sample from outside the checkout with explicit output paths", () => {
    const input = join(root, "examples/life.no");
    for (const args of [["--wasm", input, "out file.wasm"], [input, "out file.js"]]) {
      const result = run("build", ...args);
      expect(result.status, result.stderr).toBe(0);
    }
    const js = readFileSync(join(scratch, "out file.js"), "utf8");
    const simulate = new Function(js + "\nreturn simulate;")();
    const module = new WebAssembly.Module(readFileSync(join(scratch, "out file.wasm")));
    const wasm = new WebAssembly.Instance(module).exports.simulate as Function;
    expect([simulate(1), wasm(1), simulate(16), wasm(16)]).toEqual([3, 3, 4, 4]);
  });

  it("refuses bad source and flags without replacing an earlier artifact or the input", () => {
    const target = join(scratch, "bad.wasm");
    const input = join(scratch, "bad.no");
    writeFileSync(target, "previous output");
    for (const source of ["fn f(){ return 1 ?? 2 }", "fn broken() { let x = }"]) {
      writeFileSync(input, source);
      const result = run("build", "--wasm", "bad.no");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("bad.no");
      expect(readFileSync(target, "utf8")).toBe("previous output");
      expect(readFileSync(input, "utf8")).toBe(source);
    }

    const valid = "fn f() { return 7 }";
    writeFileSync(input, valid);
    for (const args of [[], ["missing.no"], ["bad.no", "bad.no"],
      ["bad.no", "--prod"], ["--map", "bad.no"], ["bad.no", "x.wasm", "extra"]]) {
      expect(run("build", "--wasm", ...args).status).toBe(1);
    }
    expect(readFileSync(target, "utf8")).toBe("previous output");
    expect(readFileSync(input, "utf8")).toBe(valid);
    expect(existsSync(join(scratch, "bad.js"))).toBe(false);
  }, 30_000);
});

// These constructs occur in the compiler's own implementation. A stable
// bundle hash is not enough if both generations emit the same wrong program.
describe("self-hosted JS after a cold fixpoint build", () => {
  it.each([
    ["block-local bindings",
      "fn compute(flag) {\n  if flag { let x = 1\n    x = x + 1 } else { let x = 3\n    x = x + 4 }\n  let x = 5\n  return x\n}",
      "[compute(true), compute(false)]", [5,5]],
    ["object spreads, callbacks and contextual property names",
      "interface Item { type: string, value: number }\nfn transform(i: Item) {\n  const items = [i].map((p) => ({...p, value:p.value + 1}))\n  return items.filter(fn(p) { p.value > 3 }).map(fn(p) = p.type)\n}",
      "transform({type:\"ok\",value:3})", ["ok"]],
    ["a named callback as a value",
      "fn make(n) { return fn add(x) { return x + n } }",
      "make(2)(3)", 5],
    ["both Unicode escapes and literal braces",
      "fn label(n) { return \"{\" + \"\\u0041\\u{1F642}\" + \" {n}\" + \"}\" }",
      "label(7)", "{A🙂 7}"],
  ] as const)("executes %s", (_, source, expression, expected) => {
    const input = join(scratch, "compiler-case.no");
    const output = join(scratch, "compiler-case.js");
    writeFileSync(input, source);
    const result = run("build", input, output);
    expect(result.status, result.stderr).toBe(0);
    const js = readFileSync(output, "utf8");
    expect(new Function('"use strict";\n' + js + '\nreturn ' + expression)()).toEqual(expected);
  }, 15_000);
});

describe("nodeon build --native", () => {
  const rustc = process.env.RUSTC || "rustc";
  const rustAvailable = spawnSync(rustc, ["--version"], { timeout: 10_000 }).status === 0;
  const requireRust = process.env.NODEON_REQUIRE_RUST === "1";

  it("advertises native and rejects conflicting targets and unsafe output paths", () => {
    expect(run("--help").stdout).toContain("--native");
    for (const flags of [
      ["--native"], ["--native", "--native", "native.no"], ["--native", "--wasm", "native.no"],
      ["--native", "--map", "native.no"], ["--native", "--portable", "native.no"], ["--native", "input.js"], ["--native", "native.no", "native.no"],
    ]) {
      const result = run("build", ...flags);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/usage|requires/i);
    }
  });

  it("validates source before invoking rustc and preserves output on a toolchain error", () => {
    const source = join(scratch, "rejected.no");
    const artifact = join(scratch, "keep native");
    writeFileSync(artifact, "old artifact");
    const rejected = "fn main(): number = 'not a number'";
    writeFileSync(source, rejected);
    const unavailable = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
      cwd: scratch, encoding: "utf8", timeout: 10_000,
      env: { ...process.env, RUSTC: join(scratch, "missing rustc"), NODEON_CACHE: "none" },
    });

    const bad = unavailable("build", "--native", source, artifact);
    expect(bad.status, bad.stderr).toBe(1);
    expect(bad.stderr).toContain("number and boolean literals");
    expect(readFileSync(source, "utf8")).toBe(rejected);
    expect(readFileSync(artifact, "utf8")).toBe("old artifact");

    writeFileSync(source, "fn main(): number = 4");
    const result = unavailable("build", "--native", source, artifact);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("rustc not found");
    expect(readFileSync(artifact, "utf8")).toBe("old artifact");
  });

  it.skipIf(!rustAvailable && !requireRust)("keeps grouped operators and signed zero across the CLI targets", () => {
    const source = join(scratch, "grouped.no");
    writeFileSync(source, [
      "fn main(x: number): number {",
      "  if x == 0 { return 1 / x }",
      "  if !(x > 0) { return -(x + 2) }",
      "  return -(-x)",
      "}",
    ].join("\n"));
    for (const flags of [[], ["--wasm", "--portable"], ["--native"]]) {
      const result = run("build", ...flags, source);
      expect(result.status, result.stderr).toBe(0);
    }
    const binary = join(scratch, process.platform === "win32" ? "grouped.exe" : "grouped.native");
    const js = new Function(readFileSync(join(scratch, "grouped.js"), "utf8") + "\nreturn main;")();
    const module = new WebAssembly.Module(readFileSync(join(scratch, "grouped.wasm")));
    const wasm = new WebAssembly.Instance(module).exports.main as (n: number) => number;
    for (const [arg, expected] of [["0", Infinity], ["-0", -Infinity], ["3", 3], ["-7", 5]] as const) {
      const native = spawnSync(binary, [arg], { encoding: "utf8", timeout: 5000 });
      expect(native.status, native.stderr).toBe(0);
      expect([js(Number(arg)), wasm(Number(arg)), Number(native.stdout.trim())])
        .toEqual([expected, expected, expected]);
    }
  }, 50_000);

  it.skipIf(!rustAvailable && !requireRust)("builds and runs the same kernel on JS, WASM and native", () => {
    expect(rustAvailable, "Set RUSTC to a working host Rust compiler").toBe(true);
    const input = join(root, "examples/native-fractal.no");
    const binary = join(scratch, process.platform === "win32" ? "fractal native.exe" : "fractal native");
    for (const args of [[input, "fractal.js"], ["--wasm", "--portable", input, "fractal.wasm"], ["--native", input, binary]]) {
      const result = run("build", ...args);
      expect(result.status, result.stderr).toBe(0);
    }
    const js = new Function(readFileSync(join(scratch, "fractal.js"), "utf8") + "\nreturn main;")();
    const module = new WebAssembly.Module(readFileSync(join(scratch, "fractal.wasm")));
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const main = new WebAssembly.Instance(module).exports.main as (n: number, x: number) => number;
    for (const [side, shift, expected] of [[0, 0, 0], [1, 0, 1], [8, 0, 1882], [19, -0.5, 8531], [160, 0.015625, 645950]]) {
      const native = spawnSync(binary, [String(side), String(shift)], { encoding: "utf8", timeout: 5000 });
      expect(native.status, native.stderr).toBe(0);
      expect([js(side, shift), main(side, shift), Number(native.stdout.trim())])
        .toEqual([expected, expected, expected]);
    }
    for (const args of [[], ["1", "0", "extra"], ["NaN", "0"], ["1", "Infinity"], ["bad", "0"]]) {
      const native = spawnSync(binary, args, { encoding: "utf8", timeout: 5000 });
      expect(native.status, native.stderr).toBe(2);
      expect(native.stderr).toContain("Nodeon native");
      expect(native.stdout).toBe("");
    }
  }, 50_000);
});
