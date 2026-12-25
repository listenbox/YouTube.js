import { parseScript, type ESTree } from 'meriyah';
import { walkAst, WALK_STOP } from './helpers.js';

/**
 * Solves the challenges on the stream URLs a TV client is answered with: the signature, and the `n` parameter.
 */
export type TvSolver = (challenges: { sig?: string; n?: string }) => { sig?: string; n?: string };

type Statement = ESTree.Statement;
type FunctionNode = ESTree.FunctionExpression | ESTree.FunctionDeclaration;

/**
 * Where the names a URL is built with sit in the script's pool of strings: `set`'s place, and what its XOR with
 * `alr`'s, and that one's with `yes`', come to.
 */
type Pool = { set: number; set_alr: number; alr_yes: number };

/**
 * A few of the script's statements, parsed by themselves.
 */
type Piece = { source: string; statements: Statement[] };

/**
 * A function that builds a URL, by the name the script has for it, and the key it takes. `slot` is the code that
 * leaves the key where the function reads it from, if it reads it from somewhere.
 */
type UrlBuilder = { name: string; called?: string; key: number; slot?: string };

/**
 * Makes a program of the TV clients' player script that evaluates to a {@link TvSolver}.
 *
 * Unlike the web script's, its functions can't be told by what they say: strings and calls go through tables, by
 * numbers XORed with a key each caller passes or leaves in a shared slot. So nearly all of it is kept, less the calls
 * that would start a player, and the function that builds a stream URL is found by its shape, with the key it takes.
 *
 * The method is yt-dlp/ejs's (https://github.com/yt-dlp/ejs, Unlicense), but a piece at a time: the syntax tree of all
 * its megabytes takes more memory than a phone's engine has.
 */
export function buildTvPlayerScript(source: string): string {
  const { params, start, end } = playerBody(source);
  const pool = findPool(source, start, end);
  const sources: string[] = [];
  const kept: { code: string; callee?: string }[] = [];
  const constructors = new Set<string>();
  const builders: UrlBuilder[] = [];

  for (const { source: piece, statements } of pieces(source, start, end)) {
    const text = (node: ESTree.Node) => piece.slice(node.range![0], node.range![1]);
    sources.push(piece);

    for (const statement of statements) {
      if (isWindow(statement))
        continue;

      const assignment = assignmentOf(statement);
      if (assignment?.right.type === 'FunctionExpression' && setsPrototype(assignment.right))
        constructors.add(text(assignment.left));

      if (statement.type === 'ExpressionStatement') {
        const { expression } = statement;
        if (expression.type === 'CallExpression') {
          kept.push({ code: text(statement), callee: text(expression.callee) });
          continue;
        }
        if (expression.type !== 'AssignmentExpression' && expression.type !== 'Literal')
          continue;
      }
      kept.push({ code: text(statement) });

      if (pool)
        builders.push(...functionsOf(statement).flatMap(({ name, fn }) => urlBuilder(name, fn, pool, text) ?? []));
    }
  }

  const candidates = builders.flatMap((builder) => urlBuilderCall(builder, sources) ?? []);

  if (!candidates.length)
    throw new Error('No URL builder in the TV player script');

  // Of its calls, only those that inherit: `Xa(Child, Parent)`
  const code = kept.filter(({ callee }) => callee === undefined || constructors.has(callee)).map(({ code }) => code);

  return `
// What it reads of a browser as it loads, without a mark on the globals.
const document = {}, navigator = {}, location = new URL('https://www.youtube.com/tv'), XMLHttpRequest = class {};
const window = Object.create(globalThis, Object.getOwnPropertyDescriptors({ document, navigator, location, XMLHttpRequest })), self = window;
const solvers = (function(${params.join(', ')}) {
${code.join('\n;')}
;return [${candidates.map((call) => `(sig) => { ${call} }`).join(', ')}];
}).call(window, ${params.map(() => '{}').join(', ')});
return ({ sig, n }) => {
  let failure;
  for (const build of solvers) {
    try {
      const url = build(sig === undefined ? undefined : encodeURIComponent(sig));
      if (n !== undefined) url.set('n', n);
      const proto = Object.getPrototypeOf(url);
      // Its first method of its own solves n in place.
      const solve = Object.keys(proto).concat(Object.getOwnPropertyNames(proto)).find((key) => ![ 'constructor', 'set', 'get', 'clone' ].includes(key));
      url[solve]();
      const solved = { sig: sig === undefined ? undefined : decodeURIComponent(url.get('s')), n: n === undefined ? undefined : url.get('n') };
      if ((sig === undefined || solved.sig !== sig) && (n === undefined || solved.n !== n)) return solved;
    } catch (error) {
      failure = error;
    }
  }
  throw failure ?? new Error('No solution');
};`;
}

/**
 * What's inside the function that wraps the player: `(function(g) { var window = this; … })(_yt_player)`.
 */
function playerBody(source: string): { params: string[]; start: number; end: number } {
  const opening = source.match(/\(function\(([\w$,\s]*)\)\s*\{/);
  const end = Math.max(source.lastIndexOf('})('), source.lastIndexOf('}).call('));

  if (opening?.index === undefined || end < opening.index)
    throw new Error('Unexpected structure of the TV player script');

  return {
    params: opening[1].split(',').map((param) => param.trim()).filter(Boolean),
    start: opening.index + opening[0].length,
    end
  };
}

/**
 * Parses the statements between `start` and `end` a few at a time. A piece ends with a line that ends with a semicolon,
 * the first one up to which it parses: a line within a function leaves its brace open.
 */
function* pieces(source: string, start: number, end: number): Generator<Piece> {
  // The longest statements take some forty lines.
  const most_lines = 400;

  while (start < end) {
    let piece: Piece | undefined;
    let to = start;

    for (let lines = 0; !piece && to < end && lines < most_lines; lines++) {
      const line_end = source.indexOf(';\n', to);
      to = line_end < 0 ? end : Math.min(line_end + 2, end);
      const text = source.slice(start, to);
      try {
        piece = { source: text, statements: parseScript(text, { ranges: true, module: false }).body as Statement[] };
      } catch { /** Mid-statement: on to the next line. */ }
    }

    if (!piece)
      throw new Error('Unexpected structure of the TV player script');

    yield piece;
    start = to;
  }
}

function isWindow(statement: Statement): boolean {
  return statement.type === 'VariableDeclaration' && statement.declarations.every(({ id, init }) =>
    id.type === 'Identifier' && id.name === 'window' && init?.type === 'ThisExpression');
}

function assignmentOf(statement: Statement): ESTree.AssignmentExpression | undefined {
  return statement.type === 'ExpressionStatement' && statement.expression.type === 'AssignmentExpression' ? statement.expression : undefined;
}

function setsPrototype(fn: ESTree.FunctionExpression): boolean {
  return !!fn.body?.body.some((line) => {
    const left = assignmentOf(line)?.left;
    return left?.type === 'MemberExpression' && left.property.type === 'Identifier' && left.property.name === 'prototype';
  });
}

function functionsOf(statement: Statement): { name: ESTree.Node; fn: FunctionNode }[] {
  const assignment = assignmentOf(statement);

  if (assignment)
    return assignment.right.type === 'FunctionExpression' ? [ { name: assignment.left, fn: assignment.right } ] : [];

  if (statement.type === 'FunctionDeclaration')
    return statement.id ? [ { name: statement.id, fn: statement } ] : [];

  if (statement.type === 'VariableDeclaration')
    return statement.declarations.flatMap(({ id, init }) => init?.type === 'FunctionExpression' ? [ { name: id, fn: init } ] : []);

  return [];
}

function findPool(source: string, start: number, end: number): Pool | undefined {
  let seen = 0;

  for (const statement of statementsOf(pieces(source, start, end))) {
    // It's among the first things the script has.
    if (seen++ > 30)
      return undefined;

    const values = statement.type === 'VariableDeclaration' ?
      statement.declarations.map(({ init }) => init) :
      [ assignmentOf(statement)?.right ];

    for (const value of values) {
      const strings = value && stringsOf(value);
      const [ set, alr, yes ] = [ 'set', 'alr', 'yes' ].map((word) => strings?.indexOf(word) ?? -1);
      if (set >= 0 && alr >= 0 && yes >= 0)
        return { set, set_alr: set ^ alr, alr_yes: alr ^ yes };
    }
  }
}

function stringsOf(node: ESTree.Node): unknown[] | undefined {
  if (node.type === 'ArrayExpression')
    return node.elements.map((element) => element?.type === 'Literal' ? element.value : undefined);

  // `"set}alr}yes".split("}")`
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.type === 'Literal') {
    const [ separator ] = node.arguments;
    if (separator?.type === 'Literal' && typeof separator.value === 'string')
      return String(node.callee.object.value).split(separator.value);
  }
}

function* statementsOf(pieces: Iterable<Piece>): Generator<Statement> {
  for (const { statements } of pieces)
    yield* statements;
}

/**
 * The function `fn` as a {@link UrlBuilder}, if building one is what it does: it makes a URL (`new g.oC(a, !0)`), then
 * sets `alr` to `yes` on it.
 */
function urlBuilder(name: ESTree.Node, fn: FunctionNode, pool: Pool, text: (node: ESTree.Node) => string): UrlBuilder | undefined {
  if (!fn.body || fn.async)
    return undefined;

  const makes_url = some(fn.body, (node) => node.type === 'NewExpression' && node.arguments.length > 1 && isTrue(node.arguments[1]));
  if (!makes_url)
    return undefined;

  let key: number | undefined;
  some(fn.body, (node) => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.arguments.length < 2)
      return false;

    const [ set, alr, yes ] = [ node.callee.property, node.arguments[0], node.arguments[1] ].map(placeOf);
    if (!set || !alr || !yes || (set.place ^ alr.place) !== pool.set_alr || (alr.place ^ yes.place) !== pool.alr_yes)
      return false;

    key = set.keyed || alr.keyed || yes.keyed ? set.place ^ pool.set : 0;
    return true;
  });
  if (key === undefined)
    return undefined;

  let slot: string | undefined;
  for (const line of key ? fn.body.body.slice(0, 5) : [])
    slot ??= slotFor(line, key, text);

  return { name: text(name), called: lastName(name), key, slot };
}

/**
 * The code that has `builder` build a URL with the signature `sig`.
 */
function urlBuilderCall({ name, called, key, slot }: UrlBuilder, sources: string[]): string | undefined {
  const call = (args: number[]) => `return (${name})(${[ ...args, '\'https://www.youtube.com/watch?v=x\', \'s\', sig' ].join(', ')});`;
  if (!key)
    return call([]);

  // The key is what its first arguments come to, wherever else it's called…
  const args = called && keyArguments(called, key, sources);
  if (args)
    return call(args);

  // …or what a caller leaves in a slot for it.
  return slot && `${slot}; ${call([])}`;
}

function placeOf(node: ESTree.Node): { place: number; keyed: boolean } | undefined {
  if (node.type === 'MemberExpression' && node.computed)
    return placeOf(node.property);

  if (isNumber(node))
    return { place: node.value, keyed: false };

  if (node.type === 'BinaryExpression' && node.operator === '^') {
    const place = [ node.right, node.left ].find(isNumber);
    if (place)
      return { place: place.value, keyed: true };
  }
}

function keyArguments(called: string, key: number, sources: string[]): number[] | undefined {
  let found: number[] | undefined;

  for (const source of sources) {
    if (!source.includes(called))
      continue;

    some(parseScript(source, { module: false }), (node) => {
      if (node.type !== 'CallExpression' || lastName(node.callee) !== called)
        return false;

      const [ first, second ] = node.arguments;
      if (!first || !isNumber(first))
        return false;

      if (second && isNumber(second) && [ first.value ^ second.value, first.value + second.value, first.value - second.value ].includes(key))
        found = [ first.value, second.value ];
      else if (first.value === key)
        found = [ first.value ];

      return !!found;
    });
    if (found)
      break;
  }

  return found;
}

function lastName(node: ESTree.Node): string | undefined {
  if (node.type === 'Identifier')
    return node.name;
  if (node.type === 'MemberExpression')
    return node.property.type === 'Identifier' ? node.property.name : undefined;
  if (node.type === 'SequenceExpression')
    return lastName(node.expressions[node.expressions.length - 1]);
}

/**
 * What to put in the slot `line` reads its key from (`var e = g.E[81] % 14722`), for it to come to `key`.
 */
function slotFor(line: Statement, key: number, text: (node: ESTree.Node) => string): string | undefined {
  const value = line.type === 'VariableDeclaration' ? line.declarations.find(({ init }) => init)?.init : assignmentOf(line)?.right;

  if (value?.type === 'MemberExpression')
    return `${text(value)} = ${key}`;

  if (value?.type !== 'BinaryExpression')
    return undefined;

  const slot_first = value.left.type === 'MemberExpression';
  const slot = slot_first ? value.left : value.right;
  const other = slot_first ? value.right : value.left;
  if (slot.type !== 'MemberExpression' || !isNumber(other))
    return undefined;

  const number = other.value;
  switch (value.operator) {
    case '%':
      return slot_first && number > key ? `${text(slot)} = ${key}` : undefined;
    case '^':
      return `${text(slot)} = ${key ^ number}`;
    case '+':
      return `${text(slot)} = ${key - number}`;
    case '-':
      return `${text(slot)} = ${slot_first ? key + number : number - key}`;
    case '&':
    case '|':
      return `${text(slot)} = ${key}`;
  }
}

function isNumber(node: ESTree.Node): node is ESTree.Literal & { value: number } {
  return node.type === 'Literal' && typeof node.value === 'number';
}

function isTrue(node: ESTree.Node): boolean {
  return node.type === 'Literal' && node.value === true ||
    node.type === 'UnaryExpression' && node.operator === '!' && node.argument.type === 'Literal' && node.argument.value === 0;
}

function some(root: ESTree.Node, matches: (node: ESTree.Node) => boolean): boolean {
  let found = false;
  walkAst(root, (node) => {
    if (matches(node)) {
      found = true;
      return WALK_STOP;
    }
  });
  return found;
}
