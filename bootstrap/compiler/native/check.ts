import type { Expression, FunctionDeclaration, Program, SourceLoc, Statement, TypeAnnotation } from "@ast/nodes";
import type { BinaryOperator, Instruction, Kernel, KernelFunction, Scalar, Slot, Value } from "./kernel";

type ParsedFunction = FunctionDeclaration & { loc?: SourceLoc };
type Signature = { id: number; decl: ParsedFunction; parameters: Scalar[]; result: Scalar };

function fail(message: string, loc?: SourceLoc): never {
  const position = loc ? " at " + loc.line + ":" + loc.column : "";
  throw new Error("Native core" + position + ": " + message);
}

function scalar(annotation: TypeAnnotation | undefined, what: string, loc?: SourceLoc): Scalar {
  if (annotation?.kind === "named" && (annotation.name === "number" || annotation.name === "boolean")) {
    return annotation.name;
  }
  return fail(what + " needs a number or boolean annotation", loc);
}

export function checkKernel(program: Program): Kernel {
  const signatures = new Map<string, Signature>();
  for (const statement of program.body) {
    const decl = statement.type === "ExportDeclaration" && !statement.isDefault && !statement.source
      ? statement.declaration : statement;
    if (decl?.type !== "FunctionDeclaration") {
      fail("only top-level functions are supported (found " + statement.type + ")", statement.loc);
    }
    const name = decl.name.name;
    if (signatures.has(name)) fail("duplicate function '" + name + "'", statement.loc);
    if (decl.async || decl.generator || decl.decorators?.length || decl.typeParams?.length) {
      fail("function '" + name + "' must not be async, a generator, decorated or generic", statement.loc);
    }
    const parameters = decl.params.map(param => {
      if (param.pattern || param.defaultValue || param.rest) {
        fail("destructured, default and rest parameters are unsupported", statement.loc);
      }
      return scalar(param.typeAnnotation, "parameter '" + param.name + "'", statement.loc);
    });
    signatures.set(name, {
      id: signatures.size, decl, parameters,
      result: scalar(decl.returnType, "return type of '" + name + "'", statement.loc),
    });
  }

  const entry = signatures.get("main");
  if (!entry || entry.result !== "number" || entry.parameters.some(p => p !== "number")) {
    fail("define fn main(...): number with only number parameters");
  }
  const functions = [...signatures.values()].map(sig => new CheckFunction(signatures, sig).run());
  return { functions, entry: functions[entry.id] };
}

const arithmetic = new Set(["+", "-", "*", "/"]);
const comparison = new Set(["<", "<=", ">", ">="]);

class CheckFunction {
  // Register each name once per function, including in disjoint branches.
  // This avoids silently making shadowing mean something different from JS/WASM.
  private names = new Set<string>();
  private loc?: SourceLoc;

  constructor(private functions: Map<string, Signature>, private sig: Signature) {}

  run(): KernelFunction {
    const { decl, id, result } = this.sig;
    const scope = new Map<string, Slot>();
    this.loc = decl.loc;
    const parameterSlots = decl.params.map((p, i) => this.bind(scope, p.name, this.sig.parameters[i], true));
    let body = decl.body;
    if (body.length === 1 && body[0].type === "ExpressionStatement") {
      body = [{ type: "ReturnStatement", value: body[0].expression, loc: body[0].loc }];
    }
    const checked = this.block(body, scope);
    if (!checked.returns) this.error("function '" + decl.name.name + "' must return a value on every path", decl.loc);
    return { id, parameters: parameterSlots, result, body: checked.code };
  }

  private error(message: string, loc = this.loc): never {
    return fail(message, loc);
  }

  private bind(scope: Map<string, Slot>, name: string, type: Scalar, mutable: boolean): Slot {
    if (this.names.has(name) || this.functions.has(name)) {
      this.error("binding '" + name + "' is duplicated or shadows another name");
    }
    const slot = { id: this.names.size, type, mutable };
    this.names.add(name);
    scope.set(name, slot);
    return slot;
  }

  private local(scope: Map<string, Slot>, name: string): Slot {
    const slot = scope.get(name);
    if (!slot) this.error("unknown local '" + name + "'");
    return slot;
  }

  private expect(value: Value, wanted: Scalar): Value {
    if (value.type !== wanted) this.error("expected " + wanted + ", got " + value.type);
    return value;
  }

  private value(expr: Expression, scope: Map<string, Slot>): Value {
    switch (expr.type) {
      case "Literal":
        if (typeof expr.value === "number" && Number.isFinite(expr.value)) {
          return { kind: "literal", type: "number", value: expr.value };
        }
        if (typeof expr.value === "boolean") {
          return { kind: "literal", type: "boolean", value: expr.value };
        }
        return this.error("only finite number and boolean literals are supported");
      case "Identifier": {
        const slot = this.local(scope, expr.name);
        return { kind: "local", type: slot.type, slot };
      }
      case "BinaryExpression": {
        const left = this.value(expr.left, scope);
        const right = this.value(expr.right, scope);
        const op = expr.operator;
        let type: Scalar;
        let operator: BinaryOperator;
        if (arithmetic.has(op) || comparison.has(op)) {
          this.expect(left, "number");
          this.expect(right, "number");
          type = arithmetic.has(op) ? "number" : "boolean";
          operator = op as BinaryOperator;
        } else if (op === "&&" || op === "||") {
          this.expect(left, "boolean");
          this.expect(right, "boolean");
          type = "boolean";
          operator = op;
        } else if (op === "==" || op === "===" || op === "!=" || op === "!==") {
          this.expect(right, left.type);
          type = "boolean";
          operator = op === "==" || op === "===" ? "==" : "!=";
        } else {
          return this.error("unsupported operator '" + op + "'");
        }
        return { kind: "binary", op: operator, left, right, type };
      }
      case "UnaryExpression": {
        const op = expr.operator;
        if (op !== "-" && op !== "!") return this.error("unsupported unary operator '" + op + "'");
        const type = op === "-" ? "number" : "boolean";
        return { kind: "unary", op, type, arg: this.expect(this.value(expr.argument, scope), type) };
      }
      case "CallExpression": {
        if (expr.callee.type !== "Identifier" || expr.optional || expr.namedArgs?.length) {
          return this.error("only direct calls with positional arguments are supported");
        }
        const sig = this.functions.get(expr.callee.name);
        if (!sig) return this.error("unknown function '" + expr.callee.name + "'");
        if (expr.arguments.length !== sig.parameters.length) {
          this.error("'" + expr.callee.name + "' expects " + sig.parameters.length + " arguments");
        }
        return { kind: "call", type: sig.result, fn: sig.id,
          args: expr.arguments.map((arg, i) => this.expect(this.value(arg, scope), sig.parameters[i])) };
      }
      default:
        return this.error("unsupported expression (" + expr.type + ")");
    }
  }

  private block(statements: Statement[], scope: Map<string, Slot>): { code: Instruction[]; returns: boolean } {
    const code: Instruction[] = [];
    let returns = false;
    for (const stmt of statements) {
      this.loc = stmt.loc || this.sig.decl.loc;
      if (returns) this.error("unreachable statement");
      switch (stmt.type) {
        case "VariableDeclaration": {
          if (stmt.kind === "var") this.error("use let or const, not var");
          const value = this.value(stmt.value, scope);
          if (stmt.typeAnnotation) this.expect(value, scalar(stmt.typeAnnotation, "binding", this.loc));
          const slot = this.bind(scope, stmt.name.name, value.type, stmt.kind === "let");
          code.push({ kind: "bind", slot, value });
          break;
        }
        case "ExpressionStatement": {
          const assignment = stmt.expression;
          if (assignment.type !== "AssignmentExpression" || assignment.left.type !== "Identifier") {
            this.error("expected an assignment to a local binding");
          }
          const slot = this.local(scope, assignment.left.name);
          if (!slot.mutable) this.error("cannot assign to const '" + assignment.left.name + "'");
          const value = this.expect(this.value(assignment.right, scope), slot.type);
          code.push({ kind: "set", slot, value });
          break;
        }
        case "ReturnStatement":
          if (!stmt.value) this.error("return requires a value");
          code.push({ kind: "return", value: this.expect(this.value(stmt.value, scope), this.sig.result) });
          returns = true;
          break;
        case "IfStatement": {
          const test = this.expect(this.value(stmt.condition, scope), "boolean");
          const yes = this.block(stmt.consequent, new Map(scope));
          const no = this.block(stmt.alternate ?? [], new Map(scope));
          code.push({ kind: "if", test, then: yes.code, else: no.code });
          returns = yes.returns && no.returns;
          break;
        }
        case "WhileStatement": {
          const test = this.expect(this.value(stmt.condition, scope), "boolean");
          code.push({ kind: "while", test, body: this.block(stmt.body, new Map(scope)).code });
          break;
        }
        default:
          this.error("unsupported statement (" + stmt.type + ")");
      }
    }
    return { code, returns };
  }
}
