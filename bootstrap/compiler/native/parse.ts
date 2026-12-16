import type { Program } from "@ast/nodes";
import { compileToAST } from "@compiler/compile";
import { checkKernel } from "./check";
import type { Kernel } from "./kernel";

export function parseKernel(source: string): Kernel {
  // Parsing must not run JS plugins or evaluate comptime expressions.
  const ast: Program & { errors?: SyntaxError[] } = compileToAST(source);
  if (ast.errors?.length) {
    throw new SyntaxError("Nodeon syntax error: " + ast.errors.map(e => e.message).join("; "));
  }
  return checkKernel(ast);
}
