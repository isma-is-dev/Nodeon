# Nodeon Core: native and portable WASM

Nodeon keeps its existing JavaScript target for web and Node.js applications.
The optional **Core** profile checks a small, statically typed subset and
lowers it once to a shared representation. The same operations can then become
an optimized host executable or a memoryless WebAssembly module. This is
not a new syntax, a Rust compatibility layer or a replacement for the JS target.

## Try it

Use a checkout with Node.js 22 or 24, npm, and a working Rust toolchain for the
native build. Rust is **not** needed to build JavaScript or WASM. The native
test run used `rustc 1.85.0`; set `RUSTC` to an absolute executable path if it
is not on `PATH`.

```sh
npm ci --ignore-scripts
npm run build:bootstrap
node bin/nodeon-self.js build --native examples/native-fractal.no fractal.native
./fractal.native 160 0.015625
# 645950.0
node bin/nodeon-self.js build --wasm --portable examples/native-fractal.no fractal.wasm
node -e 'const fs = require("node:fs"); const wasm = new WebAssembly.Module(fs.readFileSync("fractal.wasm")); console.log(new WebAssembly.Instance(wasm).exports.main(160, 0.015625))'
# 645950
```

The native CLI accepts a single file, writes a sibling `.native` file by
default (`.exe` on Windows), and never replaces an existing output after a
failed build. It calls `rustc` directly, without Cargo, external Rust crates or
a shell. The executable does not need Node.js or Rust installed to run; it
does need the appropriate host OS, CPU architecture and system libraries.
Verified in this round: native **Linux x86-64** and portable WASM in V8 and
[Wasmtime](https://bytecodealliance.github.io/wasmtime-py/) 36.0.0 on Linux.
Native Windows, macOS, ARM64, mobile and embedded targets were not tested.

## The portable contract

- `fn main(...): number` is the entry point; all of its arguments are `number`.
  Helper functions use explicit `number` and `boolean` annotations. The
  native executable parses finite numeric arguments and prints the result.
  The portable WASM module exports one function, `main`, with `f64` arguments
  and result, and has no imports, linear memory or WASI requirement.
- `number` is IEEE 754 binary64, even for integer-looking literals. The
  profile implements `+`, `-`, `*`, `/`, numeric comparisons, same-type
  equality, `!` and short-circuiting `&&` / `||`. NaN results are supported;
  no promise is made about NaN payload bits.
- Local `let` and `const` bindings, assignment without changing type, `if` /
  `else`, `while`, direct function calls and returns are supported. A
  single-expression body returns implicitly as in Nodeon JS. There is no
  implicit coercion, binding shadowing or missing return path.
- Imports, arrays, records, closures, strings, async, global initialization,
  generic functions, JS build flags and `comptime` are out of scope. The
  compiler rejects them rather than running a partial program or falling
  back to JS. Even a checked program can run forever or run out of stack.

The validated Core representation has no user-managed memory or foreign
calls. The native emitter generates safe Rust under
[`#![forbid(unsafe_code)]`](https://doc.rust-lang.org/reference/attributes/diagnostics.html#lint-check-attributes)
and only compiler-generated identifiers, with no interpolation of raw user
syntax. The WASM emitter shares the binary encoder but does not guess whether
a number is an `i32` or an address. For example, `2147483648 + 1` stays
`2147483649` in Core. The older `--wasm` backend supports a different set of
functions and memory operations with its own limits. For example, the legacy
WASM tests record a length of four UTF-8 bytes for `"añb"`, while JS counts
three UTF-16 code units. Before adding strings to Core, test both `"añb"`
and `"🚀"` and specify what length and indexing mean across the targets.

## Repeat the comparison

```sh
npm run bench:native -- 1536 9
```

The script builds the exact same
[escape-time checksum](../examples/native-fractal.no) with the public CLI
on all three Nodeon targets, and compiles an independent
[Rust reference](../examples/native-fractal-reference.rs) with the same
[`rustc` optimization flags](https://doc.rust-lang.org/rustc/codegen-options/index.html).
The Rust reference uses integer loop counters and no parallelism. Every
target must match on multiple sizes and shifts before timing. Each timed
run launches a fresh process, and the runner rotates target order.
Timings include startup, engine loading, JIT compilation where applicable,
work and output. They exclude the CLI build and `rustc`. Sizes below are
artifact sizes, excluding host engines and system libraries.

One run on Linux x86-64 (AMD EPYC 9V74, Node 24.24.0, Rust 1.85.0),
1536 × 1536 pixels, nine trials per target. Every target returned **59,350,683**.

| Output | Artifact bytes | Startup p50 (ms) | Workload p50 (ms) | Workload range (ms) |
| --- | ---: | ---: | ---: | ---: |
| Nodeon JS in Node.js | 555 | 132.30 | 412.01 | 291.58–667.68 |
| Nodeon Core WASM in Node.js | 354 | 152.25 | 368.58 | 325.50–626.82 |
| Nodeon native | 412,128 | 4.33 | 235.68 | 172.92–336.03 |
| Handwritten Rust `-O` | 383,456 | 4.00 | 252.46 | 204.08–292.55 |

The startup and artifact-size trade-off is useful. The overlapping runtime
ranges do not establish that Nodeon is faster than Rust, and these are not
measurements of warmed-up JS or of kernel-only throughput. Measure your own
workload on the intended machine.

## Next targets

Define fixed-width integer semantics and overflow rules before optimizing
counters, add bounded buffers with the same safety checks on both targets,
then validate native ARM64 and other host platforms. Keep one numeric contract
and require a cross-target checksum check for every new capability.

```sh
NODEON_REQUIRE_RUST=1 npm test -- tests/native-api.test.ts tests/portable-core.test.ts tests/wasm-cli.test.ts
```
