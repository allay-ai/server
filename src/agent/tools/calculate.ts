import { all, create } from "mathjs";

/** math.js with BigNumbers, so 0.1 + 0.2 is 0.3 and big totals keep every digit. */
const math = create(all, { number: "BigNumber", precision: 64 });

// The math.js security guide: switch off what can define code, units, or parse new expressions,
// so an expression can only compute. `parse` is kept as a local before it goes.
const parse = math.parse;
const disabled = (name: string) => () => {
  throw new Error(`${name} is disabled`);
};
math.import(
  Object.fromEntries(
    [
      "import", "createUnit", "reviver", "evaluate", "parse", "parser", "compile", "chain", "help",
      "simplify", "simplifyConstant", "simplifyCore", "derivative", "resolve", "rationalize",
    ].map((name) => [name, disabled(name)]),
  ),
  { override: true },
);

const MAX_RESULT = 500;

/**
 * What builds a matrix, a range, or a long text out of a few characters: `ones(20000, 20000)` or `1:1e9` would fill
 * the backend's memory, which a worker shares, before the timer ends it. A player's arithmetic needs none of it.
 */
const BUILDERS = new Set([
  "zeros", "ones", "identity", "range", "matrix", "sparse", "resize", "reshape", "diag", "kron", "concat", "flatten",
  "squeeze", "matrixFromFunction", "matrixFromRows", "matrixFromColumns", "format", "print", "config",
]);
const NO_ARRAYS = new Set(["ArrayNode", "RangeNode", "ObjectNode", "IndexNode", "AccessorNode"]);

/** One expression to a printable result; throws with math.js's message when it can't. */
export const calculate = (expression: string): string => {
  const node = parse(expression);
  node.traverse((part) => {
    if (NO_ARRAYS.has(part.type)) throw new Error("matrices, ranges, and objects are not supported; compute numbers");
    if (part.type === "SymbolNode" && BUILDERS.has((part as unknown as { name: string }).name)) {
      throw new Error(`${(part as unknown as { name: string }).name} is not supported; compute numbers`);
    }
  });
  const value = node.compile().evaluate({});
  if (typeof value === "function") throw new Error("the expression defines a function instead of computing a value");
  // Up to 32 significant digits: exact for anything a player counts, readable in chat.
  const text = math.format(value, { precision: 32, lowerExp: -12, upperExp: 33 });
  return text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}…` : text;
};
