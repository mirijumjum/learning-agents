import { button, el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";

/** Code with its language, a way to copy it and its colors. */
export function codeBlock(code, language) {
  const copy = button([icon("copy"), t("Copy")], () => {
    navigator.clipboard.writeText(code);
    copy.replaceChildren(icon("check"), t("Copied"));
    setTimeout(() => copy.replaceChildren(icon("copy"), t("Copy")), 1500);
  }, { class: "copy", title: t("Copy the block") });
  return el("div", { class: "code" }, el("div", { class: "code-head" }, el("span", { class: "grow" }, LANGUAGES[language] || language), copy),
    el("pre", {}, el("code", {}, colored(code, language))));
}

const LANGUAGES = { cs: "C#", csharp: "C#", cpp: "C++", c: "C", js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript", tsx: "TSX", jsx: "JSX", py: "Python", python: "Python", sql: "SQL", json: "JSON", xml: "XML", html: "HTML", xaml: "XAML", css: "CSS", sh: "Shell", bash: "Bash", powershell: "PowerShell", ps1: "PowerShell", yaml: "YAML", yml: "YAML", java: "Java", go: "Go", rust: "Rust", php: "PHP", vb: "Visual Basic", diff: "Diff" };
const words = (text) => new Set(text.split(" "));
const C_WORDS = words("abstract as async await base bool boolean break byte case catch char class const continue decimal default defer delete do double else enum export extends extern false final finally float fn for foreach from func function get if implements import in int interface internal is let long mut namespace new null nullptr object out override package private protected public readonly record ref return sealed set short sizeof static string struct super switch template this throw throws true try type typeof uint undefined using var virtual void volatile where while yield");
const KEYWORDS = {
  python: words("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield match case"),
  sql: words("add all alter and as asc begin between by case create cross declare default delete desc distinct drop else end exec exists foreign from full group having if in index inner insert into is join key left like limit not null on or order outer primary procedure references return right select set table then top union unique update values view when where with"),
  shell: words("begin break case continue do done elif else end esac exit export fi for foreach function if in local param process return switch then throw try catch finally until while"),
  vb: words("as boolean byref byval case class dim do each else end exit false for friend function get if imports in integer is loop me module mybase namespace new next not nothing of on option or overrides private property public return select set shared string sub then throw true try catch finally using while with"),
  none: new Set(),
};
const FAMILIES = { py: "python", python: "python", sql: "sql", sh: "shell", bash: "shell", shell: "shell", zsh: "shell", powershell: "shell", ps1: "shell", pwsh: "shell", yaml: "none", yml: "none", toml: "none", ini: "none", json: "none", jsonc: "none", css: "none", vb: "vb", vbnet: "vb" };
const COMMENTS = { python: "#.*", shell: "#.*", sql: "--.*|\\/\\*[^]*?(?:\\*\\/|$)", vb: "'.*" };

/** The pieces of some code, each with the color of what it is. By its looks alone: it does not need to understand it. */
function colored(code, language) {
  if (!language || ["text", "txt", "plaintext", "console", "output", "markdown", "md"].includes(language) || code.length > 20_000) return [code];
  const paint = (kind, text) => (kind ? el("span", { class: `c-${kind}` }, text) : text);
  if (["diff", "patch"].includes(language)) {
    return code.split("\n").map((line, i) => paint(/^(\+\+\+|---|@@)/.test(line) ? "comment" : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "", (i ? "\n" : "") + line));
  }
  const markup = ["xml", "html", "xaml", "svg", "csproj", "vue", "cshtml", "razor"].includes(language);
  const family = FAMILIES[language];
  const known = KEYWORDS[family] || C_WORDS;
  const loose = family === "sql" || family === "vb" || family === "shell";
  const comment = markup ? "<!--[^]*?(?:-->|$)" : COMMENTS[family] || (["yaml", "yml", "toml", "ini"].includes(language) ? "#.*" : "\\/\\/.*|\\/\\*[^]*?(?:\\*\\/|$)");
  const string = `${family === "python" ? '"""[^]*?(?:"""|$)|' : ""}"(?:[^"\\\\\\n]|\\\\.)*"?${family === "vb" ? "" : "|'(?:[^'\\\\\\n]|\\\\.)*'?"}|\`(?:[^\`\\\\]|\\\\[^])*\`?`;
  const pattern = new RegExp(markup ? `(${comment})|("[^"]*"?)|()(<\\/?[\\w:.-]+|\\/?>)` : `(${comment})|(${string})|\\b(\\d[\\w.]*)|([\\p{L}_$@][\\p{L}\\p{N}_$]*)`, "gu");
  const parts = [];
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const [text, note, quoted, number, word] = match;
    if (!text) continue;
    const next = /^\s*(.)/.exec(code.slice(match.index + text.length, match.index + text.length + 20));
    const kind = note ? "comment" : quoted ? (language.startsWith("json") && next && next[1] === ":" ? "name" : "string") : number ? "number"
      : markup || known.has(loose ? word.toLowerCase() : word) ? "keyword" : next && next[1] === "(" ? "name" : /^\p{Lu}/u.test(word) && !loose ? "type" : "";
    if (match.index > last) parts.push(code.slice(last, match.index));
    parts.push(paint(kind, text));
    last = match.index + text.length;
  }
  parts.push(code.slice(last));
  return parts;
}
