// The checked numeric core shared by the native emitter and its conformance
// tests. No host objects, pointers, name resolution or implicit coercions
// reach code generation. Adding an operation here changes the portable contract.
export type Scalar = "number" | "boolean";
export type Slot = { id: number; type: Scalar; mutable: boolean };
export type NumericOperator = "+" | "-" | "*" | "/" | "<" | "<=" | ">" | ">=";
export type BinaryOperator = NumericOperator | "==" | "!=" | "&&" | "||";

export type Value = { type: Scalar } & (
  | { kind: "literal"; value: number | boolean }
  | { kind: "local"; slot: Slot }
  | { kind: "binary"; op: BinaryOperator; left: Value; right: Value }
  | { kind: "unary"; op: "-" | "!"; arg: Value }
  | { kind: "call"; fn: number; args: Value[] }
);

export type Instruction =
  | { kind: "bind" | "set"; slot: Slot; value: Value }
  | { kind: "return"; value: Value }
  | { kind: "if"; test: Value; then: Instruction[]; else: Instruction[] }
  | { kind: "while"; test: Value; body: Instruction[] };

export type KernelFunction = {
  id: number;
  parameters: Slot[];
  result: Scalar;
  body: Instruction[];
};

export type Kernel = {
  functions: KernelFunction[];
  entry: KernelFunction;
};
