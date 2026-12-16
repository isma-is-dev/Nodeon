// Source-level, single-module WebAssembly API.
import type { Program } from "@ast/nodes";
import { parseKernel } from "./native/parse";
import { emitKernelWasm } from "./native/emit-wasm";
import { compileToAST } from "@compiler/compile";
import { lowerToWasmIR, emitWasm, compileIRToWasmBinary } from "@compiler/ir/index";
import type { IRModule } from "@compiler/ir/ir-nodes";

export interface WasmCompileResult {
  wasm: Uint8Array;
  /** Diagnostic text for numeric IR, not a disassembly of the binary. */
  wat: string;
  /** Function exports of the binary (not the memory export). */
  exports: string[];
  ir: IRModule;
}

export function compileToWasm(source: string): WasmCompileResult {
  const ast: Program & { errors?: SyntaxError[] } = compileToAST(source);
  if (ast.errors?.length) {
    throw new SyntaxError("Nodeon syntax error: " + ast.errors.map((e) => e.message).join("; "));
  }
  for (const stmt of ast.body) {
    if (stmt.type === "ImportDeclaration" || (stmt.type === "ExportDeclaration" && stmt.source)) {
      throw new Error("WebAssembly: this single-file API cannot resolve imports or re-exports");
    }
    const decl = stmt.type === "ExportDeclaration" ? stmt.declaration : stmt;
    if (!decl || !["FunctionDeclaration", "VariableDeclaration", "ClassDeclaration",
      "InterfaceDeclaration", "TypeAliasDeclaration"].includes(decl.type)) {
      throw new Error(`WebAssembly: unsupported top-level statement (${stmt.type})`);
    }
  }

  // Match the backend's conformance path. The generic optimizer discards
  // diagnostics and address metadata, and its liveness pass does not see
  // operands of WebAssembly-specific instructions such as storeelement.
  const ir = lowerToWasmIR(ast);
  const wasm = compileIRToWasmBinary(ir);
  // The binary emitter hoists literal constants. Nothing executes any
  // remaining globals, so accepting them would silently drop initialization.
  if (ir.globals.length) {
    throw new Error("WebAssembly: unsupported top-level initialization; use a function or literal const");
  }
  // Validate the actual artifact and report what the engine will expose.
  // WAT is a separate, partial emitter and cannot be the source of truth.
  const module = new WebAssembly.Module(wasm);
  const exports = WebAssembly.Module.exports(module)
    .filter((entry) => entry.kind === "function").map((entry) => entry.name);
  return { wasm, wat: emitWasm(ir).wat, exports, ir };
}

export function compileToWat(source: string): string {
  return compileToWasm(source).wat;
}

/** Compile the same strict numeric core accepted by the native target. */
export function compileToPortableWasm(source: string): { wasm: Uint8Array; exports: string[] } {
  const wasm = emitKernelWasm(parseKernel(source));
  const module = new WebAssembly.Module(wasm);
  return { wasm, exports: WebAssembly.Module.exports(module).map(entry => entry.name) };
}
