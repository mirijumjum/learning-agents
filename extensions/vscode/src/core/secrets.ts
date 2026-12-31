// Passwords and keys written in the code do not leave this computer: the model gets a placeholder instead of each one,
// and what it writes back in a file gets the real value again. It finds what looks like one: a help, not a guarantee.
import { randomBytes } from "node:crypto";
import type { ToolCall } from "./models";

const PLACEHOLDER = /HIDDEN_SECRET_[0-9a-f]{6}_\d{5}/;
const QUOTED = String.raw`(?<quote>["'${"`"}])(?<value>(?:(?!\k<quote>)[^\s\\]|\\\\){6,300})(?=\\?\k<quote>)`;
const NAMES = "(?<name>password|passwd|passphrase|passwort|contrase(?:ñ|n)a|pwd|secret|credential|api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|token)";

interface Rule {
  /** `value` is what to hide, and `before` what goes before it. */
  pattern: RegExp;
  /** Whether it needs the look of a secret; without it, the pattern is enough. */
  looks?: "strong" | "named";
  /** Not when the value could be the name of a variable. */
  notNames?: boolean;
}

const RULES: Rule[] = [
  { pattern: /(?<value>\b(?:AKIA|ASIA)[A-Z0-9]{16}\b)/g },
  { pattern: /(?<value>\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35}|[sr]k_live_[A-Za-z0-9]{16,}))/g },
  { pattern: /(?<value>\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g },
  { pattern: /(?<value>\bsk-[A-Za-z0-9_-]{20,})/g, looks: "strong" },
  // user:password@ of an address
  { pattern: /(?<before>\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/"'<>]{0,100}:)(?<value>[^\s@/"'<>]{3,200})(?=@)/gi },
  // connection strings
  { pattern: /(?<before>\b(?:AccountKey|SharedAccessKey)=)(?<value>[A-Za-z0-9+/=]{20,})/gi },
  { pattern: /(?<before>;[ \t]*(?:password|pwd)[ \t]*=[ \t]*)(?<value>[^\s;"'<>]{4,200})(?=[;"'])/gi, notNames: true },
  { pattern: /(?<before>\b(?:password|pwd)=)(?<value>[^\s;"'<>]{4,200})(?=;[ \t]*[a-z][a-z ]*=)/gi },
  { pattern: /(?<before>\b(?:Bearer|Basic)[ \t]+)(?<value>[A-Za-z0-9._~+/=-]{16,})/gi, looks: "strong" },
  { pattern: /(?<before>--?(?:password|passwd|token|secret|api-key)[ =]["']?)(?<value>[^\s"']{6,200})/gi, looks: "strong" },
  // password = "...", "password": "...", const token: string = "...", key="password" value="..."
  { pattern: new RegExp(String.raw`(?<before>${NAMES}[\\"'\]]*\s*(?::\s*[A-Za-z]+\s*)?(?:=>|:=|:|={1,3}|!==?|value\s*=)\s*[@$bruf]{0,2}\\?)${QUOTED}`, "gi"), looks: "named" },
  { pattern: new RegExp(String.raw`(?<before><[a-z0-9_.-]{0,40}${NAMES}>\s*)(?<value>[^\s<>]{6,300})(?=\s*</)`, "gi"), looks: "named" },
  // DB_PASSWORD=..., password: ...
  { pattern: new RegExp(String.raw`(?<before>${NAMES}["']?(?:=|[ \t]*:[ \t]*))(?<value>[^\s"'${"`"}#;,(){}[\]<>$%]{8,300})(?=[ \t]*(?:[\r\n]|$))`, "gi"), looks: "strong" },
  { pattern: new RegExp(String.raw`(?<before>${NAMES}["']?[ \t]*=[ \t]*)(?<value>[^\s"'${"`"}#;,(){}[\]<>$%]{8,300})(?=[ \t]*(?:[\r\n]|$))`, "gi"), looks: "strong", notNames: true },
];

/** The lines after the first one of a private key, also inside a JSON text ("\n"). */
const KEY = /(?<before>-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)(?<body>(?:[ \t]*(?:\r?\n|\\r\\n|\\n)[ \t+-]*(?:[A-Za-z-]+: [^\r\n\\]*|[A-Za-z0-9+/=]*)(?=[ \t]*(?:[\r\n"'\\]|$)))*)/g;

/** Texts that say what goes there: `${password}`, `%PASSWORD%`, `<your key>`, `****`. */
const NOT_ONE = /\$\{|\{\{|#\{|^\$\(|^\$[A-Za-z_][A-Za-z0-9_]*$|^%[A-Za-z0-9_]+%$|^\{.*\}$|^<.*>$|^(.)\1*$/;
/** A variable, or a property of one. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** Words that go where a password would, in a form or in a translation. */
const WORDS = /pass|pwd|secret|token|key|user|field|input|string|required|hidden|text|example|optional|^[A-Z][a-zà-ÿ]+$|^[a-z]+([./_-][a-z]+)+$/;
const FOR_PASSWORDS = /^(pass|contrase|pwd)/i;

const isStrong = (value: string) => value.length >= 8 && /[A-Za-z]/.test(value) && /[0-9]/.test(value);
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** What the model did not say in a file nor to an application of its own is not given back: it stays as a placeholder. */
const GIVEN_BACK: Record<string, string[]> = { edit_file: ["old_text", "new_text"], write_file: ["content"], call_app: ["headers", "body"] };
/** What the server needs as it is. */
const AS_IT_IS = new Set(["id", "name", "path", "kind", "model", "project", "image"]);

export class Secrets {
  private readonly placeholders = new Map<string, string>();
  private readonly values = new Map<string, string>();
  /** The model wrote them: there is nothing to hide from it. */
  private readonly known = new Set<string>();
  private everywhere: RegExp | undefined;

  constructor(private readonly salt = randomBytes(3).toString("hex")) {}

  /** The same text or object, with placeholders. */
  hide<T>(what: T): T {
    this.each(what, (text) => this.replace(text)); // first all of them: one may be named in a text and not in another
    return this.each(what, (text) => {
      const hidden = this.replace(text);
      return this.everywhere ? hidden.replace(this.everywhere, (value) => this.placeholders.get(value) ?? value) : hidden;
    });
  }

  /** The same text or object, with the real values. */
  show<T>(what: T): T {
    return this.values.size ? this.each(what, (text) => text.replace(new RegExp(PLACEHOLDER, "g"), (found) => this.values.get(found) ?? found)) : what;
  }

  /** Something the model wrote: the passwords in it are its own, such as those of a test. */
  written(what: unknown): void {
    this.each(what, (text) => this.find(text, (value) => {
      if (!this.placeholders.has(value)) {
        this.known.add(value);
      }
      return value;
    }));
  }

  /** What the model asks for, ready to be done. */
  showInCalls(calls: ToolCall[]): ToolCall[] {
    return calls.map((call) => ({
      ...call,
      arguments: Object.fromEntries(Object.entries(call.arguments ?? {}).map(([name, value]) => [name, GIVEN_BACK[call.name]?.includes(name) ? this.show(value) : value])),
    }));
  }

  private each<T>(what: T, change: (text: string) => string): T {
    if (typeof what === "string") {
      return change(what) as T;
    }
    if (Array.isArray(what)) {
      return what.map((item: unknown) => this.each(item, change)) as T;
    }
    if (what && typeof what === "object") {
      return Object.fromEntries(Object.entries(what).map(([name, value]) => [name, AS_IT_IS.has(name) ? value : this.each(value as unknown, change)])) as T;
    }
    return what;
  }

  private replace(text: string): string {
    return this.find(text, (value) => (this.known.has(value) ? value : this.placeholder(value)));
  }

  private find(text: string, change: (value: string) => string): string {
    let result = text.replace(KEY, (...found) => {
      const { before, body } = found.at(-1) as Record<string, string>;
      return before + body.split(/(\r?\n|\\r\\n|\\n)/).map((line) => line.replace(/^([ \t+-]*)([A-Za-z0-9+/=]{4,})$/, (_, start: string, value: string) => start + change(value))).join("");
    });
    for (const { pattern, looks, notNames } of RULES) {
      result = result.replace(pattern, (...found) => {
        const { before = "", quote = "", value, name = "" } = found.at(-1) as Record<string, string | undefined>;
        const is = !PLACEHOLDER.test(value!) && !NOT_ONE.test(value!) && !(notNames && NAME.test(value!)) &&
          (!looks || isStrong(value!) || (looks === "named" && FOR_PASSWORDS.test(name) && !WORDS.test(value!)));
        return is ? before + quote + change(value!) : (found[0] as string);
      });
    }
    return result;
  }

  private placeholder(value: string): string {
    let placeholder = this.placeholders.get(value);
    if (!placeholder) {
      placeholder = `HIDDEN_SECRET_${this.salt}_${String(this.placeholders.size + 1).padStart(5, "0")}`;
      this.placeholders.set(value, placeholder);
      this.values.set(placeholder, value);
      if (isStrong(value)) {
        const all = [...this.placeholders.keys()].filter(isStrong).sort((a, b) => b.length - a.length);
        this.everywhere = new RegExp([PLACEHOLDER.source, ...all.map(escaped)].join("|"), "g");
      }
    }
    return placeholder;
  }
}
