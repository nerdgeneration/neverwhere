// Parser for WoW SavedVariables files: a sequence of `Name = <value>`
// assignments where values are Lua literals (tables, strings, numbers,
// booleans, nil). Nothing is executed.

export type LuaValue = string | number | boolean | null | LuaValue[] | { [key: string]: LuaValue };

const MAX_DEPTH = 32;

class Parser {
  private pos = 0;
  constructor(private readonly src: string) {}

  parseFile(): Record<string, LuaValue> {
    const out: Record<string, LuaValue> = {};
    for (;;) {
      this.skip();
      if (this.pos >= this.src.length) return out;
      const name = this.identifier();
      this.skip();
      this.expect("=");
      out[name] = this.value(0);
    }
  }

  private fail(message: string): never {
    throw new Error(`Lua parse error at offset ${this.pos}: ${message}`);
  }

  // Whitespace, `-- comments` and the stray `;` separators.
  private skip(): void {
    const s = this.src;
    for (;;) {
      const c = s.charCodeAt(this.pos);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 59 || c === 0xfeff) {
        this.pos++;
      } else if (c === 45 && s.charCodeAt(this.pos + 1) === 45) {
        const end = s.indexOf("\n", this.pos);
        this.pos = end === -1 ? s.length : end + 1;
      } else {
        return;
      }
    }
  }

  private expect(ch: string): void {
    if (this.src[this.pos] !== ch) this.fail(`expected '${ch}'`);
    this.pos++;
  }

  private identifier(): string {
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.src.slice(this.pos, this.pos + 128));
    if (!m) this.fail("expected identifier");
    this.pos += m[0].length;
    return m[0];
  }

  private value(depth: number): LuaValue {
    this.skip();
    const c = this.src[this.pos];
    if (c === "{") return this.table(depth + 1);
    if (c === '"' || c === "'") return this.string(c);
    if (c === undefined) this.fail("unexpected end of file");
    const m = /^(?:-?(?:0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|true|false|nil|-?inf|-?nan(?:\(ind\))?)/.exec(
      this.src.slice(this.pos, this.pos + 64),
    );
    if (!m) this.fail(`unexpected character '${c}'`);
    this.pos += m[0].length;
    switch (m[0]) {
      case "true":
        return true;
      case "false":
        return false;
      case "nil":
        return null;
    }
    const n = Number(m[0]);
    return Number.isFinite(n) ? n : null;
  }

  private string(quote: string): string {
    const s = this.src;
    let i = this.pos + 1;
    let out = "";
    let start = i;
    for (;;) {
      const c = s[i];
      if (c === undefined) this.fail("unterminated string");
      if (c === quote) break;
      if (c === "\\") {
        out += s.slice(start, i);
        const e = s[i + 1];
        const digits = /^\d{1,3}/.exec(s.slice(i + 1, i + 4));
        if (digits) {
          out += String.fromCharCode(Number(digits[0]));
          i += 1 + digits[0].length;
        } else {
          const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", a: "\x07", b: "\b", f: "\f", v: "\v", "\n": "\n" };
          out += map[e] ?? e ?? "";
          i += 2;
        }
        start = i;
      } else {
        i++;
      }
    }
    out += s.slice(start, i);
    this.pos = i + 1;
    return out;
  }

  private table(depth: number): LuaValue {
    if (depth > MAX_DEPTH) this.fail("table nested too deeply");
    this.expect("{");
    const entries = new Map<string, LuaValue>();
    let next = 1;
    for (;;) {
      this.skip();
      const c = this.src[this.pos];
      if (c === "}") {
        this.pos++;
        break;
      }
      let key: string;
      if (c === "[") {
        this.pos++;
        const k = this.value(depth);
        this.skip();
        this.expect("]");
        this.skip();
        this.expect("=");
        if (k === null || typeof k === "object") this.fail("unsupported table key");
        key = String(k);
      } else if (/[A-Za-z_]/.test(c ?? "") && /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(this.src.slice(this.pos, this.pos + 128))) {
        key = this.identifier();
        this.skip();
        this.expect("=");
      } else {
        key = String(next++);
      }
      const v = this.value(depth);
      if (v !== null) entries.set(key, v);
      this.skip();
      if (this.src[this.pos] === ",") this.pos++;
    }

    // A table whose keys are exactly 1..n is an array; anything else an object.
    const n = entries.size;
    let isArray = n > 0;
    for (let i = 1; i <= n && isArray; i++) if (!entries.has(String(i))) isArray = false;
    if (isArray) {
      const arr: LuaValue[] = [];
      for (let i = 1; i <= n; i++) arr.push(entries.get(String(i))!);
      return arr;
    }
    const obj: { [key: string]: LuaValue } = Object.create(null);
    for (const [k, v] of entries) obj[k] = v;
    return obj;
  }
}

export function parseSavedVariables(source: string): Record<string, LuaValue> {
  return new Parser(source).parseFile();
}

// ------------------------------------------------------------ safe accessors

export type LuaObject = { [key: string]: LuaValue };

export function asObject(v: LuaValue | undefined): LuaObject {
  if (v && typeof v === "object") {
    if (!Array.isArray(v)) return v;
    // An array is an object with keys "1".."n" as far as Lua is concerned.
    const o: LuaObject = Object.create(null);
    v.forEach((item, i) => (o[String(i + 1)] = item));
    return o;
  }
  return Object.create(null);
}

export function asList(v: LuaValue | undefined): LuaValue[] {
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object") {
    return Object.keys(v)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => (v as LuaObject)[k]);
  }
  return [];
}

export function str(v: LuaValue | undefined, max = 200): string | null {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number") return String(v);
  return null;
}

export function num(v: LuaValue | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
