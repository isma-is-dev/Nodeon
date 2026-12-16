import type { Program } from "@ast/nodes";
import { compileToAST } from "@compiler/compile";
import { checkKernel } from "./native/check";
import { emitRustProgram } from "./native/emit-rust";

export function compileToRust(source: string): string {
  // Parsing must not run JS plugins or evaluate comptime expressions.
  const ast: Program & { errors?: SyntaxError[] } = compileToAST(source);
  if (ast.errors?.length) {
    throw new SyntaxError("Nodeon syntax error: " + ast.errors.map(e => e.message).join("; "));
  }
  return emitRustProgram(checkKernel(ast));
}
