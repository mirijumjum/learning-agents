// Patogramer panel: a chat. The history is on top, the message box at the bottom. It draws the state the
// extension sends; every action is a message back to it. Text from the server is always inserted as text
// (never as HTML). Texts are in English; the extension sends the translations ("i18n" message).
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const saved = vscode.getState() || {};
  let draft = saved.draft || "";
  let state = null;
  let bundle = {};
  let lastCount = -1;
  let lastPlace = "";
  /** The @mention being typed: where it starts in the text, what follows the @, and the suggestions. */
  let mention = null;
  let mentionSeq = 0;
  /** The menu of the top bar is open. */
  let menuOpen = false;
  /** It has just been opened: it comes in, and only then. */
  let menuOpening = false;
  /** The messages already shown: only a new one comes in moving. */
  const met = new Set();
  let arriving = false;
  /** With all it has, not only what is used every day. */
  let menuMore = false;
  /** The tab to put the focus on when it opens: it was chosen with the arrows. */
  let focusTab = "";
  /** The rule or command being written in its page: {kind, name, text, mode, here, isNew}. */
  let writing = null;
  /** The sent message that is being changed: {id, text}. */
  let editing = null;
  /** The step of a task to go back to: {id, index}. */
  let goingBack = null;
  /** The messages whose attached files are being shown. */
  const openClips = new Set();
  /** The earlier messages of a task are being shown. */
  let openEarlier = false;
  /** What goes with the message, and who answers, are being shown whole. */
  let contextOpen = Boolean(saved.contextOpen);
  /** The changed files whose other buttons are being shown. */
  const openChanges = new Set();
  /** The check outputs the developer opened or closed by hand. */
  const outputs = new Map();
  /** What is on screen, by name: a piece is built again only when what it shows changes. */
  const pieces = new Map();
  let shown = new Set();

  const post = (type, extra) => vscode.postMessage(Object.assign({ type }, extra || {}));
  const CHANGE_MODES = ["edit", "tests", "fix", "refactor", "document"];

  /** The text in the panel's language, with {0}, {1}... replaced. */
  /** "{0} file(s)" is "1 file" or "2 files" (as in core/i18n.ts). */
  const agree = (text, args) => text.replace(/\((s|es|n)\)/g, (match, ending, at) => {
    const number = [...text.slice(0, at).matchAll(/\{(\d+)\}/g)].at(-1) || /\{(\d+)\}/.exec(text.slice(at));
    return !number ? match : String(args[Number(number[1])]) === "1" ? "" : ending;
  });

  function t(message, ...args) {
    const text = agree(Object.prototype.hasOwnProperty.call(bundle, message) ? bundle[message] : message, args);
    return text.replace(/\{(\d+)\}/g, (match, index) => (args[Number(index)] === undefined ? match : String(args[Number(index)])));
  }

  /** el("div", {class: "x", onclick: f}, child, "text", ...) */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "class") node.className = value;
      else if (key === "style") node.style.cssText = value; // as an attribute, the page's security policy ignores it
      else if (value === true) node.setAttribute(key, "");
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  /** The piece on screen with this name, or a new one if its inputs changed. */
  function keep(name, inputs, build) {
    const key = JSON.stringify([state.language, inputs]);
    shown.add(name);
    const old = pieces.get(name);
    if (old && old.key === key) return old.node;
    const node = build();
    pieces.set(name, { key, node });
    return node;
  }

  /** Makes `nodes` the children of `parent` without touching those already in place (selection, focus and open lists stay). */
  function place(parent, nodes) {
    const wanted = nodes.filter(Boolean);
    for (const child of [...parent.childNodes]) {
      if (!wanted.includes(child)) child.remove();
    }
    wanted.forEach((node, i) => {
      if (parent.childNodes[i] !== node) parent.insertBefore(node, parent.childNodes[i] || null);
    });
  }

  const button = (label, onclick, attrs) => el("button", Object.assign({ type: "button", onclick }, attrs || {}), label);
  const link = (label, onclick, attrs) => el("a", Object.assign({ href: "#", onclick: (e) => { e.preventDefault(); onclick(); } }, attrs || {}), label);

  // The duck (from Material Design Icons "duck", Apache 2.0), with the line of the other drawings. It is calm, at work (on
  // the water) or in trouble. Constant drawings (no data in them), so parsing them is safe.
  const DUCK = "M10,2A5,5 0 0,1 15,7C15,8.7 14.15,10.2 12.86,11.1C14.44,11.25 16.22,11.61 18,12.5C21,14 22,12 22,12C22,12 21,21 15,21H9C9,21 4,21 4,16C4,13 7,12 6,10C2,10 2,6.5 2,6.5C3,7 4.24,7 5,6.65C5.19,4.05 7.36,2 10,2Z";
  const DUCK_EYES = { calm: "M9 6.5h.01", work: "M9 6.5h.01", trouble: "M8 5.6l1.9 1.9M9.9 5.6 8 7.5" };
  function duck(mood = "calm", size = "") {
    const template = document.createElement("template");
    template.innerHTML = `<svg viewBox="0 0 24 26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${size ? 1.2 : 1.9}" stroke-linecap="round" stroke-linejoin="round"><g class="swim"><path d="${DUCK}"/><path class="eye" d="${DUCK_EYES[mood]}"/></g>${mood === "work" ? '<path class="water" d="M1 24.5c1.8-1.3 3.7-1.3 5.5 0s3.7 1.3 5.5 0 3.7-1.3 5.5 0 3.7 1.3 5.5 0"/>' : ""}</svg>`;
    return el("span", { class: `avatar ${size} ${mood}` }, template.content.firstChild);
  }

  // Drawings in the color of the text around them: 16 x 16, all with the same line. Constant (no data in them), as the duck.
  const ICONS = {
    agent: "M3.5 6h9v6.5h-9zM8 6V3.2M6 9.2h.01M10 9.2h.01",
    alert: "M8 2.5 14 13H2zM8 6.5v3M8 11.3h.01",
    ask: "M2.5 3.5h11V11H7l-3 2.5V11H2.5z",
    back: "M9.5 3.5 5 8l4.5 4.5",
    bin: "M2.5 4h11M6 4V2.5h4V4M4 4l.6 9.5h6.8L12 4M6.6 6.5v4.5M9.4 6.5v4.5",
    chart: "M2.5 13.5h11M4.5 11V8M8 11V3.5M11.5 11V6",
    check: "M3 8.5 6.5 12 13 4.5",
    clip: "M13 7.3 7.9 12.4a3 3 0 0 1-4.3-4.3l5.5-5.5a2 2 0 0 1 2.9 2.9l-5.5 5.4a1 1 0 0 1-1.4-1.4l4.9-4.9",
    clock: "M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0M8 4.8V8l2.2 1.5",
    close: "M4 4l8 8M12 4l-8 8",
    command: "M3 4.5 6.5 8 3 11.5M8 12h5",
    commit: "M10.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M1.5 8h4M10.5 8h4",
    document: "M4 2.5h8v11H4zM6 5.5h4M6 8h4M6 10.5h2.5",
    copy: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3",
    down: "M3.5 6 8 10.5 12.5 6",
    edit: "M10.8 2.7l2.5 2.5L5.5 13l-3.2.7.7-3.2z",
    exit: "M6.5 3H3v10h3.5M7 8h6.5M10.8 5.3 13.5 8l-2.7 2.7",
    file: "M4 2.5h5l3 3v8H4zM9 2.5v3h3",
    fix: "M13 4.6a3.3 3.3 0 0 1-4.5 3.9L4.6 12.9a1.2 1.2 0 0 1-1.7-1.7l4.4-3.9A3.3 3.3 0 0 1 11.2 3L9.4 4.8l.3 1.5 1.5.3z",
    folder: "M2.5 4.5a1 1 0 0 1 1-1h3L8 5.5h4.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z",
    info: "M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0M8 7.5V11M8 5h.01",
    learn: "M8 4.2C6.8 3.2 5 3 2.5 3v9.2c2.5 0 4.3.2 5.5 1.2 1.2-1 3-1.2 5.5-1.2V3C11 3 9.2 3.2 8 4.2zM8 4.2v9.2",
    lock: "M4 7.5h8v6H4zM5.5 7.5V5.3a2.5 2.5 0 0 1 5 0v2.2",
    minus: "M4 8h8",
    more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
    next: "M6.5 3.5 11 8l-4.5 4.5",
    people: "M8.3 5.2a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0M1.8 13c0-2.3 1.9-3.7 4.2-3.7s4.2 1.4 4.2 3.7M10.5 3.2a2.2 2.2 0 0 1 0 4.1M12 9.6c1.4.5 2.2 1.7 2.2 3.4",
    play: "M5 3.5v9l7.5-4.5z",
    plus: "M8 3v10M3 8h10",
    pulse: "M1.5 8h3l2-4.5 3 9 2-4.5h3",
    refactor: "M13 6.5A5.3 5.3 0 0 0 3.6 5M3.2 2.5V5h2.5M3 9.5a5.3 5.3 0 0 0 9.4 1.5M12.8 13.5V11h-2.5",
    review: "M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0",
    save: "M8 2.5V10M5 7l3 3 3-3M3 13.5h10",
    search: "M10.3 10.3 13.5 13.5M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0",
    send: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
    server: "M2.5 3h11v4h-11zM2.5 9h11v4h-11zM5 5h.01M5 11h.01",
    stop: "M4.5 4.5h7v7h-7z",
    symbol: "M6 3C4 3 5 7.2 3 8c2 .8 1 5 3 5M10 3c2 0 1 4.2 3 5-2 .8-1 5-3 5",
    tests: "M6.5 2.5h3M7 2.5v4L3.5 12.2a.9.9 0 0 0 .8 1.3h7.4a.9.9 0 0 0 .8-1.3L9 6.5v-4M5.3 9.5h5.4",
    thumb: "M5 7.2 7.6 2.5c.9 0 1.6.7 1.6 1.6v2.4h3a1.3 1.3 0 0 1 1.3 1.5l-.8 4.3a1.4 1.4 0 0 1-1.4 1.2H5M5 7.2v6.3H2.5V7.2z",
    tune: "M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M11.5 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M7.5 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  };
  Object.assign(ICONS, { job: ICONS.server, pr: ICONS.commit, guide: ICONS.learn, complete: ICONS.edit });

  function icon(name, className) {
    const template = document.createElement("template");
    template.innerHTML = `<svg class="i" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name] || ICONS.info}"/></svg>`;
    const drawing = template.content.firstChild;
    if (className) drawing.classList.add(...className.split(" "));
    return drawing;
  }

  const dots = (attrs) => el("span", { class: "typing", ...(attrs || { "aria-hidden": "true" }) }, el("i"), el("i"), el("i"));

  /** How something is, always in the same colors: green (well), yellow (it needs you), red (wrong), blue (at it) and grey (nothing yet). */
  const pill = (tone, sign, label) => el("span", { class: `pill s-${tone}` }, sign === "dots" ? dots() : icon(sign), label);

  /** What a card is, on top of it, apart from what it says. */
  const head = (sign, label, ...more) => el("div", { class: "title head" }, icon(sign), el("span", { class: "grow" }, label), ...more);

  /** A file named in a message: a click opens it. */
  const fileLink = (e, name, ...content) => link(content.length ? content : name, () => post("openLink", { id: e.id, text: name }), { class: "file-link", title: t("Open {0}", name) });

  /** The text with the names of files as links. */
  function withLinks(text, e) {
    const names = (e && e.links) || [];
    if (!names.length) return [text];
    const parts = [];
    // The longest first, so "a.cs:12" wins over "a.cs"; and whole names only.
    const any = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_/\\\\.:@-])(?:${any})(?![\\p{L}\\p{N}_])`, "gu");
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      if (match.index > last) parts.push(text.slice(last, match.index));
      parts.push(fileLink(e, match[0]));
      last = match.index + match[0].length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  }

  /** A small, safe Markdown subset for the answers: fences, `code`, **bold**, headings, lists and names of files. */
  function markdown(text, e) {
    const root = el("div", { class: "md" });
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let list = null;
    let paragraph = [];
    const flush = () => {
      if (paragraph.length) {
        root.append(el("p", {}, inline(paragraph.join(" "), e)));
        paragraph = [];
      }
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fence = line.match(/^\s*```(\S*)/);
      if (fence) {
        flush();
        list = null;
        const code = [];
        for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
        root.append(codeBlock(code.join("\n"), fence[1].toLowerCase()));
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      const item = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/);
      if (heading) {
        flush();
        list = null;
        root.append(el("h4", {}, inline(heading[2], e)));
      } else if (item) {
        flush();
        if (!list) {
          list = el(/^\s*\d/.test(line) ? "ol" : "ul");
          root.append(list);
        }
        list.append(el("li", {}, inline(item[1], e)));
      } else if (!line.trim()) {
        flush();
        list = null;
      } else {
        list = null;
        paragraph.push(line.trim());
      }
    }
    flush();
    return root;
  }

  /** Code with its language, a way to copy it and its colors. */
  function codeBlock(code, language) {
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

  function inline(text, e) {
    const parts = [];
    const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) parts.push(...withLinks(text.slice(last, match.index), e));
      const token = match[0];
      const code = token.slice(1, -1);
      if (!token.startsWith("`")) parts.push(el("strong", {}, withLinks(token.slice(2, -2), e)));
      else parts.push(e && e.links && e.links.includes(code) ? fileLink(e, code, el("code", {}, code)) : el("code", {}, code));
      last = match.index + token.length;
    }
    if (last < text.length) parts.push(...withLinks(text.slice(last), e));
    return parts;
  }

  const time = (iso) => {
    const date = new Date(iso);
    return isNaN(date) ? "" : date.toLocaleTimeString(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit" });
  };

  /** A file by its name, and its folder after it: what is cut in a narrow panel is the folder. */
  function fileName(path, line) {
    const at = path.lastIndexOf("/");
    return [el("strong", {}, path.slice(at + 1) + (line ? `:${line}` : "")), at > 0 ? el("span", { class: "dir" }, path.slice(0, at)) : null];
  }

  const plain = (path) => path.slice(path.lastIndexOf("/") + 1);

  /** How long something has been going on. The clock moves by itself (see tick). */
  const since = (iso) => el("span", { class: "elapsed", "data-since": iso, "aria-hidden": "true" }, elapsed(iso));
  function elapsed(iso) {
    const seconds = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
    if (isNaN(seconds)) return "";
    const minutes = Math.floor(seconds / 60);
    return minutes >= 60 ? t("{0} h {1} min", Math.floor(minutes / 60), minutes % 60) : minutes ? t("{0} min {1} s", minutes, seconds % 60) : t("{0} s", seconds);
  }
  const tick = () => {
    for (const clock of document.querySelectorAll("[data-since]")) clock.textContent = elapsed(clock.dataset.since);
  };

  /** The server's mode, in words. */
  const modelsOf = (mode) => ({ palantir: "Palantir", local: t("Local model"), demo: t("Server in demo mode") })[mode] || "";

  // --- Top bar -----------------------------------------------------------------------------------
  /** Near the limit of the month, it says so before it is reached. */
  function allowanceNote(allowance) {
    const part = allowance ? allowance.used / allowance.tokens : 0;
    if (part < 0.8) return null;
    return el("span", { class: part >= 1 ? "error" : "warning", title: t("{0} of {1} tokens", numbers(allowance.used), numbers(allowance.tokens)) },
      part >= 1 ? t("You have used all your tokens of this month") : t("{0} of this month's tokens used", share(allowance.used, allowance.tokens)));
  }

  /** Only what needs the developer: when all is well, it is in the menu. */
  function connection(s) {
    const c = s.connection;
    if (c.demo) return null;
    if (isOff(c)) {
      return el("header", { class: "top off s-bad" },
        el("span", { class: "dot off", title: c.error || c.server }, c.lost ? t("The server does not answer. Trying again…") : c.error ? t("Not connected: {0}", c.error) : t("Not connected to {0}", c.server)),
        el("span", { class: "row" },
          button(t("Connect"), () => post("connect"), { class: "small" }),
          button(t("What is wrong?"), () => post("diagnose"), { class: "secondary small", title: t("Checks the connection step by step and says how to fix it") }),
          button(t("Server…"), () => post("page", { page: "connection" }), { class: "secondary small" }),
          button(t("Try demo mode"), () => post("demo", { value: true }), { class: "secondary small", title: t("Without a server or a model: example answers and changes") })));
    }
    if (c.user && badModel(c)) {
      return el("header", { class: "top off s-warn" }, el("span", { class: "dot warn" }, badModel(c)),
        el("span", { class: "row" },
          button(t("Connection and model"), () => post("page", { page: "connection" }), { class: "small" }),
          button(t("What is wrong?"), () => post("diagnose"), { class: "secondary small", title: t("Checks the connection step by step and says how to fix it") })));
    }
    if (c.user) {
      const near = allowanceNote(c.allowance);
      return near || !c.enabled ? el("header", { class: "top s-warn" }, near,
        !c.enabled ? el("span", { class: "warning" }, t("The agents are switched off on the server.")) : null) : null;
    }
    if (c.signIn) {
      return el("header", { class: "top sign-in s-warn" },
        el("span", { class: "dot warn" }, t("Connected to {0}", c.server)),
        button(t("Sign in with your company account"), () => post("signIn"), { class: "small" }));
    }
    return el("header", { class: "top sign-in s-warn" },
      el("span", { class: "dot warn", title: c.server }, t("The API token is missing or wrong")),
      button(t("Save the API token…"), () => post("setApiToken"), { class: "small" }));
  }

  /** A newer version of the extension came with the server. */
  function updateNotice(update) {
    return el("aside", { class: "update", "aria-label": t("New version") },
      el("details", {}, el("summary", {}, t("There is a new version of Patogramer: {0}", update.version)),
        el("ul", {}, update.notes.map((note) => el("li", {}, note)))),
      el("div", { class: "row" },
        update.url ? button(t("Download"), () => post("downloadUpdate"), { class: "small" }) : el("span", { class: "hint" }, t("Ask for it to whoever takes care of Patogramer in your company.")),
        button(t("Not now"), () => post("dismissUpdate"), { class: "secondary small" })));
  }

  const compact = (n) => numbers(n, { notation: "compact", maximumFractionDigits: 1 });
  const numbers = (n, options) => new Intl.NumberFormat(state.language || "en", options).format(n);
  /** "1,234 tokens", or nothing when none were used (the demo, an old server). */
  const tokensOf = (n) => (n ? t("{0} tokens", numbers(n)) : "");

  /** The conversation's name: click to see the others. */
  function threadBar(s) {
    const thread = s.thread || { title: "", count: 1 };
    const task = s.tab === "agent";
    const spent = thread.tokens ? t("Used in this conversation: {0}", tokensOf(thread.tokens)) : "";
    return el("nav", { class: "thread", "aria-label": task ? t("Task") : t("Conversation") },
      task ? button(icon("back"), () => post("tab", { tab: "agent" }), { class: "icon", title: t("All the tasks"), "aria-label": t("All the tasks") }) : null,
      task ? el("span", { class: "thread-name static", title: [thread.title, spent].filter(Boolean).join("\n") }, el("span", { class: "label" }, thread.title))
        : el("button", { type: "button", class: "thread-name", title: [t("Conversations: open, rename or delete"), spent].filter(Boolean).join("\n"), onclick: () => post("conversations") },
          el("span", { class: "label" }, thread.title || t("New conversation")),
          thread.count > 1 ? el("span", { class: "count" }, String(thread.count)) : null,
          icon("down", "caret")),
      button(icon("search"), () => post("searchHistory"), { class: "icon", title: t("Search the conversations"), "aria-label": t("Search the conversations") }),
      task ? null : button(icon("plus"), () => post("newConversation"), { class: "icon", title: t("New conversation"), "aria-label": t("New conversation") }),
      s.history.length || thread.count > 1
        ? button(icon("bin"), () => post("deleteConversation"), { class: "icon delete", title: task ? t("Delete this task") : t("Delete this chat"), "aria-label": task ? t("Delete this task") : t("Delete this chat"), disabled: Boolean(s.busy) })
        : null);
  }

  /** Chat and Agent: the second one says how many tasks need the developer, or that it is working. */
  function tabs(s) {
    const needed = s.agentTasks.filter((task) => ["asking", "decide"].includes(task.state)).length;
    const working = s.agentTasks.some((task) => task.state === "working");
    const tab = (id, label, ...more) => el("button", { type: "button", role: "tab", id: `tab-${id}`, class: "tab", "aria-selected": s.tab === id && !s.page ? "true" : "false", tabindex: s.tab === id ? "0" : "-1", onclick: () => post("tab", { tab: id }) }, icon(id === "chat" ? "ask" : "agent"), label, ...more);
    const other = (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const id = s.tab === "agent" ? "chat" : "agent";
      focusTab = id;
      post("tab", { tab: id });
    };
    return el("div", { class: "tabs" },
      el("div", { class: "tablist", role: "tablist", "aria-label": t("Chat or agent"), onkeydown: other },
        tab("chat", t("Chat")),
        tab("agent", t("Agent"),
          needed ? el("span", { class: "needed", title: needYou(needed) }, String(needed), el("span", { class: "sr-only" }, ` ${needYou(needed)}`)) : null,
          working && !needed ? el("span", { class: "typing", role: "img", "aria-label": t("working") }, el("i"), el("i"), el("i")) : null)),
      el("span", { class: "grow" }),
      menuButton(s));
  }

  const needYou = (count) => t("{0} task(s) waiting for you", count);

  /** There is no server, or it no longer answers. */
  const isOff = (c) => !c.demo && (!c.connected || c.lost);

  /** What is wrong with the model, if the server works. */
  const badModel = (c) => (c.demo ? "" : c.modelState === "down" ? t("The server works, but its model server does not answer.") : c.modelState === "missing" ? t("The model server does not have the model that is set.") : "");

  /** The menu, with a dot that says how the connection is: green if the server answers, red if not. */
  function menuButton(s) {
    const c = s.connection;
    const how = c.demo ? t("Demo mode: no server or model. The answers and changes are examples.") : isOff(c) ? t("Not connected to {0}", c.server) : badModel(c) || (c.user ? t("Connected as {0}", c.user) : t("Not connected or not signed in"));
    const label = `${t("Menu")}. ${how}`;
    return el("button", { type: "button", id: "menu-button", class: "menu-button", onclick: () => toggleMenu(!menuOpen), title: label, "aria-label": label, "aria-expanded": menuOpen ? "true" : "false" },
      el("span", { class: `dot ${c.demo ? "demo" : isOff(c) ? "off" : c.user && !badModel(c) ? "on" : "warn"}` }), c.demo ? t("Demo") : null, icon("more", "dots"));
  }

  function toggleMenu(open) {
    menuOpen = open;
    menuOpening = open;
    menuMore = false;
    render();
    const target = document.getElementById(open ? "menu" : "menu-button");
    if (target) (open ? target.querySelector("button") : target).focus();
  }

  /** A click anywhere else, or in the editor, closes the menu and leaves the focus where it went. */
  function closeMenu() {
    if (!menuOpen && !quickOpen) return;
    menuOpen = false;
    quickOpen = false;
    render();
  }
  document.addEventListener("click", (e) => e.target.closest("#menu, #menu-button, .quick-menu, .quick-more") || closeMenu());
  window.addEventListener("blur", closeMenu);

  /** What is used every day; the rest, in groups, under "More…". It floats over the chat. */
  function menu(s) {
    const c = s.connection;
    const does = (sign, label, type, extra) => el("li", {}, button([icon(sign), label], () => {
      menuOpen = false;
      post(type, extra);
      render();
    }));
    const item = (sign, page, label) => does(sign, label, "page", { page });
    const group = (id, title, ...items) => (items.some(Boolean) ? el("section", { "aria-labelledby": `menu-${id}` }, el("h3", { id: `menu-${id}` }, title), el("ul", {}, items)) : null);
    const more = () => {
      menuMore = !menuMore;
      render();
      document.getElementById("menu-more").focus();
    };
    const about = c.demo ? t("The answers and changes are examples.") : [modelsOf(c.mode), c.model, c.server].filter(Boolean).join(" · ");
    const spent = c.allowance ? t("{0} of this month's tokens used", share(c.allowance.used, c.allowance.tokens)) : "";
    const pop = menuOpening ? " pop" : "";
    menuOpening = false;
    return el("div", { class: "menu-place" }, el("div", { id: "menu", class: `menu${pop}`, onkeydown: (e) => e.key === "Escape" && toggleMenu(false) },
      c.user || c.demo ? el("button", { type: "button", class: "account", onclick: () => {
        menuOpen = false;
        post("page", { page: "connection" });
        render();
      }, title: [c.user, about, spent].filter(Boolean).join("\n") },
        el("strong", {}, c.demo ? t("Demo mode") : c.user), " ", el("span", { class: "muted" }, about)) : null,
      el("ul", {},
        does("review", t("Review my changes (Git)"), "quick", { mode: "review", text: "" }),
        does("commit", t("Write the commit message"), "commitMessage"),
        s.check ? does("tests", t("Run the project check (tests or build)"), "runCheck") : null,
        does("tune", t("All the settings"), "settings"),
        el("li", {}, button([icon("more"), el("span", { class: "grow" }, t("More…")), icon("down", menuMore ? "caret up" : "caret")], more, { id: "menu-more", class: "more", "aria-expanded": menuMore ? "true" : "false" }))),
      menuMore ? [
        group("project", t("Project"),
          does("commit", t("Write the pull request description"), "prDescription"),
          does("learn", t("Read the whole repository (project guide)…"), "learnProject"),
          does("document", t("Open the project notes"), "projectNotes")),
        group("team", t("Team and server"),
          s.pages.team ? item("document", "team", t("Rules and commands of the team")) : null,
          s.pages.usage ? item("chart", "usage", c.manager ? t("Token usage of the team") : t("My token usage")) : null,
          s.pages.summary ? item("clock", "summary", t("Summary of the week")) : null,
          s.pages.status ? item("pulse", "status", t("How the server is doing")) : null,
          item("server", "connection", t("Connection and model")),
          c.demo ? null : does("pulse", t("Check the connection"), "diagnose")),
        group("conversations", t("Conversations"),
          s.history.length ? does("save", t("Export the conversation to Markdown"), "exportConversation") : null,
          s.history.length || (s.thread && s.thread.count > 1) ? does("bin", t("Delete every conversation"), "clearHistory") : null),
        group("settings", t("Settings"),
          s.completions.available ? item("edit", "suggestions", t("Suggestions while typing")) : null,
          does("lock", t("Forget what the agent may do in this project"), "forgetPermissions"),
          does("play", c.demo ? t("Leave demo mode") : t("Try demo mode"), "demo", { value: !c.demo }),
          c.signIn && c.user ? does("exit", t("Sign out"), "signOut") : null),
      ] : null));
  }

  /** What goes on in the other chats, while this one is open. */
  function elsewhere(s) {
    return el("ul", { class: "elsewhere", "aria-label": t("Working in other chats") }, s.elsewhere.map((chat) => el("li", { class: chat.asking ? "asking s-warn" : "s-run" },
      chat.asking ? icon("alert") : dots(),
      el("span", { class: "label", title: chat.label }, chat.asking ? t("“{0}” needs your answer", chat.title) : t("Working in “{0}”", chat.title)),
      button(t("Go"), () => post("openConversation", { id: chat.id }), { class: chat.asking ? "small" : "secondary small", "aria-label": t("Go to the chat “{0}”", chat.title) }))));
  }

  /** Who wrote a message, when and what it used, above it. */
  const byline = (who, at, tokens, tag) => el("div", { class: "who" }, tag, el("span", { class: "name" }, who), at ? el("span", { class: "time", title: tokensOf(tokens) }, time(at)) : null);

  // --- Chat --------------------------------------------------------------------------------------
  /** The first three steps, until they are done or skipped. The next one has its buttons. */
  function firstSteps(s) {
    const { connected, asked, kept } = s.firstSteps;
    const file = s.context.active && s.context.active.path;
    const starter = (action, label) => (file
      ? button(label, () => post("starter", { action }), { class: "small", disabled: Boolean(s.busy) })
      : el("span", { class: "hint" }, t("Open a file of your project first.")));
    const steps = [
      [connected, t("Connect"), t("To your team's server, or to the demo: it needs nothing."), () => (s.connection.signIn ? [button(t("Sign in with your company account"), () => post("signIn"), { class: "small" })] : [
        button(t("Connect"), () => post("connect"), { class: "small" }),
        button(t("Server…"), () => post("page", { page: "connection" }), { class: "secondary small" }),
        button(t("Try demo mode"), () => post("demo", { value: true }), { class: "secondary small" })])],
      [asked, t("Ask something"), t("About the open file, or anything of your project. Write it below, or try this:"), () => [starter("explain", t("Explain this file"))]],
      [kept, t("Keep a change"), t("Patogramer proposes it in the file, in colors. Nothing stays until you press Keep."), () => [starter("document", t("Document this file"))]],
    ];
    const next = steps.findIndex(([done]) => !done);
    return el("section", { class: "first-steps", "aria-label": t("First steps") },
      el("div", { class: "row" }, el("h3", {}, t("First steps")), el("span", { class: "grow" }), link(t("Skip"), () => post("skipFirstSteps"))),
      el("ol", {}, steps.map(([done, title, hint, actions], i) => el("li", { class: done ? "done" : i === next ? "next" : "" }, el("span", { class: "number", "aria-hidden": "true" }, done ? icon("check") : String(i + 1)),
        el("strong", {}, title, done ? el("span", { class: "sr-only" }, ` (${t("done")})`) : null),
        i === next ? el("p", { class: "hint" }, hint) : null,
        i === next ? el("div", { class: "row" }, actions()) : null))));
  }

  /** A command of the terminal, or the build, has just failed. */
  function failureHelp(s) {
    return el("aside", { class: "failure-help", "aria-label": t("Something failed") },
      icon("alert"), el("span", { class: "label", title: s.failure.command }, t("{0} failed.", s.failure.command)),
      el("div", { class: "row" },
        button(t("Explain it"), () => post("explainFailure"), { class: "small" }),
        button(t("Fix it"), () => post("fixFailure"), { class: "secondary small" }),
        button(icon("close"), () => post("dismissFailure"), { class: "icon", title: t("Dismiss"), "aria-label": t("Dismiss") })));
  }

  /** Something the developer always corrects: maybe a rule of the project. */
  function lessonOffer({ from, to, times }) {
    return el("aside", { class: "failure-help lesson", "aria-label": t("Something you always correct") },
      icon("info"), el("span", { class: "label" }, t("You have changed {0} to {1} {2} times. Should I always write it like that?", `“${from}”`, `“${to}”`, times)),
      el("div", { class: "row" },
        button(t("Yes, in this project"), () => post("lesson", { value: true }), { class: "small", title: t("It is written in the notes of the project (.patogramer/notes.md), that go with every message") }),
        button(t("No"), () => post("lesson", { value: false }), { class: "secondary small" })));
  }

  function welcome(s) {
    const file = s.context.active && s.context.active.path;
    const start = (action, label, hint, needsFile) => el("button", {
      type: "button",
      class: `starter mode-${{ explain: "ask" }[action] || action}`,
      disabled: needsFile && !file,
      onclick: () => post("starter", { action }),
    }, el("span", { class: "tile" }, icon({ explain: "ask" }[action] || action)), el("span", { class: "words" }, el("strong", {}, label), el("span", {}, needsFile && !file ? t("Open a file first") : hint)));
    const pending = s.firstSteps ? [] : halfWay(s);
    return el("div", { class: "welcome" },
      duck(isOff(s.connection) || badModel(s.connection) ? "trouble" : "calm", "big"),
      el("h2", {}, t("Hi! What are we doing?")),
      s.firstSteps ? firstSteps(s) : [pending.length ? el("section", {}, el("h3", {}, t("You have this half way")), el("div", { class: "starters now" }, pending)) : null,
        el("div", { class: "starters" },
          start("explain", t("Explain this file"), file ? plain(file) : "", true),
          start("tests", t("Generate tests"), file ? plain(file) : "", true),
          s.moment ? null : start("review", t("Review my changes"), t("What you have not committed yet"), false),
          learnStarter(s))],
      el("p", { class: "hint" }, t("Or write below what you want. Changes appear in the file, in colors, and you decide.")),
      s.connection.connected || s.firstSteps ? null : el("p", { class: "hint" }, t("Without a server, try demo mode.")));
  }

  /** What is half way in the project, the most urgent first: something that failed, conflicts and changes without a commit. */
  function halfWay(s) {
    const { conflicts, changes } = s.moment || { conflicts: 0, changes: 0 };
    const offer = (mode, label, hint, type, extra) => el("button", { type: "button", class: `starter mode-${mode}`, disabled: Boolean(s.busy), onclick: () => post(type, extra) }, el("span", { class: "tile" }, icon(mode)), el("span", { class: "words" }, el("strong", {}, label), el("span", {}, hint)));
    return [
      s.failure ? offer("fix", t("Fix what has failed"), s.failure.command, "fixFailure") : null,
      conflicts ? offer("fix", t("Resolve the conflicts"), t("In {0} file(s)", conflicts), "resolveConflicts") : null,
      changes ? offer("review", t("Review my changes"), t("{0} file(s) without a commit", changes), "starter", { action: "review" }) : null,
      changes && !conflicts ? offer("commit", t("Write the commit message"), t("From what has changed"), "commitMessage") : null,
    ].filter(Boolean);
  }

  /** Reading the whole repository: it says how long it takes before starting. */
  function learnStarter(s) {
    const g = s.guide;
    const hint = g.reading ? t("Reading it now…") : g.exists ? t("Written on {0}. Only what changed is read", g.updated) : t("It says first how long it takes and the tokens it uses");
    return el("button", { type: "button", class: "starter mode-learn", disabled: g.reading, onclick: () => post("learnProject") },
      el("span", { class: "tile" }, icon("learn")), el("span", { class: "words" }, el("strong", {}, g.exists ? t("Update the project guide") : t("Read the whole repository")), el("span", {}, hint)));
  }

  function userEntry(s, e) {
    const mode = s.modes.find((m) => m.id === e.mode);
    const special = { check: t("Check"), commit: t("Commit"), pr: t("Pull request") }[e.mode];
    const label = mode ? mode.label : special;
    const files = e.files || [];
    const open = openClips.has(e.id);
    if (editing && editing.id === e.id) return editForm(s, e);
    return el("div", { class: `msg user mode-${e.mode}`, "data-id": e.id },
      byline(t("You"), e.time, 0, label ? el("span", { class: "mode-tag" }, icon(e.mode), label) : null),
      el("div", { class: "bubble" },
        el("div", { class: "text" }, e.text)),
      el("div", { class: "under" },
        mode && !e.fixed ? el("button", {
          type: "button",
          class: "clip",
          disabled: Boolean(s.busy),
          title: t("Edit and send again from here"),
          "aria-label": t("Edit and send again from here"),
          onclick: () => edit({ id: e.id, text: e.text === label ? "" : e.text }), // sent with no text: the chat shows the mode's name
        }, icon("edit")) : null,
        files.length ? el("button", {
          type: "button",
          class: "clip",
          "data-clip": e.id,
          "aria-expanded": open ? "true" : "false",
          "aria-label": t("Attached files: {0}", files.length),
          title: files.join("\n"),
          onclick: () => {
            if (!openClips.delete(e.id)) openClips.add(e.id);
            render();
            const again = document.querySelector(`[data-clip="${CSS.escape(e.id)}"]`);
            if (again) again.focus();
          },
        }, icon("clip"), String(files.length)) : null),
      files.length && open ? el("ul", { class: "attached" }, files.map((f) => el("li", {}, (e.links || []).includes(f) ? fileLink(e, f) : f))) : null);
  }

  /** Starts changing a sent message where it is, or stops. */
  function edit(message) {
    const before = editing;
    editing = message;
    render();
    const target = message ? document.getElementById("edit-message") : document.querySelector(`[data-id="${CSS.escape(before.id)}"] .clip`);
    if (target) target.focus();
  }

  /** A sent message as a box: sending it again replaces it and all that came after. */
  function editForm(s, e) {
    const text = el("textarea", { id: "edit-message", class: "comment", rows: String(Math.min(10, editing.text.split("\n").length + 1)), "aria-label": t("The message, to change it"), oninput: () => (editing.text = text.value) });
    const again = () => {
      post("resend", { id: e.id, text: text.value });
      editing = null;
      render();
    };
    text.value = editing.text;
    text.addEventListener("keydown", (event) => {
      if (event.key === "Escape") edit(null);
      else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        again();
      }
    });
    const last = s.history[s.history.length - 1];
    return el("div", { class: `msg user editing mode-${e.mode}`, "data-id": e.id }, byline(t("You"), e.time), el("div", { class: "bubble" }, text,
      last && last.id !== e.id ? el("p", { class: "hint" }, t("What came after it is deleted, and it starts again from here.")) : null,
      el("div", { class: "row end" }, button(t("Cancel"), () => edit(null), { class: "secondary small" }), button(t("Send again"), again, { class: "small" }))));
  }

  function assistant(e, ...body) {
    return el("div", { class: `msg assistant ${e.kind}`, "data-id": e.id },
      el("div", { class: "body" }, byline("Patogramer", e.time, e.tokens, duck(e.kind === "error" ? "trouble" : e.streaming ? "work" : "calm")), el("div", { class: "bubble" }, ...body)));
  }

  /** What the model looked at in the project by itself: the last thing while it works, then a list to open. */
  function lookedAt(e) {
    if (!e.looked || !e.looked.length) return null;
    if (e.streaming) return el("p", { class: "looked muted", role: "status" }, e.looked[e.looked.length - 1]);
    return el("details", { class: "looked" },
      el("summary", {}, t("What it looked at in the project ({0})", e.looked.length)),
      el("ul", {}, e.looked.map((what) => el("li", {}, what))));
  }

  /** Whether it was any good. Pressing the same one again takes it back. */
  function rating(e) {
    if (!state.rates || e.streaming) return null;
    const thumb = (good, sign, label) => button(sign, () => post("rate", { id: e.id, good }), { class: `thumb ${good ? "s-ok" : "s-bad"} ${e.rating === good ? "on" : ""}`, title: `${label}. ${t("Only the kind of work is counted: not your name, nor what you asked")}`, "aria-label": label, "aria-pressed": e.rating === good ? "true" : "false" });
    return el("span", { class: "rating", role: "group", "aria-label": t("Was it any good?") }, thumb(true, icon("thumb"), t("It was good")), thumb(false, icon("thumb", "bad"), t("It was not good")));
  }

  /** What is being said of the answers that were no good, by message: it is not lost when they are drawn again. */
  const complaints = new Map();
  /** An answer that was no good: what was wrong with it, to ask for another. */
  function complaint(e) {
    if (e.rating !== false || !state.rates || e.streaming) return null;
    if (!e.again) return el("p", { class: "hint" }, t("The next answers will not take this one into account."));
    const said = complaints.get(e.id) || { reason: "", text: "" };
    complaints.set(e.id, said);
    const reasons = [
      ...(e.kind === "proposal" || e.kind === "agent" ? [["same", t("It changes nothing")]] : []),
      ["wrong", t("It has mistakes")], ["other", t("It is not what I asked for")],
      ...(e.kind === "answer" || e.kind === "review" ? [["vague", t("It is too general")]] : []),
    ];
    const chips = reasons.map(([id, label]) => button(label, () => {
      said.reason = said.reason === id ? "" : id;
      chips.forEach((chip, i) => chip.setAttribute("aria-pressed", String(reasons[i][0] === said.reason)));
    }, { class: "chip reason", "aria-pressed": String(said.reason === id) }));
    const words = el("textarea", { class: "comment", rows: "2", "aria-label": t("What was wrong, in your words"), placeholder: t("Tell it more, if you want…"), oninput: () => (said.text = words.value) });
    words.value = said.text;
    const send = () => {
      complaints.delete(e.id);
      post("again", { id: e.id, reason: said.reason, text: said.text });
    };
    words.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        send();
      }
    });
    return el("div", { class: "complaint", role: "group", "aria-label": t("What was wrong?") },
      el("strong", {}, t("What was wrong?")), el("div", { class: "row" }, chips), words,
      el("div", { class: "row" }, button(t("Try again"), send, { class: "small", title: t("Asks for another answer, which takes the place of this one") }),
        el("span", { class: "hint" }, t("It takes the place of this answer."))));
  }

  function answerEntry(s, e) {
    if (e.streaming) {
      return assistant(e, lookedAt(e), e.text ? markdown(e.text, e) : null, el("span", { class: "typing", role: "status", "aria-label": t("Writing…") }, el("i"), el("i"), el("i")),
        el("div", { class: "row end" }, link(t("Stop"), () => post("cancel"))));
    }
    return assistant(e, lookedAt(e), markdown(e.text, e), el("div", { class: "row end" },
      e.doable ? button(t("Do it in the file"), () => post("doIt", { id: e.id }), { class: "secondary small", disabled: Boolean(s.busy), title: t("Propose in the file the change this answer describes") }) : null,
      e.doable ? el("span", { class: "grow" }) : null,
      rating(e),
      link(t("Copy"), () => post("copy", { id: e.id }))), complaint(e));
  }

  /** The agent at work inside a chat (of before it had its own tab): all in one message. */
  function agentEntry(e) {
    return assistant(e, planList(e), agentLog(e), saidWhile(e), liveCommand(e), ...(e.report ? reportOf(e) : [e.text ? markdown(e.text, e) : null]), agentFoot(e));
  }

  function planList(e) {
    const marks = { done: () => icon("check"), doing: () => dots(), pending: () => null };
    const names = { done: t("done"), doing: t("in progress"), pending: t("to do") };
    return e.plan.length ? el("ol", { class: "plan", "aria-label": t("Plan") }, e.plan.map((step) => el("li", { class: step.status },
      el("span", { class: "mark", title: names[step.status], role: "img", "aria-label": names[step.status] }, marks[step.status]()), el("span", {}, step.text)))) : null;
  }

  const agentLog = (e) => (e.looked.length ? el("details", { class: "looked", open: outputs.get(e.id) || false, ontoggle: (event) => outputs.set(e.id, event.target.open) },
    el("summary", {}, e.streaming ? e.looked[e.looked.length - 1] : t("What it did ({0})", e.looked.length)),
    el("ul", {}, e.looked.map((what) => el("li", {}, what)))) : null);

  /** What the developer said to the agent while it worked. */
  const saidWhile = (e) => (e.said && e.said.length ? el("ul", { class: "said", "aria-label": t("What you said while it worked") }, e.said.map((said) => {
    const state = said.read ? t("It has read it") : e.streaming ? t("It reads it before its next step") : t("It finished without reading it");
    return el("li", { class: said.read ? "s-ok" : "s-idle" }, el("span", {}, said.text), el("span", { class: "muted", title: state, role: "img", "aria-label": state }, icon(said.read ? "check" : e.streaming ? "clock" : "minus")));
  })) : null);

  const liveCommand = (e) => (e.live ? el("div", { class: "live" }, el("code", {}, `$ ${e.live.command}`), liveOutput(e.live.output)) : null);

  const agentFoot = (e) => (e.streaming
    ? el("div", { class: "row" }, el("span", { class: "typing", role: "status", "aria-label": t("Working…") }, el("i"), el("i"), el("i")), el("span", { class: "grow" }),
      button(t("Stop"), () => post("cancel"), { class: "secondary danger small", title: t("Stop the agent. What it has done so far is shown for you to decide.") }))
    : e.text ? [el("div", { class: "row end" }, rating(e), link(t("Copy"), () => post("copy", { id: e.id }))), complaint(e)] : null);

  /** The end of what a command is writing, scrolled to its last line. */
  function liveOutput(output) {
    if (!output) return null;
    const lines = output.split("\n").slice(-12);
    return el("pre", { class: "output" }, lines.join("\n"));
  }

  /** The agent stopped half way (a limit, an error, the editor closed): it can go on with all it knew. */
  const resumeCard = () => el("div", { class: "msg assistant resume" }, el("div", { class: "body" }, byline("Patogramer", "", 0, duck()), el("div", { class: "bubble" },
    el("p", {}, t("The agent stopped half way. It can go on with what it already knows.")),
    el("div", { class: "row" }, button(t("Continue"), () => post("resume"))))));

  /** The plan of the agent, before it changes anything: a step per line, to correct them. */
  function planCard(p) {
    const steps = el("textarea", { class: "comment steps", "aria-label": t("The steps of the plan, one per line"), rows: String(Math.min(12, p.steps.length + 1)) });
    steps.value = p.steps.map((step, i) => `${i + 1}. ${step}`).join("\n");
    const comment = el("textarea", { class: "comment", rows: "1", "aria-label": t("What the other plan should be like"), placeholder: t("For another plan: what should be different?") });
    const [start, other] = p.options;
    return el("div", { class: "msg assistant prompt plan-prompt", role: "group", "aria-label": p.title }, el("div", { class: "body" }, byline("Patogramer", "", 0, duck()), el("div", { class: "bubble" },
      head("info", p.title),
      p.reason ? el("p", { class: "muted" }, p.reason) : null,
      steps,
      el("p", { class: "hint" }, t("You can change the steps. Nothing is touched until you say so.")),
      comment,
      el("div", { class: "row" },
        button(start.label, () => post("answer", { id: p.id, value: start.value, text: steps.value })),
        button(other.label, () => (comment.value.trim() ? post("answer", { id: p.id, value: other.value, text: comment.value }) : comment.focus()), { class: "secondary" }),
        button(t("Stop"), () => post("cancel"), { class: "secondary danger" })))));
  }

  /** The agent asks something and waits: permission for one thing, or a question. */
  function promptCard(p) {
    const comment = p.input ? el("textarea", { class: "comment", rows: "2", "aria-label": p.kind === "question" ? t("Your answer") : t("Why not, or what to do instead"), placeholder: p.kind === "question" ? t("Or write your answer…") : t("If not, say why or what to do instead (optional)") }) : null;
    const answer = (value) => post("answer", { id: p.id, value, text: comment ? comment.value : "" });
    return el("div", { class: `msg assistant prompt ${p.kind}`, role: "group", "aria-label": p.title }, el("div", { class: "body" }, byline("Patogramer", "", 0, duck()), el("div", { class: "bubble" },
      head(p.kind === "question" ? "ask" : "lock", p.title),
      p.reason ? el("p", { class: "muted" }, p.reason) : null,
      promptDetail(p),
      p.warning ? el("p", { class: "warning", role: "alert" }, p.warning) : null,
      comment,
      el("div", { class: "row" },
        p.options.map((o, i) => button(o.label, () => answer(o.value), { class: i && p.kind === "permission" ? "secondary" : "" })),
        p.kind === "question" ? button(t("Send"), () => (comment.value.trim() ? answer("") : comment.focus()), { class: "secondary" }) : null))));
  }

  /** The command or the change that is asked for, exactly. */
  const promptDetail = (p) => (p.detail ? el("pre", { class: "detail", tabindex: "0" }, p.diff
    ? p.detail.split("\n").map((line) => el("span", { class: /^(\+\+\+|---) /.test(line) ? "" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "" }, `${line}\n`))
    : p.detail) : null);

  /** Puts back the files of a round, as they were before it. */
  function undoLink(e) {
    return e.undo ? link(t("Undo this round"), () => post("undoRound", { id: e.id }), { class: "undo", title: t("Put the files of this round back as they were before it") }) : null;
  }

  function checkEntry(s, e) {
    if (e.streaming) {
      return assistant(e,
        head("tests", t("Check"), pill("run", "dots", t("working"))),
        el("p", {}, el("code", {}, e.command)),
        liveOutput(e.output),
        el("div", { class: "row" }, el("span", { class: "typing", role: "status", "aria-label": t("Working…") }, el("i"), el("i"), el("i")), el("span", { class: "grow" }), button(t("Stop"), () => post("cancel"), { class: "secondary danger small" })));
    }
    const passed = e.exitCode === 0;
    const lines = e.output ? e.output.split("\n").length : 0;
    return assistant(e,
      head("tests", t("Check"), passed ? pill("ok", "check", t("passes")) : pill("bad", "close", t("fails ({0})", e.exitCode))),
      el("p", {}, el("code", {}, e.command)),
      e.output ? el("details", { open: outputs.has(e.id) ? outputs.get(e.id) : !passed, ontoggle: (event) => outputs.set(e.id, event.target.open) }, el("summary", {}, t("Output ({0} lines)", lines)), el("pre", { class: "output" }, e.output)) : el("p", { class: "muted" }, t("No output.")),
      el("div", { class: "row" },
        passed ? null : button(t("Fix it"), () => post("fixCheck", { id: e.id }), { disabled: Boolean(s.busy), title: t("Ask for a fix with this output") }),
        button(t("Run again"), () => post("runCheck"), { class: "secondary small", disabled: Boolean(s.busy) })));
  }

  const proposalEntry = (s, e) => assistant(e, head("edit", t("Proposal"), proposalPill(s, e)), lookedAt(e), e.summary ? markdown(e.summary, e) : null, ...proposedFiles(s, e), proposalFoot(s, e));

  /** Another look by the model, and whether the proposal was any good. */
  function proposalFoot(s, e) {
    const left = e.live && s.proposal && s.proposal.changes.some((c) => c.status === "pending");
    return left || state.rates ? [el("div", { class: "row end" },
      left && !s.busy ? link(t("Let the model review it"), () => post("reviewProposal"), { title: t("The model looks for mistakes in these changes") }) : null, el("span", { class: "grow" }), rating(e)), complaint(e)] : null;
  }

  /** How much of the proposal is decided. */
  function proposalPill(s, e) {
    if (!e.live || !s.proposal || !s.proposal.changes.length) return null;
    const pending = s.proposal.changes.filter((c) => c.status === "pending").length;
    return pending ? pill("warn", "clock", t("{0} to decide", pending)) : pill("ok", "check", t("decided"));
  }

  const counts = ({ added, removed }) => el("span", { class: "counts" }, added || !removed ? el("span", { class: "add" }, `+${added}`) : null, added && removed ? " " : null, removed ? el("span", { class: "del" }, `−${removed}`) : null);

  /** A new file, one that changes or one that goes. */
  function actionIcon(action) {
    const what = { create: t("new"), delete: t("delete"), modify: t("changed") }[action] || action;
    return el("span", { class: "action", role: "img", title: what, "aria-label": what }, icon({ create: "plus", delete: "bin" }[action] || "edit"));
  }

  /** How each change was the last time it was drawn, to show that it has just been decided. */
  const looks = new Map();

  /** The files of a proposal, with what can still be decided. */
  function proposedFiles(s, e) {
    const action = { create: t("new"), delete: t("delete") };
    if (!e.live || !s.proposal) {
      return [
        e.files.length
          ? el("ul", { class: "changes static" }, e.files.map((f) => el("li", { class: `is-${f.action}` },
            actionIcon(f.action), el("span", { class: "file-name", title: f.path }, fileName(f.path)),
            counts(f))))
          : el("p", { class: "muted" }, t("No changes.")),
        e.undo ? el("div", { class: "row" }, undoLink(e)) : null];
    }
    const status = { pending: "", applied: t("applied"), discarded: t("discarded"), failed: t("error") };
    const changes = s.proposal.changes;
    const pending = changes.filter((c) => c.status === "pending").length;
    const rows = changes.map((c) => {
      const inFile = c.blocks !== null && c.blocks !== undefined;
      const open = () => post(c.action === "delete" || s.proposalMode === "diff" ? "diff" : "showInFile", { id: c.id });
      const more = openChanges.has(c.id);
      const decide = (type, sign, label) => button(sign, () => post(type, { id: c.id }), { class: `verdict ${type}`, title: label, "aria-label": `${label}: ${c.path}` });
      const about = [action[c.action], c.path, c.error, inFile ? t("{0} change(s) to look at", c.blocks) : "", c.risk && c.risk.level === "low" ? risks()[c.risk.reason]?.[1] : ""].filter(Boolean).join("\n");
      const warn = [c.sensitive ? el("span", { class: "badge warn", title: t("CI, settings, dependencies or secrets: never accepted without you") }, t("sensitive")) : null, c.risk && c.risk.level === "high" ? riskBadge(c) : null].filter(Boolean);
      const decidedNow = c.status !== "pending" && looks.get(c.id) === "pending";
      looks.set(c.id, c.status);
      return el("li", { class: `change ${c.status} is-${c.action}${decidedNow ? " settled" : ""}` },
        el("div", { class: "change-head" }, actionIcon(c.action), link(fileName(c.path), open, { title: about }), counts(c),
          c.status !== "pending" ? (c.status === "applied" ? pill("ok", "check", status.applied) : c.status === "failed" ? pill("bad", "alert", status.failed) : pill("idle", "minus", status.discarded)) : el("span", { class: "verdicts" },
            decide("apply", icon("check"), c.action === "delete" ? t("Delete the file") : t("Keep every change in this file")),
            decide("discard", icon("close"), t("Discard every change in this file")),
            button(icon("more", "dots"), () => {
              if (!openChanges.delete(c.id)) openChanges.add(c.id);
              render();
              const again = document.querySelector(`[data-more="${CSS.escape(c.id)}"]`);
              if (again) again.focus();
            }, { class: "verdict more", "data-more": c.id, title: t("Other ways to see it"), "aria-label": `${t("Other ways to see it")}: ${c.path}`, "aria-expanded": more ? "true" : "false" }))),
        c.status === "pending" && warn.length ? el("div", { class: "change-foot" }, warn) : null,
        c.status === "pending" && !inFile && c.note ? el("p", { class: "hint why" }, c.note) : null,
        more && c.status === "pending" ? el("div", { class: "row end" },
          c.action === "delete" ? null : button(t("Show in file"), () => post("showInFile", { id: c.id }), { class: "secondary small", title: t("Show the change in the file, block by block") }),
          button(t("Before and after, side by side"), () => post("diff", { id: c.id }), { class: "secondary small" })) : null);
    });
    const decided = changes.length - pending;
    return [
      pending && changes.length > 1 ? el("p", { class: "muted" }, t("{0} of {1} files decided", decided, changes.length)) : null,
      changes.length ? el("ul", { class: "changes" }, rows) : el("p", { class: "muted" }, t("No changes.")),
      pending ? el("div", { class: "row" },
        button(t("Keep all ({0})", pending), () => post("applyAll"), { disabled: Boolean(s.busy) }),
        button(t("Discard all"), () => post("discardAll"), { class: "secondary danger" })) : null,
      pending ? el("p", { class: "hint" }, t("Write another message to refine it.")) : null,
      !pending && (e.undo || s.check) ? el("div", { class: "row" },
        s.check && changes.some((c) => c.status === "applied")
          ? button(t("Run the check ({0})", s.check), () => post("runCheck"), { class: "secondary small", disabled: Boolean(s.busy), title: t("Save the changed files and run the project's tests or build") })
          : null,
        undoLink(e)) : null];
  }

  /** Why to look at a change first, or that it needs little. */
  function riskBadge({ risk, sensitive }) {
    const why = risk && risks()[risk.reason];
    return why && !sensitive ? el("span", { class: `badge risk ${risk.level}`, title: why[1] }, why[0]) : null;
  }

  /** Each reason to look at a change, in a word and in a sentence. */
  function risks() {
    return {
      security: [t("security"), t("Look at it well: it changes passwords, permissions or sign-in")],
      money: [t("money"), t("Look at it well: it changes prices or payments")],
      data: [t("data"), t("Look at it well: it changes the database or deletes data")],
      settings: [t("settings"), t("Look at it well: it changes settings, dependencies or how it is built")],
      commands: [t("runs things"), t("Look at it well: it runs commands or code")],
      deleted: [t("deletes a file"), t("Look at it well: the whole file goes")],
      docs: [t("docs"), t("Only documentation: it needs little review")],
      tests: [t("tests"), t("Only tests: it needs little review")],
      comments: [t("comments"), t("Only comments: it needs little review")],
    };
  }

  /** What the agent leaves, at a glance: what it changed and why, what was checked (by the extension, whatever the model says) and what to look at. */
  function reportOf(e) {
    const signs = { pass: ["check", t("passes")], fail: ["close", t("fails")], none: ["minus", t("not tried")] };
    const { checks, look, notes } = e.report;
    return [
      e.text ? markdown(e.text, e) : null,
      el("h4", {}, t("What was checked")),
      el("ul", { class: "checks" }, checks.map((c) => el("li", { class: c.state }, el("span", { class: "mark", role: "img", "aria-label": signs[c.state][1] }, icon(signs[c.state][0])), el("div", {}, inline(c.text, e))))),
      look.length || notes.length ? el("h4", {}, t("What you should look at")) : null,
      look.length || notes.length ? el("ul", { class: "look" }, look.map((f) => el("li", {}, el("span", { class: "file-name", title: f.path }, fileName(f.path)), el("span", { class: "muted" }, (risks()[f.reason] || ["", ""])[1]))), notes.map((note) => el("li", {}, note))) : null,
    ];
  }

  function reviewEntry(s, e) {
    const asked = e.asked || [];
    const left = e.findings.length - asked.length;
    const order = { error: 0, warning: 1, info: 2 };
    const findings = e.findings.map((f, index) => Object.assign({ index }, f)).sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
    return assistant(e,
      head("review", t("Review"), findings.length ? null : pill("ok", "check", t("No findings."))),
      el("p", { class: "muted" }, e.source),
      markdown(e.summary, e),
      findings.length
        ? el("ul", { class: "findings" }, findings.map((f) => el("li", { class: `finding ${f.severity}` },
          el("span", { class: `badge ${f.severity}` }, { error: t("error"), warning: t("warning"), info: t("note") }[f.severity] || f.severity),
          link(fileName(f.path, f.line), () => post("finding", { id: e.id, index: f.index }), { class: "file-name", title: `${f.path}:${f.line}` }),
          el("div", { class: "message" }, f.message),
          el("div", { class: "change-foot" }, asked.includes(f.index)
            ? el("span", { class: "muted" }, t("fix asked for"), " ", link(t("Ask again"), () => post("fixFindings", { id: e.id, index: f.index })))
            : button(t("Fix it"), () => post("fixFindings", { id: e.id, index: f.index }), { class: "secondary small", disabled: Boolean(s.busy), title: t("Ask for a change that fixes this") })))))
        : null,
      state.rates ? [el("div", { class: "row end" }, rating(e)), complaint(e)] : null,
      left > 1 ? el("div", { class: "row" }, button(t("Fix all ({0})", left), () => post("fixFindings", { id: e.id }), { disabled: Boolean(s.busy), title: t("Ask for one change that fixes them all") })) : null);
  }

  /** The end of what went wrong or was cancelled: a button to send the message again. */
  const retry = (s, e) => (e.retry ? button(t("Try again"), () => post("retry"), { class: "secondary small", disabled: Boolean(s.busy) }) : null);

  function entry(s, e) {
    if (e.role === "user") return userEntry(s, e);
    switch (e.kind) {
      case "answer": return answerEntry(s, e);
      case "agent": return agentEntry(e);
      case "proposal": return proposalEntry(s, e);
      case "review": return reviewEntry(s, e);
      case "check": return checkEntry(s, e);
      case "error": return assistant(e, el("p", { class: "with-icon s-bad", role: "alert" }, icon("alert"), el("span", {}, e.text)), retry(s, e));
      default: return el("div", { class: "note", "data-id": e.id }, el("span", {}, e.text), retry(s, e));
    }
  }

  /** What a message shows besides itself, to know when to draw it again. */
  function around(s, e) {
    if (e.role === "user") return [openClips.has(e.id), Boolean(s.busy), Boolean(editing && editing.id === e.id)];
    if (e.kind === "proposal") return e.live ? [s.rates, s.proposal, s.proposalMode, Boolean(s.busy), s.check, [...openChanges]] : [s.rates];
    return [Boolean(s.busy), s.rates];
  }

  const chatBox = el("main", { id: "chat", class: "chat", "aria-live": "polite" });
  function chat(s) {
    place(chatBox, s.listing ? taskList(s) : s.tab === "agent" ? taskDetail(s) : chatList(s));
    return chatBox;
  }

  const drawn = (s, e) => keep(`entry ${e.id}`, [e, around(s, e)], () => {
    const node = entry(s, e);
    if (arriving && !met.has(e.id)) node.classList.add("arrives");
    met.add(e.id);
    return node;
  });

  /** "Today", "Yesterday" or the date. */
  function dayOf(date) {
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
    return days === 0 ? t("Today") : days === 1 ? t("Yesterday") : date.toLocaleDateString(document.documentElement.lang || undefined, { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
  }

  function chatList(s) {
    const list = [];
    if (!s.history.length && !s.busy) {
      list.push(keep("welcome", [s.context.active && s.context.active.path, isOff(s.connection), badModel(s.connection), s.connection.connected, s.connection.signIn, s.firstSteps, s.guide, s.moment, s.failure && s.failure.command], () => welcome(s)));
    }
    let before = t("Today"); // a conversation of today says nothing
    for (const e of s.history) {
      const date = new Date(e.time);
      const day = isNaN(date) ? before : dayOf(date);
      if (day !== before) list.push(keep(`day ${e.id}`, day, () => el("div", { class: "note day" }, el("span", {}, day))));
      before = day;
      list.push(drawn(s, e));
    }
    list.push(...atTheEnd(s));
    if (s.history.length && s.firstSteps && !s.busy) {
      list.push(keep("first steps", [s.firstSteps, s.context.active && s.context.active.path, s.connection.signIn], () => firstSteps(s)));
    }
    return list;
  }

  /** What goes after the messages: what it is doing, what it asks and whether it can go on. */
  function atTheEnd(s) {
    const list = [];
    const last = s.history[s.history.length - 1];
    if (s.busy && (s.turn || !(last && last.streaming))) {
      list.push(keep("busy", s.busy, () => el("div", { class: "msg assistant busy", role: "status" },
        el("div", { class: "body" }, byline("Patogramer", "", 0, duck("work")), el("div", { class: "bubble" },
          dots(), el("span", { class: "muted" }, s.busy),
          button(t("Cancel"), () => post("cancel"), { class: "secondary small" }))))));
    }
    if (s.waiting) {
      list.push(keep("waiting", s.waiting, () => el("div", { class: "row" }, el("span", { class: "muted" }, s.waiting.paused ? t("It waits for you to start it.") : t("In the queue: it starts when there is room for it.")), el("span", { class: "grow" }),
        s.waiting.paused ? button(t("Start"), () => post("startQueue"), { class: "small" }) : null,
        button(t("Take it out of the queue"), () => post("unqueue", { id: s.waiting.id }), { class: "secondary small" }))));
    }
    if (s.prompt) list.push(prompted(s));
    if (s.resume) list.push(keep("resume", 0, resumeCard));
    return list;
  }

  const prompted = (s) => keep("prompt", s.prompt, () => (s.prompt.kind === "plan" ? planCard(s.prompt) : promptCard(s.prompt)));

  // --- The Agent tab -----------------------------------------------------------------------------
  /** How a task is, in words. */
  function taskState(task) {
    switch (task.state) {
      case "asking": return t("needs your answer");
      case "decide": return t("changes to decide");
      case "working": return t("working");
      case "waiting": return task.paused ? t("waiting for you to start it") : t("in the queue ({0})", task.place);
      case "stopped": return t("half way");
      case "failed": return t("failed");
      default: return t("finished");
    }
  }

  /** Tasks to start from. In brackets, what the developer has to write. */
  function templates(s) {
    const file = s.context.active && s.context.active.path;
    return [
      file ? [t("Raise the test coverage of this file"), t("Raise the test coverage of {0}. Look at which cases have no test, above all errors and limits, and write them as the project's other tests are written. Do not change the code itself: if you find a bug, tell me.", file)] : null,
      [t("Update a dependency"), t("Update the dependency [name] to its latest stable version. Read its notes on what changed, adapt the code that uses it and check that everything still works.")],
      [t("Fix the warnings"), t("Fix the compiler and linter warnings of the project, without silencing them and without changing what the code does. If there are too many, start with the most serious ones and tell me which are left.")],
      [t("Make the failing tests pass"), t("Run the project's tests and fix those that fail. Find the cause of each one: do not delete or weaken any test.")],
      [t("Find a bug"), t("This happens: [what happens and what should happen]. Find the cause, write a test that reproduces it and fix it.")],
      [t("Remove what is not used"), t("Look for code, files and dependencies of the project that nothing uses, and remove those you are sure of. List the doubtful ones for me without touching them.")],
      [t("Apply a guide from the web"), t("Read [address of the page] and apply what it says to this project.")],
    ].filter(Boolean);
  }

  /** Writes a template in the box, with what is missing selected: nothing is sent yet. */
  function useTemplate(text) {
    if (state.mode !== "agent") post("mode", { mode: "agent" });
    setDraft(text);
    textarea.focus();
    const missing = /\[[^\]]+\]/.exec(text);
    if (missing) textarea.setSelectionRange(missing.index, missing.index + missing[0].length);
  }

  const templateButtons = (s) => el("div", { class: "starters templates" }, templates(s).map(([label, text]) => el("button", { type: "button", class: "starter mode-agent", title: text, onclick: () => useTemplate(text) }, el("strong", { class: "words" }, label), icon("next"))));

  /** Which part of the list a task is in: those that need the developer go first. */
  const taskGroup = (task) => (["asking", "decide"].includes(task.state) ? "yours" : ["working", "waiting"].includes(task.state) ? "going" : "over");

  const TASK_LOOKS = { asking: ["warn", "alert"], decide: ["warn", "edit"], working: ["run", "dots"], waiting: ["idle", "clock"], stopped: ["idle", "stop"], failed: ["bad", "close"] };

  const rows = el("div", { class: "task-groups" });
  const groupRows = { yours: el("ul", { class: "task-list" }), going: el("ul", { class: "task-list" }), over: el("ul", { class: "task-list" }) };
  // What is over is folded, unless there is nothing else.
  const overBox = el("details", { class: "over", ontoggle: () => overBox.dataset.auto === String(overBox.open) || outputs.set("over", overBox.open) });
  function finished(own, alone) {
    const failed = own.filter((task) => task.state === "failed").length;
    const open = outputs.has("over") ? outputs.get("over") : alone;
    overBox.dataset.auto = String(open);
    if (overBox.open !== open) overBox.open = open;
    place(overBox, [keep("tasks over", [own.length, failed], () => el("summary", { class: "group-title" }, icon("next", "caret"), t("Done"), el("span", { class: "count" }, String(own.length)),
      failed ? pill("bad", "close", t("{0} failed", failed)) : null)), groupRows.over]);
    return overBox;
  }

  function taskList(s) {
    const tasks = s.agentTasks;
    const titles = { yours: t("They need you"), going: t("Under way") };
    place(rows, Object.keys(groupRows).flatMap((group) => {
      const own = tasks.filter((task) => taskGroup(task) === group);
      place(groupRows[group], own.map((task) => keep(`task ${task.id}`, task, () => taskRow(task)))); // each on its own: the others keep the focus
      if (group === "over") return own.length ? [finished(own, own.length === tasks.length)] : [];
      return own.length ? [keep(`tasks ${group}`, own.length, () => el("h3", { class: `group-title ${group}` }, titles[group], el("span", { class: "count" }, String(own.length)))), groupRows[group]] : [];
    }));
    return [
      tasks.length ? null : keep("no tasks", [isOff(s.connection), badModel(s.connection), s.connection.connected, s.context.active && s.context.active.path], () => el("div", { class: "welcome" }, duck(isOff(s.connection) || badModel(s.connection) ? "trouble" : "calm", "big"),
        el("h2", {}, t("What shall I take care of?")),
        el("p", { class: "hint" }, t("Describe a whole task below. The agent works in a separate copy of your project: it looks for what it needs, changes files, runs the tests and fixes what fails. At the end you decide what stays.")),
        el("p", { class: "hint" }, t("You can leave several: they are done in order, and you go on with your work meanwhile.")),
        el("h3", {}, t("Or start from one of these")),
        templateButtons(s),
        s.connection.connected ? null : el("p", { class: "hint" }, t("Without a server, try demo mode.")))),
      tasks.length ? keep("tasks", tasks.some((task) => task.paused), () => el("section", { class: "tasks", "aria-label": t("Tasks") },
        tasks.some((task) => task.paused) ? el("div", { class: "row" }, button([icon("play"), t("Start those that wait")], () => post("startQueue"), { class: "small" })) : null,
        rows)) : null,
      tasks.length ? keep("templates", [s.context.active && s.context.active.path], () => el("details", { class: "ideas", open: outputs.get("templates") || false, ontoggle: (event) => outputs.set("templates", event.target.open) },
        el("summary", {}, t("Ready-made tasks")), templateButtons(s))) : null,
      s.busy ? keep("busy", s.busy, () => el("p", { class: "muted", role: "status" }, s.busy)) : null,
    ];
  }

  function taskRow(task) {
    const open = () => post("openConversation", { id: task.id });
    const [tone, sign] = TASK_LOOKS[task.state] || ["ok", "check"];
    return el("li", { class: `task s-${tone}` },
      el("button", { type: "button", class: "task-open", onclick: open, "aria-label": `${task.title}: ${taskState(task)}` },
        el("span", { class: "task-title" }, task.title || t("(no name)")),
        el("span", { class: "task-under" }, pill(tone, sign, taskState(task)),
          el("span", { class: "muted doing", title: tokensOf(task.tokens) }, task.state === "working" ? task.doing || task.label : time(task.updated)))),
      task.state === "waiting" ? button(icon("close"), () => post("unqueue", { id: task.id }), { class: "clip", title: t("Take it out of the queue"), "aria-label": t("Take it out of the queue") })
        : ["working", "asking"].includes(task.state) ? (task.label === t("On the server") ? null : button(icon("stop"), () => post("cancelTask", { id: task.id }), { class: "clip", title: t("Stop"), "aria-label": t("Stop") }))
          : button(icon("bin"), () => post("deleteConversation", { id: task.id }), { class: "clip", title: t("Delete this task"), "aria-label": t("Delete this task") }),
      task.started ? el("div", { class: "progress-line" }, stepsBar(task.done || 0, task.steps || 0), since(task.started)) : null,
      task.prompt ? taskQuestion(task, open) : null);
  }

  /** How far the plan is. Without a plan there is nothing to measure. */
  function stepsBar(done, total) {
    if (!total) return el("span", { class: "grow" });
    const step = Math.min(done + 1, total);
    const label = done >= total ? t("All the steps done") : t("Step {0} of {1}", step, total);
    return el("span", { class: "steps-bar" }, el("span", { class: "track", role: "progressbar", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done) },
      el("span", { class: "fill", style: `width:${Math.round((100 * done) / total)}%` })), el("span", { "aria-hidden": "true" }, label));
  }

  /** What a task asks, to answer it from the list. A plan is read (and corrected) in the task. */
  function taskQuestion(task, open) {
    const p = task.prompt;
    const answer = (value) => post("answer", { id: p.id, value, text: "" });
    return el("div", { class: "prompt task-prompt", role: "group", "aria-label": p.title },
      el("div", { class: "title" }, p.title),
      p.reason ? el("p", { class: "muted" }, p.reason) : null,
      p.kind === "plan" ? null : promptDetail(p),
      p.warning ? el("p", { class: "warning" }, p.warning) : null,
      el("div", { class: "row" },
        p.kind === "plan" ? null : p.options.map((o, i) => button(o.label, () => answer(o.value), { class: i && p.kind === "permission" ? "secondary small" : "small" })),
        p.kind === "permission" ? null : button(p.kind === "plan" ? t("See the plan") : t("Write an answer"), open, { class: p.kind === "plan" ? "small" : "secondary small" })));
  }

  /** A part of a task, with its title. */
  const part = (name, title, className, ...body) => el("section", { class: `part ${className || ""}`, "aria-label": title },
    el("h3", {}, icon({ report: "check", plan: "document", work: "command", files: "edit" }[name]), el("span", { class: "grow" }, title), className === "working" ? pill("run", "dots", t("working")) : null), ...body);

  /** A task: what was asked, its plan, what it needs, what it is doing and the files it changed, each in its place. */
  function taskDetail(s) {
    const all = s.history;
    const start = all.reduce((found, e, i) => (e.role === "user" && e.mode === "agent" ? i : found), 0);
    const round = all.slice(start);
    const agent = round.find((e) => e.kind === "agent");
    if (!agent) return chatList(s); // it has not started
    const proposal = [...round].reverse().find((e) => e.kind === "proposal");
    const done = agent.plan.filter((step) => step.status === "done").length;
    const others = round.filter((e) => e !== agent && e !== proposal && e !== round[0]);
    const report = !agent.streaming && agent.report;
    const files = proposal ? keep("part files", [proposal, around(s, proposal), Boolean(report)], () => el("div", { "data-id": proposal.id }, part("files", t("Changed files ({0})", (proposal.live && s.proposal ? s.proposal.changes : proposal.files).length), "",
      proposal.summary && !report ? markdown(proposal.summary, proposal) : null, ...proposedFiles(s, proposal), proposalFoot(s, proposal)))) : null;
    const busy = s.busy && !agent.streaming && !(others.length && others[others.length - 1].streaming);
    return [
      start ? keep("earlier", [all.slice(0, start), s.busy, [...openClips], editing, openEarlier], () => el("details", { class: "earlier", open: openEarlier, ontoggle: (event) => (openEarlier = event.target.open) },
        el("summary", {}, t("Before ({0} messages)", start)), all.slice(0, start).map((e) => entry(s, e)))) : null,
      drawn(s, round[0]),
      report ? keep("part report", [agent.text, report, s.rates, agent.rating, agent.again], () => part("report", t("Summary"), "", ...reportOf(agent), agentFoot(agent))) : null,
      report ? files : null,
      agent.streaming ? keep("progress", [agent.plan, agent.time], () => el("div", { class: "progress-line" }, stepsBar(done, agent.plan.length), since(agent.time))) : null,
      s.prompt ? prompted(s) : null,
      agent.plan.length ? keep("part plan", agent.plan, () => part("plan", agent.plan.some((step) => step.status !== "pending") ? t("Plan ({0} of {1})", done, agent.plan.length) : t("Plan"), "", planList(agent))) : null,
      keep("part work", [{ ...agent, plan: 0, points: 0 }, s.rates], () => part("work", agent.streaming ? t("What it is doing") : t("What it did"), agent.streaming ? "working" : "",
        agentLog(agent), saidWhile(agent), liveCommand(agent), agent.text && !report ? markdown(agent.text, agent) : null, report ? null : agentFoot(agent))),
      report ? null : files,
      agent.points && agent.points.length ? keep("part points", [agent.points, Boolean(s.busy), goingBack], () => pointsOf(s, agent)) : null,
      ...others.map((e) => drawn(s, e)),
      busy ? keep("busy", s.busy, () => el("p", { class: "muted", role: "status" }, s.busy, " ", link(t("Cancel"), () => post("cancel")))) : null,
      s.resume ? keep("resume", 0, resumeCard) : null,
    ];
  }

  /** The moments of a task it can go back to, to do something else from there. */
  function pointsOf(s, e) {
    return el("details", { class: "points", open: Boolean(goingBack && goingBack.id === e.id) || outputs.get(`${e.id} points`), ontoggle: (event) => outputs.set(`${e.id} points`, event.target.open) },
      el("summary", {}, t("Go back to a step ({0})", e.points.length)),
      el("ol", {}, e.points.map((label, index) => {
        const chosen = goingBack && goingBack.id === e.id && goingBack.index === index;
        const text = chosen ? el("textarea", { id: "go-back", class: "comment", rows: "2", "aria-label": t("What to do from here"), placeholder: t("What should it do instead, from here?") }) : null;
        const go = () => {
          if (!text.value.trim()) {
            text.focus();
            return;
          }
          post("goBack", { id: e.id, index, text: text.value });
          chooseStep(null);
        };
        return el("li", {}, el("div", { class: "change-head" }, el("span", { class: "grow" }, label),
          chosen ? null : button(t("Go back here"), () => chooseStep({ id: e.id, index }), { class: "secondary small", disabled: Boolean(s.busy) })),
        chosen ? el("div", {}, text, el("div", { class: "row end" }, button(t("Cancel"), () => chooseStep(null), { class: "secondary small" }), button(t("Go on from here"), go, { class: "small" }))) : null);
      })));
  }

  function chooseStep(step) {
    goingBack = step;
    render();
    const box = step && document.getElementById("go-back");
    if (box) box.focus();
  }

  // --- Composer ----------------------------------------------------------------------------------
  // The box and its text area are made once: redrawing around them keeps the cursor, the undo history and any drag.
  const textarea = el("textarea", {
    id: "input",
    rows: 1,
    "aria-autocomplete": "list",
    "aria-controls": "mentions",
    oninput: (e) => {
      setDraft(e.target.value);
      findMention(e.target);
    },
    onkeydown: (e) => {
      if (mention && mention.items.length) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const n = mention.items.length;
          mention.index = (mention.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
          render();
          return;
        }
        if ((e.key === "Enter" || e.key === "Tab") && !e.isComposing) {
          e.preventDefault();
          chooseMention(mention.items[mention.index]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          mention = null;
          render();
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    },
    onblur: () => {
      // Let a click on a suggestion arrive first.
      setTimeout(() => {
        if (mention && document.activeElement && document.activeElement.id !== "input") {
          mention = null;
          render();
        }
      }, 150);
    },
  });
  textarea.value = draft;
  window.addEventListener("resize", () => {
    grow(textarea);
    fitQuick();
  });

  /** Changes the text being written, also on screen. */
  function setDraft(text) {
    draft = text;
    vscode.setState({ draft, contextOpen });
    if (textarea.value !== text) textarea.value = text;
    grow(textarea);
  }

  const box = el("div", {
    class: "box",
    ondragover: (e) => {
      e.preventDefault();
      box.classList.add("drop");
    },
    ondragleave: () => box.classList.remove("drop"),
    ondrop: (e) => {
      e.preventDefault();
      box.classList.remove("drop");
      const uris = droppedUris(e.dataTransfer);
      if (uris.length) post("dropFiles", { uris });
    },
  });
  const footer = el("footer", { class: "composer" });

  function composer(s) {
    const mode = s.modes.find((m) => m.id === s.mode) || s.modes[0];
    const refining = Boolean(s.proposal && s.proposal.changes.some((c) => c.status === "pending") && (CHANGE_MODES.includes(s.mode) || (s.tab === "agent" && !s.listing)));
    const suggesting = Boolean(mention && mention.items.length);
    textarea.placeholder = s.listens ? t("Tell it something while it works…") : refining ? t("Write another instruction to refine the proposal…") : s.tab === "agent" && !s.listing ? t("What else should it do in this task?") : mode.placeholder;
    textarea.setAttribute("aria-label", t("Message (@ adds files, folders, changes or errors; / is a command of the team)"));
    textarea.setAttribute("aria-expanded", String(suggesting));
    if (suggesting) textarea.setAttribute("aria-activedescendant", `mention-${mention.index}`);
    else textarea.removeAttribute("aria-activedescendant");

    const sends = s.mode !== "review";
    place(box, [
      sends ? keep("context line", [s.context.active, s.context.includeActive, s.context.files, s.failure, s.guide, s.explore, s.mode, s.tab, s.model, s.proposalMode, contextOpen], () => contextLine(s)) : null,
      sends && contextOpen ? keep("chips", [s.context.active, s.context.includeActive, s.context.files, s.related, s.failure, s.guide, s.explore, s.mode], () => contextChips(s)) : null,
      suggesting ? keep("mentions", [mention.items, mention.index], mentionList) : null,
      textarea,
      sends && contextOpen && s.tab !== "agent" ? keep("choices", [s.proposalMode, s.model, Boolean(s.busy)], () => el("div", { class: "row choices" }, acceptChoice(s), modelChoice(s))) : null,
      sends && (contextOpen || nearlyFull(s)) ? keep("meter", [s.context.size, s.related], () => sizeMeter(s) || el("span", { hidden: true })) : null,
      keep("bar", [s.modes, s.mode, s.tab, s.listing, s.proposalMode, s.model, Boolean(s.busy), s.listens, refining], () => bar(s, refining)),
    ]);
    place(footer, [
      s.error ? keep("error", s.error, () => el("p", { class: "error", role: "alert" }, s.error)) : null,
      keep("status", s.status, () => el("p", { class: "status", role: "status", "aria-live": "polite" }, s.status || "")),
      s.tab === "agent"
        ? s.mode === "agent" ? keep("agent settings", [s.agentPermissions, s.agentLevel, s.agentPlan, s.agentReview, s.agentTestFirst, s.agentHelpers, s.agentMixModels, s.agentModel, s.agentMaxTokens, s.model, s.agentEstimate, Boolean(s.busy), tuning], () => agentSettings(s)) : null
        : keep("quick", [s.modes, Boolean(s.context.active && s.context.active.conflicts), Boolean(s.context.active || s.context.files.length), Boolean(s.history.length), Boolean(s.busy), quickOpen], () => quickButtons(s)),
      box,
    ]);
    return footer;
  }

  const nearlyFull = ({ context: { size } }) => Boolean(size && size.files && size.chars / size.limit > 0.6);

  /** What goes with the message, and who answers and decides, in one line. Pressing it shows everything. */
  function contextLine(s) {
    const ctx = s.context;
    const active = ctx.active && ctx.includeActive ? ctx.active : null;
    const others = ctx.files.filter((f) => !f.other && !(active && f.path === active.path));
    const count = others.length + (active ? 1 : 0);
    const secret = others.some((f) => f.secret);
    const files = !count ? t("No file") : count > 1 ? t("{0} files", count) : active ? plain(active.path) + (active.selection ? ` :${active.selection}` : "") : plain(others[0].path);
    const project = (s.guide.exists && s.guide.include) || (s.explore.available && (s.explore.on || s.mode === "agent"));
    const chat = s.tab !== "agent";
    const toggle = () => {
      contextOpen = !contextOpen;
      vscode.setState({ draft, contextOpen });
      render();
      document.getElementById("context-line").focus();
    };
    return el("div", { class: "context-line" },
      el("button", { type: "button", id: "context-line", class: "context-toggle", onclick: toggle, "aria-expanded": contextOpen ? "true" : "false", title: t("What goes with your message, who decides on the changes and which model answers") },
        icon("clip"),
        el("span", { class: "label" }, project ? t("{0} + project", files) : files,
          s.failure && s.failure.include ? el("span", { class: "warning" }, ` · ${t("failed: {0}", s.failure.command)}`) : null,
          chat && CHANGE_MODES.includes(s.mode) ? el("span", { class: s.proposalMode === "auto" ? "warning" : "" }, ` · ${decides(s.proposalMode)}`) : null,
          chat && s.model.available && s.model.chosen === "fast" ? ` · ${t("fast model")}` : null), icon("down", contextOpen ? "caret up" : "caret")),
      secret ? el("span", { class: "warning", role: "img", title: t("May hold secrets: you will be asked before it is sent"), "aria-label": t("May hold secrets: you will be asked before it is sent") }, icon("lock")) : null,
      button(icon("plus"), () => post("pickFiles"), { class: "chip add", title: t("Add files (several at once)"), "aria-label": t("Add files (several at once)") }));
  }

  const decides = (mode) => ({ review: t("I decide"), auto: t("Apply at once"), diff: t("Only the diff") })[mode] || "";

  /** What goes with the message: the open file, the ones added, the related ones and the last failed command. */
  function contextChips(s) {
    const ctx = s.context;
    const chips = el("div", { class: "context" });
    if (ctx.active) {
      chips.append(el("button", {
        type: "button",
        class: `chip file active ${ctx.includeActive ? "on" : "off"}`,
        "aria-pressed": ctx.includeActive ? "true" : "false",
        "aria-label": t("Send the open file: {0}", ctx.active.path),
        title: ctx.includeActive ? t("The open file goes with your message (click to leave it out)") : t("The open file is left out (click to send it)"),
        onclick: () => post("includeActive", { value: !ctx.includeActive }),
      }, icon(ctx.includeActive ? "check" : "plus"), ctx.active.path.split("/").pop(), ctx.active.selection ? ` :${ctx.active.selection}` : ""));
    }
    for (const f of ctx.files) {
      if (ctx.active && ctx.includeActive && f.path === ctx.active.path) continue;
      const about = f.other ? t("In another repository than the open file: it is not sent") : f.secret ? t("May hold secrets: you will be asked before it is sent") : "";
      chips.append(el("span", { class: `chip file${f.secret ? " secret" : ""}${f.other ? " other" : ""}`, role: "group", "aria-label": about ? `${f.path}, ${about}` : f.path, title: about ? `${f.path} — ${about}` : f.path },
        f.path.split("/").pop(),
        button(icon("close"), () => post("removeFile", { path: f.path }), { class: "x", title: t("Remove {0}", f.path), "aria-label": t("Remove {0}", f.path) })));
    }
    if (ctx.active) {
      chips.append(el("button", {
        type: "button",
        class: `chip extra ${s.related ? "on" : "off"}`,
        "aria-pressed": s.related ? "true" : "false",
        title: s.related ? t("Also sends the files the code near the cursor uses (click to stop)") : t("Only the files above are sent (click to add the related ones)"),
        onclick: () => post("includeRelated", { value: !s.related }),
      }, icon(s.related ? "check" : "plus"), t("related files")));
    }
    if (s.explore.available && s.mode !== "agent") { // the agent always does
      const on = s.explore.on;
      chips.append(el("button", {
        type: "button",
        class: `chip extra ${on ? "on" : "off"}`,
        "aria-pressed": on ? "true" : "false",
        title: on
          ? t("Patogramer can search and read the project by itself, never files that may hold secrets (click to allow only what you send)")
          : t("Patogramer only sees what you send (click to let it search and read the project)"),
        onclick: () => post("explore", { value: !on }),
      }, icon(on ? "check" : "plus"), t("explore the project")));
    }
    if (s.guide.exists) {
      const on = s.guide.include;
      chips.append(el("button", {
        type: "button",
        class: `chip extra ${on ? "on" : "off"}`,
        "aria-pressed": on ? "true" : "false",
        title: on ? t("What Patogramer knows about the whole project goes with your message (guide of {0}; click to leave it out)", s.guide.updated) : t("The project guide is left out (click to send it)"),
        onclick: () => post("includeGuide", { value: !on }),
      }, icon(on ? "check" : "plus"), t("project guide")));
    }
    if (s.failure) {
      chips.append(el("button", {
        type: "button",
        class: `chip extra failure ${s.failure.include ? "on" : "off"}`,
        "aria-pressed": s.failure.include ? "true" : "false",
        title: s.failure.include ? t("The output of “{0}” goes with your message (click to leave it out)", s.failure.command) : t("Click to send the output of “{0}”", s.failure.command),
        onclick: () => post("includeTerminal", { value: !s.failure.include }),
      }, icon(s.failure.include ? "check" : "plus"), t("failed: {0}", s.failure.command.length > 28 ? s.failure.command.slice(0, 27) + "…" : s.failure.command)));
    }
    return chips;
  }

  /** What is asked for most, for the open file: a click, with or without something written. And the way to the agent. */
  function quickButtons(s) {
    const file = Boolean(s.context.active || s.context.files.length);
    const quick = (m) => {
      if (m.optional || draft.trim()) {
        post("quick", { mode: m.id, text: draft });
        setDraft("");
      } else {
        post("mode", { mode: m.id }); // it needs to know what is wrong
        textarea.focus();
      }
    };
    const all = file ? s.modes.filter((m) => m.quick) : [];
    const one = (m, className) => button([icon(m.id), m.label], () => {
      quickOpen = false;
      quick(m);
      render();
    }, { class: `${className} mode-${m.id}`, "data-quick": m.id, disabled: Boolean(s.busy) });
    return el("div", { class: "quick-place" },
      el("div", { class: "quick", role: "group", "aria-label": t("Quick actions") },
        s.context.active && s.context.active.conflicts ? button([icon("alert"), t("Resolve the conflicts")], () => post("resolveConflicts"), { class: "quick-button urgent s-warn", disabled: Boolean(s.busy), title: t("Proposes how to join both sides of every conflict of this file, and says what each one wanted") }) : null,
        all.map((m) => one(m, "quick-button")),
        button(icon("more", "dots"), () => {
          quickOpen = !quickOpen;
          render();
          document.querySelector(quickOpen ? ".quick-menu button:not([hidden])" : ".quick-more")?.focus();
        }, { class: "quick-button quick-more", hidden: true, title: t("More…"), "aria-label": t("More…"), "aria-expanded": quickOpen ? "true" : "false" }),
        el("span", { class: "grow" }),
        button([icon("agent"), t("Agent"), icon("next")], () => {
          post("toAgent", { text: draft });
          setDraft("");
        }, { class: "quick-button to-agent mode-agent", disabled: Boolean(s.busy), title: s.history.length ? t("The agent does what you have written, or what you have talked about here, and knows the whole chat") : t("The agent does the whole task on its own, in a copy of your project") })),
      quickOpen ? el("div", { class: "menu quick-menu pop", onkeydown: (e) => {
        if (e.key !== "Escape") return;
        quickOpen = false;
        render();
        document.querySelector(".quick-more").focus();
      } }, all.map((m) => one(m, "quick-item"))) : null);
  }

  /** The quick actions that do not fit in one line are behind a button. */
  let quickOpen = false;
  function fitQuick() {
    const row = document.querySelector(".quick");
    if (!row || !row.clientWidth) return;
    const all = [...row.querySelectorAll("[data-quick]")];
    const more = row.querySelector(".quick-more");
    const over = () => row.scrollWidth > row.clientWidth;
    for (const one of all) one.hidden = false;
    more.hidden = true;
    for (let i = all.length - 1; i >= 0 && over(); i--) {
      more.hidden = false;
      all[i].hidden = true;
    }
    const menu = document.querySelector(".quick-menu");
    if (menu) menu.hidden = more.hidden; // there is room for all of them now
    for (const item of document.querySelectorAll(".quick-menu [data-quick]")) item.hidden = !all.some((one) => one.hidden && one.dataset.quick === item.dataset.quick);
  }

  /** The details of how the agent works are open. */
  let tuning = false;

  /** How the agent works: who decides and how much it puts into the task, and the details for who wants them. */
  function agentSettings(s) {
    const usual = s.agentEstimate;
    return el("div", { class: "agent-settings", role: "group", "aria-label": t("How the agent works") },
      permissionChoice(s),
      levelChoice(s),
      button(icon("tune"), () => {
        tuning = !tuning;
        render();
      }, { class: `chip extra tune ${tuning ? "on" : "off"}`, title: t("Details: choose each thing yourself"), "aria-label": t("Details: choose each thing yourself"), "aria-expanded": String(tuning) }),
      usual ? el("span", { class: "hint usual", title: t("What your latest {0} tasks with this level took in this project. A larger one takes more.", usual.tasks) },
        t("usually {0}–{1} tokens, {2}", compact(usual.tokens[0]), compact(usual.tokens[1]), usual.time)) : null,
      tuning ? agentDetails(s) : null);
  }

  function levelChoice(s) {
    const levels = {
      quick: [t("Quick"), t("Quick: for small things. It starts at once, does not review itself, and uses few tokens")],
      balanced: [t("Balanced"), t("Balanced: for almost everything. It makes a plan, proves its fixes with a test and reviews itself")],
      thorough: [t("Thorough"), t("Thorough: for large or delicate tasks. The powerful model does everything and shares the work among helpers. It takes longer and uses many more tokens")],
      custom: [t("My way"), t("My way: what you have chosen in the details")],
    };
    return el("select", { "aria-label": t("How much the agent puts into the task"), title: levels[s.agentLevel][1], onchange: (e) => post("agentLevel", { value: e.target.value }) },
      Object.keys(levels).filter((id) => id !== "custom" || s.agentLevel === "custom").map((id) => el("option", { value: id, selected: id === s.agentLevel, title: levels[id][1] }, levels[id][0])));
  }

  function agentDetails(s) {
    const toggle = (on, label, title, change) => el("button", { type: "button", class: `chip extra ${on ? "on" : "off"}`, "aria-pressed": on ? "true" : "false", title, onclick: change }, icon(on ? "check" : "plus"), label);
    const limits = [...new Set([250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, s.agentMaxTokens])].sort((a, b) => a - b);
    return el("div", { class: "agent-details" },
      modelChoice(s, "agentModel", s.agentModel),
      s.agentPlan.available && s.agentPermissions === "ask" ? toggle(s.agentPlan.on, t("plan first"), s.agentPlan.on ? t("The agent shows you its plan and waits for your yes before it changes anything (click to let it start at once)") : t("The agent starts at once (click to see its plan first)"), () => post("agentPlan", { value: !s.agentPlan.on })) : null,
      toggle(s.agentReview, t("reviews itself"), s.agentReview ? t("Before it finishes, it reviews its own changes and fixes what it finds: it uses more tokens (click to skip it)") : t("It finishes without reviewing its changes (click to make it review them)"), () => post("setting", { name: "agentReview", value: !s.agentReview })),
      toggle(s.agentTestFirst, t("test first"), s.agentTestFirst ? t("It fixes a bug with a test that fails without the fix and passes with it (click to skip it)") : t("It fixes bugs without proving it with a test (click to make it prove them)"), () => post("setting", { name: "agentTestFirst", value: !s.agentTestFirst })),
      toggle(s.agentHelpers, t("helpers that write"), s.agentHelpers ? t("In large changes, several helpers may write at the same time: it uses more tokens (click to let only one write)") : t("Only one writes (click to share large changes among helpers)"), () => post("setting", { name: "agentHelpers", value: !s.agentHelpers })),
      s.model.available ? toggle(s.agentMixModels, t("each model its part"), s.agentMixModels ? t("The powerful model plans and reviews, the fast one searches and does what is simple, and the one you choose does the rest (click to use only that one)") : t("The model you choose does everything (click to let the powerful one plan and review, and the fast one search and do what is simple)"), () => post("setting", { name: "agentMixModels", value: !s.agentMixModels })) : null,
      el("select", { "aria-label": t("Tokens a task may use"), title: t("Tokens a task may use"), onchange: (e) => post("setting", { name: "agentMaxTokens", value: Number(e.target.value) }) },
        limits.map((n) => el("option", { value: String(n), selected: n === s.agentMaxTokens }, t("up to {0} tokens", compact(n))))));
  }

  /** The mode, who decides on its changes and the send button. */
  function bar(s, refining) {
    const choices = s.modes.filter((m) => !m.agent && (!m.quick || m.id === s.mode));
    const label = t("Mode");
    const select = s.tab === "agent" ? null : el("div", { class: "segments", role: "group", "aria-label": label },
      choices.map((m) => button([icon(m.id), el("span", {}, m.label)], () => {
        post("mode", { mode: m.id });
        textarea.focus();
      }, { class: `segment mode-${m.id}`, "aria-pressed": m.id === s.mode ? "true" : "false", "aria-label": m.label, title: m.label, disabled: Boolean(s.busy) })));
    const actions = el("div", { class: "bar" }, select, s.mode === "review" ? modelChoice(s) : null, el("span", { class: "grow" }));
    if (s.busy) actions.append(button(icon("stop"), () => post("cancel"), { class: "send stop", title: t("Cancel"), "aria-label": t("Cancel") }));
    if (s.listens) actions.append(button(icon("send"), send, { class: "send", title: `${t("Tell it")} (Enter)`, "aria-label": t("Tell it") }));
    else if (!s.busy) actions.append(button(icon("send"), send, { class: "send", title: `${refining ? t("Refine") : t("Send")} (Enter)`, "aria-label": refining ? t("Refine") : t("Send") }));
    return actions;
  }

  /** How much the message would send: characters, about how many tokens, and the limit. */
  function sizeMeter(s) {
    const size = s.context && s.context.size;
    if (!size || !size.files) return null;
    const number = new Intl.NumberFormat(s.language || "en");
    const share = size.chars / size.limit;
    const level = share > 1 ? "over" : share > 0.6 ? "high" : "ok";
    const text = share > 1
      ? t("Too much context: {0} of {1} characters. Remove a file.", number.format(size.chars), number.format(size.limit))
      : t("≈ {0} tokens · {1} of {2} characters", number.format(Math.ceil(size.chars / 4)), number.format(size.chars), number.format(size.limit));
    return el("div", { class: `meter ${level}`, title: s.related ? t("Related files are added when you send, if they fit.") : "" },
      el("span", {
        class: "track",
        role: "meter",
        "aria-label": t("Context size"),
        "aria-valuemin": 0,
        "aria-valuemax": size.limit,
        "aria-valuenow": Math.min(size.chars, size.limit),
        "aria-valuetext": text,
      }, el("span", { class: "fill", style: `width:${Math.min(100, Math.round(share * 100))}%` })),
      el("span", { class: "label" }, text));
  }

  /** The @ being typed just before the cursor, if any: asks the extension for files and symbols. */
  function findMention(box) {
    const before = box.value.slice(0, box.selectionStart);
    const slash = /^\/([a-z0-9-]*)$/i.exec(before);
    if (slash && state && state.pages.team) {
      if (!mention) post("commands"); // the team may have added some
      mention = { start: 0, query: slash[1], command: true, items: commandItems(slash[1]), index: 0 };
      render();
      return;
    }
    const match = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!match) {
      if (mention) {
        mention = null;
        render();
      }
      return;
    }
    const query = match[2];
    const start = before.length - query.length - 1;
    mention = { start, query, items: mention && mention.start === start ? mention.items : [], index: 0, seq: ++mentionSeq };
    post("mention", { query, seq: mention.seq });
  }

  /** The commands of the team that match what follows the "/". */
  const commandItems = (query) => state.commands.filter((c) => c.name.includes(query.toLowerCase()))
    .sort((a, b) => a.name.indexOf(query) - b.name.indexOf(query)).map((c) => ({ kind: "command", label: c.name, detail: c.hint }));

  function chooseMention(item) {
    if (!mention || !item) return;
    const text = textarea.value;
    const end = mention.start + 1 + mention.query.length;
    const insert = `${mention.command ? "/" : "@"}${item.label} `;
    setDraft(text.slice(0, mention.start) + insert + text.slice(end));
    const caret = mention.start + insert.length;
    mention = null;
    if (item.full) post("addMention", { full: item.full });
    render();
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
  }

  function mentionList() {
    if (!mention || !mention.items.length) return null;
    return el("ul", { id: "mentions", class: "mentions", role: "listbox", "aria-label": mention.command ? t("Commands of the team") : t("Files, folders, symbols and what a message can bring") },
      mention.items.map((item, i) => el("li", {
        id: `mention-${i}`,
        role: "option",
        class: i === mention.index ? "on" : "",
        "aria-selected": i === mention.index ? "true" : "false",
        onmousedown: (e) => {
          e.preventDefault();
          chooseMention(item);
        },
      },
      el("span", { class: `kind ${item.kind}`, "aria-hidden": "true" }, { special: "@", command: "/" }[item.kind] || icon({ file: "file", folder: "folder" }[item.kind] || "symbol")),
      el("span", { class: "name" }, item.label),
      el("span", { class: "where" }, item.detail))));
  }

  /** Files dragged from the explorer, an editor tab or the system (paths or URIs, one per line). */
  function droppedUris(data) {
    if (!data) return [];
    const resources = data.getData("ResourceURLs");
    if (resources) {
      try {
        return JSON.parse(resources).map(String);
      } catch (_) { /* not JSON */ }
    }
    const list = data.getData("application/vnd.code.uri-list") || data.getData("text/uri-list") || "";
    return list.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  }

  /** Who decides on the changes: you, block by block, or nobody (they are written at once). */
  function acceptChoice(s) {
    const titles = {
      review: t("The changes appear in the file in green, red and yellow, and you keep or discard each one"),
      auto: t("The changes are written into the files at once (Ctrl+Z undoes them). Sensitive files wait for you"),
      diff: t("The changes are only listed, to check their diff (setting devfactory.proposalMode)"),
    };
    const option = (value, label) => el("option", { value, selected: s.proposalMode === value, title: titles[value] }, label);
    return el("select", {
      class: "accept-choice",
      "aria-label": t("What to do with the changes"),
      title: titles[s.proposalMode],
      disabled: Boolean(s.busy),
      onchange: (e) => post("proposalMode", { value: e.target.value }),
    },
    option("review", decides("review")),
    option("auto", decides("auto")),
    s.proposalMode === "diff" ? option("diff", decides("diff")) : null);
  }

  /** Which model answers, if the server has two. */
  function modelChoice(s, setting = "model", chosen = s.model.chosen) {
    if (!s.model.available) return null;
    const names = s.connection.mode === "local" ? s.model.names : {}; // Palantir's are long identifiers
    const titles = {
      strong: [t("The powerful model: for difficult work. It takes longer"), names.strong],
      fast: [t("The fast model: for simple questions and changes"), names.fast],
    };
    const title = (id) => titles[id].filter(Boolean).join(" · ");
    return el("select", { class: "model-choice", "aria-label": t("Model that answers"), title: title(chosen), onchange: (e) => post("setting", { name: setting, value: e.target.value }) },
      el("option", { value: "strong", selected: chosen !== "fast", title: title("strong") }, t("Powerful")),
      el("option", { value: "fast", selected: chosen === "fast", title: title("fast") }, t("Fast")));
  }

  /** Whether the agent asks before each thing, or works on its own. */
  function permissionChoice(s) {
    const titles = {
      ask: t("It asks you before each change, command and external tool, and you decide on the result"),
      auto: t("It never asks. It works in a separate copy, refuses risky commands and writes the result if the check passes"),
    };
    return el("select", {
      class: `accept-choice ${s.agentPermissions === "auto" ? "unattended" : ""}`,
      "aria-label": t("Permissions of the agent"),
      title: titles[s.agentPermissions],
      disabled: Boolean(s.busy),
      onchange: (e) => {
        const value = e.target.value;
        e.target.value = s.agentPermissions; // until the extension says it has changed: it may ask first
        post("agentPermissions", { value });
      },
    },
    el("option", { value: "ask", selected: s.agentPermissions === "ask", title: titles.ask }, t("Ask permission")),
    el("option", { value: "auto", selected: s.agentPermissions === "auto", title: titles.auto }, t("Without asking")));
  }

  // --- The other pages -----------------------------------------------------------------------------
  const pageBox = el("main", { class: "page" });
  function page(s) {
    const p = s.page;
    const title = p.id === "suggestions" ? t("Suggestions while typing") : p.id === "team" ? t("Rules and commands of the team") : p.id === "summary" ? t("Summary of the week") : p.id === "status" ? t("How the server is doing") : p.id === "diagnosis" ? t("Check the connection") : p.id === "connection" ? t("Connection and model") : p.everybody ? t("Token usage of the team") : t("My token usage");
    place(pageBox, [
      keep("page head", [p.id, title], () => el("div", { class: "row page-head" },
        button(icon("back"), () => {
          writing = null;
          post("page", { page: "" });
        }, { class: "icon", title: t("Back"), "aria-label": t("Back") }), el("h2", {}, title))),
      s.connection.demo && !["suggestions", "status", "diagnosis", "connection"].includes(p.id) ? keep("page demo", p.id, () => el("p", { class: "hint" }, p.id !== "team" ? t("Demo mode: these people and numbers are invented.") : t("Demo mode: what you add here is forgotten when you close the editor."))) : null,
      p.error ? keep("page error", p.error, () => el("p", { class: "error", role: "alert" }, p.error)) : null,
      ...(p.id === "suggestions" ? suggestionsPage(s) : p.id === "team" ? teamPage(s, p) : p.id === "summary" ? summaryPage(s, p) : p.id === "status" ? statusPage(s, p) : p.id === "diagnosis" ? diagnosisPage(p) : p.id === "connection" ? connectionPage(s, p) : usagePage(s, p)),
      p.loading ? keep("page loading", 0, () => el("p", { class: "muted", role: "status" }, t("Loading…"))) : null,
    ]);
    return pageBox;
  }

  /** The code in grey and the next edit: what is on, where, and how it goes. */
  function suggestionsPage(s) {
    const { on, next, nextAvailable, context, pausedUntil, language, off, week } = s.typing;
    const choice = (checked, name, label, hint, disabled) => el("div", { class: "choice" },
      el("label", { class: "check" }, el("input", { type: "checkbox", checked, disabled, onchange: (e) => post("setting", { name, value: e.target.checked }) }), label),
      el("p", { class: "hint" }, hint));
    const rate = (accepted, shown) => (shown ? t("{0} of {1} accepted ({2}%)", numbers(accepted), numbers(shown), Math.min(100, Math.round((100 * accepted) / shown))) : t("none yet"));
    const here = language && !off.includes(language);
    return [
      keep("typing choices", [on, next, nextAvailable, context], () => el("section", {},
        choice(on, "completions", t("Suggest code in grey while I type"), t("Tab accepts it and Esc takes it away. It asks the model very often, so it uses many more tokens.")),
        nextAvailable ? choice(next, "nextEdits", t("Suggest the next edit"), t("When you change something, it shows where else in the file it should change. Tab goes there, and Tab again accepts it."), !on) : null,
        choice(context, "completionsContext", t("Look at other files too"), t("It also sends pieces of the files yours uses or that are open, and your latest edits, so it uses the names that exist. Never files that may hold secrets."), !on))),
      on ? keep("typing where", [pausedUntil, language, off], () => el("section", {},
        el("h4", {}, t("When and where")),
        pausedUntil ? el("p", {}, t("Paused until {0}.", time(pausedUntil))) : null,
        el("div", { class: "row" },
          pausedUntil ? button(t("Resume now"), () => post("pauseSuggestions", { value: false }), { class: "small" }) : button(t("Pause for an hour"), () => post("pauseSuggestions", { value: true }), { class: "secondary small" }),
          here ? button(t("Not in {0}", language), () => post("suggestIn", { language, value: false }), { class: "secondary small" }) : null),
        off.length ? el("ul", { class: "off-languages" }, off.map((id) => el("li", {}, t("Off in {0}", id), " ", link(t("Turn on"), () => post("suggestIn", { language: id, value: true }))))) : null)) : null,
      keep("typing week", week, () => el("section", {},
        el("h4", {}, t("Your last 7 days")),
        el("p", {}, t("Code in grey"), ": ", el("strong", {}, rate(week.accepted, week.shown))),
        nextAvailable ? el("p", {}, t("Next edits"), ": ", el("strong", {}, rate(week.nextAccepted, week.nextShown))) : null,
        week.tokens ? el("p", {}, tokensOf(week.tokens)) : null,
        el("p", { class: "hint" }, t("Only you see this: it is counted on this computer. If you accept few, turn it off or pause it, and save tokens.")))),
    ];
  }

  function teamPage(s, p) {
    const section = (kind, title, hint, add) => {
      const items = p.items.filter((i) => i.kind === kind);
      return keep(`team ${kind}`, [items, s.modes], () => el("section", {},
        el("h4", {}, title),
        el("p", { class: "hint" }, hint),
        items.length ? el("ul", { class: "findings" }, items.map((i) => el("li", {},
          el("div", { class: "change-head" },
            el("strong", {}, kind === "command" ? `/${i.name}` : i.name),
            i.mode ? el("span", { class: "badge" }, modeName(s, i.mode)) : null,
            i.project ? el("span", { class: "badge", title: t("Only for this project") }, i.project) : null,
            el("span", { class: "grow" }),
            i.editable ? button(icon("edit"), () => write({ ...i, here: Boolean(i.project), isNew: false }), { class: "clip", title: t("Change {0}", i.name), "aria-label": t("Change {0}", i.name) }) : null,
            i.editable ? button(icon("bin"), () => post("deleteTeam", { kind, name: i.name }), { class: "clip", title: t("Delete {0}", i.name), "aria-label": t("Delete {0}", i.name) }) : null),
          el("div", { class: "message pre" }, i.text),
          el("div", { class: "muted small-text" }, i.author)))) : null,
        button(add, () => write({ kind, name: "", text: "", mode: "agent", here: false, isNew: true }), { class: "secondary small" })));
    };
    if (writing) return [keep("team form", [writing, p.project, s.modes], () => teamForm(s, p))];
    return [
      section("rule", t("Rules"), t("Every answer follows them, for everybody. For example: “errors are always logged with our logger”."), t("Add a rule")),
      section("command", t("Commands"), t("Messages you use often. Write / in the message box to use one."), t("Add a command")),
    ];
  }

  function write(item) {
    writing = item;
    render();
    const first = pageBox.querySelector(item && item.isNew ? "input" : "textarea");
    if (first) first.focus();
  }

  const modeName = (s, id) => (s.modes.find((m) => m.id === id) || { label: { guide: t("Project guide"), commit: t("Commit"), pr: t("Pull request"), complete: t("Suggestions while typing") }[id] || id }).label;

  /** A rule or a command being written. It is not drawn again while it is, so nothing typed is lost. */
  function teamForm(s, p) {
    const item = writing;
    const command = item.kind === "command";
    const name = el("input", { type: "text", value: item.name, maxlength: "40", disabled: !item.isNew, placeholder: command ? t("new-endpoint") : t("error-handling") });
    const text = el("textarea", { class: "comment", rows: "6", maxlength: "8000", placeholder: command ? t("Add an endpoint for {input}, with its validation and its tests.") : t("What everybody's code should do, in a few words.") });
    text.value = item.text;
    const mode = command ? el("select", {}, s.modes.filter((m) => m.id !== "review").map((m) => el("option", { value: m.id, selected: m.id === item.mode }, m.label))) : null;
    const project = item.project || p.project;
    const here = el("input", { type: "checkbox", checked: item.here, disabled: !project });
    return el("form", {
      class: "team-form",
      onsubmit: (e) => {
        e.preventDefault();
        post("saveTeam", { kind: item.kind, name: name.value, text: text.value, mode: mode ? mode.value : "", here: here.checked, isNew: item.isNew });
      },
    },
    el("label", {}, t("Name"), name),
    mode ? el("label", {}, t("Mode"), mode) : null,
    el("label", {}, command ? t("Message") : t("Rule"), text),
    command ? el("p", { class: "hint" }, t("{input} is replaced by what is written after the command's name.")) : null,
    el("label", { class: "check" }, here, project ? t("Only for the project {0}", project) : t("Only for the project that is open")),
    el("div", { class: "row" }, el("button", { type: "submit" }, t("Save for the team")), button(t("Cancel"), () => write(null), { class: "secondary" })));
  }

  function usagePage(s, p) {
    const ask = (change) => post("usage", { from: p.from, to: p.to, everybody: p.everybody, ...change });
    const date = (name, label) => el("label", {}, label, el("input", { type: "date", value: p[name], onchange: (e) => e.target.value && ask({ [name]: e.target.value }) }));
    const report = p.report;
    return [
      keep("usage filters", [p.from, p.to, p.manager, p.everybody], () => el("div", { class: "row filters" },
        date("from", t("From")), date("to", t("To")),
        p.manager ? el("label", {}, t("Whose"), el("select", { onchange: (e) => ask({ everybody: e.target.value === "all" }) },
          el("option", { value: "all", selected: p.everybody }, t("Everybody's")), el("option", { value: "own", selected: !p.everybody }, t("Mine")))) : null)),
      report && report.allowance ? keep("usage allowance", report.allowance, () => allowanceBar(report.allowance)) : null,
      report && p.limits && report.users ? keep("usage limits", [report.limit, report.limits], () => limitForm("", t("Limit of each person in a month"), report.limit, t("Whoever reaches it cannot use Patogramer until the first of the next month. You can give each person another one, below."))) : null,
      report ? keep("usage report", [report, s.modes, p.limits], () => el("div", {},
        el("p", { class: "total" }, el("strong", {}, tokensOf(report.tokens) || t("{0} tokens", 0)), " · ", messages(report.messages)),
        report.kinds.length ? kindBars(s, report) : el("p", { class: "muted" }, t("Nothing was used in these days.")),
        report.ratings ? ratingBars(s, report.ratings) : null,
        report.users && report.users.length ? el("section", {},
          el("div", { class: "row" }, el("h4", {}, t("Each person ({0})", report.users.length)), el("span", { class: "grow" }), button(t("Save as CSV"), () => post("saveUsage"), { class: "secondary small" })),
          el("ul", { class: "findings" }, report.users.map((u) => el("li", {}, el("details", {},
            el("summary", {}, el("span", { class: "person" }, el("strong", { title: u.user }, u.user), el("span", { class: "counts" }, tokensOf(u.tokens) || t("{0} tokens", 0))),
              el("div", { class: "muted small-text" }, [u.kinds.length ? t("Mostly {0} ({1})", modeName(s, u.kinds[0].kind), share(u.kinds[0].tokens, u.tokens)) : "", messages(u.messages), t("last on {0}", u.last)].filter(Boolean).join(" · "))),
            kindBars(s, u), p.limits ? personLimit(report, u.user) : null)))),
          p.limits ? otherLimits(report) : null) : null)) : null,
    ];
  }

  /** The week at a glance, for the managers: what was used, what fails and who is about to run out. */
  function summaryPage(s, p) {
    const week = p.week;
    const go = (weeks, label, sign, disabled) => button(sign, () => post("week", { weeks }), { class: "icon", title: label, "aria-label": label, disabled });
    const day = (text) => new Intl.DateTimeFormat(s.language || "en", { day: "numeric", month: "long" }).format(new Date(`${text}T00:00:00`));
    const figure = (now, before, label) => el("li", {}, el("strong", {}, compact(now)), el("span", {}, label), el("span", { class: "muted small-text" }, before ? trend(now, before) : t("nothing the week before")));
    return [
      week ? keep("summary week", [p.weeksAgo, week.from, week.to], () => el("div", { class: "row week" },
        go(p.weeksAgo + 1, t("The week before"), icon("back")), el("strong", {}, t("{0} to {1}", day(week.from), day(week.to))), go(p.weeksAgo - 1, t("The week after"), icon("next"), p.weeksAgo === 0))) : null,
      week ? keep("summary", [week, s.modes], () => el("div", {},
        el("ul", { class: "figures" },
          figure(week.tokens, week.before.tokens, t("tokens")), figure(week.messages, week.before.messages, t("messages")), figure(week.people, week.before.people, t("people"))),
        el("section", {}, el("h4", {}, t("Near their limit of this month")), week.near.length
          ? el("ul", { class: "near" }, week.near.map((n) => el("li", {}, el("strong", {}, n.user), allowanceBar(n))))
          : el("p", { class: "muted" }, t("Nobody is near it."))),
        ratingBars(s, week.ratings),
        el("section", {}, el("h4", {}, t("What it was used for")), week.kinds.length ? kindBars(s, week) : el("p", { class: "muted" }, t("Nothing was used in these days."))),
        button(t("See each person"), () => post("page", { page: "usage" }), { class: "secondary small" }))) : null,
    ];
  }

  /** How the server is doing since it started, for the managers: what fails, what is slow and who waits. */
  function statusPage(s, p) {
    const r = p.report;
    if (!r) return [];
    const figure = (value, label, hint) => el("li", { title: hint }, el("strong", {}, value), el("span", {}, label));
    const all = r.kinds.reduce((sum, k) => ({ ok: sum.ok + k.ok, failed: sum.failed + k.failed }), { ok: 0, failed: 0 });
    const seconds = (n) => (n >= 100 ? t("{0} min", numbers(n / 60, { maximumFractionDigits: 1 })) : t("{0} s", numbers(n, { maximumFractionDigits: n < 10 ? 1 : 0 })));
    const most = Math.max(1, ...r.hours.map((h) => h.ok + h.failed));
    const slowest = Math.max(0.001, ...r.kinds.map((k) => k.seconds));
    const hour = (iso) => new Date(iso).toLocaleTimeString(s.language || "en", { hour: "2-digit", minute: "2-digit" });
    const failed = (k) => (k.failed ? el("span", { class: "error" }, ` · ${t("{0} failed", numbers(k.failed))}`) : null);
    const requests = (k) => t("{0} request(s)", numbers(k.ok + k.failed));
    const what = (h) => `${hour(h.hour)}: ${requests(h)}${h.failed ? `, ${t("{0} failed", numbers(h.failed))}` : ""}`;
    return [keep("status", [r, s.modes], () => el("div", {},
      el("div", { class: "row" }, el("span", { class: "muted grow" }, t("Since {0}, when the server started.", new Date(r.since).toLocaleString(s.language || "en", { dateStyle: "medium", timeStyle: "short" }))),
        button(t("Read again"), () => post("page", { page: "status" }), { class: "secondary small" })),
      s.connection.demo ? el("p", { class: "hint" }, t("Demo mode: these numbers are invented.")) : null,
      el("ul", { class: "figures four" },
        figure(numbers(r.running), t("answering now")), figure(numbers(r.waiting), t("waiting their turn"), t("If there are often some, the server takes fewer requests at once than people need")),
        figure(numbers(r.jobs), t("full tasks waiting")), figure(share(all.failed, all.ok + all.failed), t("of the requests fail"))),
      el("section", {}, el("h4", {}, t("Requests of the last 24 hours")),
        el("div", { class: "hours", role: "list" }, r.hours.map((h) => el("span", { class: "hour", role: "listitem", title: what(h), "aria-label": what(h) },
          el("i", { class: "bad", style: `height:${(100 * h.failed) / most}%` }), el("i", { class: "good", style: `height:${(100 * h.ok) / most}%` })))),
        el("div", { class: "row axis", "aria-hidden": "true" }, el("span", {}, r.hours.length ? hour(r.hours[0].hour) : ""), el("span", { class: "grow" }), el("span", {}, t("now"))),
        el("div", { class: "row legend" }, el("span", { class: "good" }, t("well")), el("span", { class: "bad" }, t("failed")), el("span", { class: "grow" }), el("span", { class: "muted" }, t("at most {0} in an hour", numbers(most))))),
      el("section", {}, el("h4", {}, t("How long each thing takes")), r.kinds.length ? el("ul", { class: "kinds" }, r.kinds.map((k) => el("li", { class: `mode-${k.kind}` },
        el("span", { class: "label" }, modeName(s, k.kind)),
        el("span", { class: "track", "aria-hidden": "true" }, el("span", { class: "fill", style: `width:${Math.round((100 * k.seconds) / slowest)}%` })),
        el("span", { class: "counts", title: t("On average; {0} of them, waiting", seconds(k.waited)) }, `${seconds(k.seconds)} · ${numbers(k.ok + k.failed)}`, failed(k))))) : el("p", { class: "muted" }, t("Nobody has asked for anything yet."))),
      el("section", {}, el("h4", {}, t("The models")), r.models.length ? el("ul", { class: "findings" }, r.models.map((m) => el("li", {},
        el("strong", { class: "pre" }, m.model), el("div", { class: "muted small-text" }, `${requests(m)} · ${seconds(m.seconds)}`, failed(m)),
        m.reserve ? el("div", { class: "warning small-text" }, t("The reserve model answered {0} time(s) in its place.", numbers(m.reserve))) : null))) : el("p", { class: "muted" }, t("They have not been used yet."))),
      el("p", { class: "hint" }, t("Counted by kind of work, without names, questions or code."))))];
  }

  /** The connection step by step: what works, what does not and how to fix it. */
  function diagnosisPage(p) {
    const signs = { ok: ["check", t("well")], fail: ["close", t("failed")], warn: ["alert", t("careful")], skip: ["minus", t("not tried")], running: ["", t("checking")] };
    const running = p.steps.some((step) => step.state === "running");
    return [keep("diagnosis", p.steps, () => el("div", {},
      el("ol", { class: "checks diagnosis", "aria-live": "polite" }, p.steps.map((step) => el("li", { class: step.state },
        el("span", { class: "mark", role: "img", "aria-label": signs[step.state][1] }, step.state === "running" ? dots() : icon(signs[step.state][0])),
        el("div", {}, el("strong", {}, step.title), step.detail ? el("div", { class: "muted pre" }, step.detail) : null, step.fix ? el("p", {}, step.fix) : null)))),
      el("div", { class: "row" }, button(t("Check again"), () => post("diagnose"), { class: "small", disabled: running }),
        button(t("Connection and model"), () => post("page", { page: "connection" }), { class: "secondary small" }),
        button(t("Copy"), () => navigator.clipboard.writeText(p.steps.map((step) => [`${step.title}: ${signs[step.state][1]}`, step.detail, step.fix].filter(Boolean).join("\n   ")).join("\n")), { class: "secondary small", disabled: running, title: t("To send it to whoever takes care of the server") })),
      el("p", { class: "hint" }, t("The last step asks the model for one word, so it uses a few tokens."))))];
  }

  /** Where the usual model servers listen. */
  const MODEL_SERVERS = [["Ollama", "http://127.0.0.1:11434/v1"], ["vLLM", "http://127.0.0.1:8000/v1"], ["LM Studio", "http://127.0.0.1:1234/v1"]];

  /** The two addresses: that of the server and, if it is of this computer, that of its model. */
  function connectionPage(s, p) {
    const c = s.connection;
    const sends = (action) => (e) => {
      e.preventDefault();
      action();
    };
    const [dot, how] = c.demo ? ["demo", t("Demo mode: no server or model. The answers and changes are examples.")]
      : isOff(c) ? ["off", c.lost ? t("The server does not answer. Trying again…") : c.error ? t("Not connected: {0}", c.error) : t("Not connected to {0}", c.server)]
      : badModel(c) ? ["warn", badModel(c)] : c.user ? ["on", t("Connected to {0}", c.server)] : ["warn", t("Not connected or not signed in")];
    const model = p.model;
    const at = p.found || model;
    return [
      keep("connection state", [dot, how], () => el("p", { class: `connection-state s-${{ on: "ok", off: "bad" }[dot] || "warn"}`, role: "status" }, el("span", { class: `dot ${dot}` }), el("span", {}, how))),
      keep("connection server", [p.server, isOff(c)], () => {
        const save = el("button", { type: "submit", class: isOff(c) ? "small" : "secondary small" }, t("Save and connect"));
        const input = el("input", { type: "url", value: p.server, required: true, spellcheck: "false", oninput: () => save.classList.toggle("secondary", !isOff(c) && input.value === p.server) });
        return el("form", { onsubmit: sends(() => post("server", { url: input.value })) },
          el("h4", {}, t("Patogramer server")), el("label", {}, t("Address"), input),
          el("p", { class: "hint" }, t("https:// for a server of your company; http:// only for this computer.")),
          el("div", { class: "row" }, save, button(t("Check the connection"), () => post("diagnose"), { class: "secondary small" })));
      }),
      model ? keep("connection model", [at.url, at.models, model.url, model.strong, model.fast], () => {
        const url = el("input", { type: "url", value: at.url, required: true, spellcheck: "false", oninput: () => { use.disabled = url.value !== at.url; } });
        const mine = at.url === model.url;
        const names = [...new Set([...(mine && model.strong ? [model.strong] : []), ...(mine && model.fast ? [model.fast] : []), ...at.models])];
        const options = (chosen) => names.map((name) => el("option", { value: name, selected: name === chosen }, name));
        const strong = el("select", {}, options(model.strong));
        const fast = el("select", {}, el("option", { value: "" }, t("The same one")), options(mine ? model.fast : ""));
        const use = el("button", { type: "submit", class: "small", disabled: !names.length }, t("Use this model"));
        return el("section", {}, el("h4", {}, t("The model")),
          el("form", { onsubmit: sends(() => post("findModels", { url: url.value })) },
            el("label", {}, t("Address of the model server"), url),
            el("div", { class: "row" }, MODEL_SERVERS.map(([name, address]) => button(name, () => post("findModels", { url: address }), { class: "secondary small", title: address })),
              el("button", { type: "submit", class: names.length ? "secondary small" : "small" }, t("Look for models")))),
          names.length ? el("form", { onsubmit: sends(() => post("saveModel", { url: at.url, strong: strong.value, fast: fast.value })) },
            el("label", {}, t("Model"), strong),
            el("label", {}, t("Fast model, for simple things"), fast),
            use) : el("p", { class: "hint" }, t("There are no models there yet: look for them, or download one in the model server.")));
      }) : c.connected && !p.loading && !p.choosesModel ? keep("connection model", 0, () => el("p", { class: "hint" }, c.demo ? t("To choose a model, leave demo mode and connect to a server of this computer.") : t("Whoever takes care of this server chooses its model."))) : null,
      model && model.context ? keep("connection context", [model.context, model.max_output_tokens], () => el("p", { class: "hint" }, t("This model takes {0} tokens at a time. Its answers have up to {1}.", numbers(model.context), numbers(model.max_output_tokens)))) : null,
      p.saved ? keep("connection saved", 0, () => el("p", { class: "with-icon s-ok", role: "status" }, icon("check"), t("Saved. The first answer may take a few minutes, while the model loads."))) : null,
    ];
  }

  /** "+20 %" from one week to the next. */
  function trend(now, before) {
    const change = (now - before) / before;
    return t("{0} from the week before", numbers(change, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 }));
  }

  /** What is used of this month's limit. */
  function allowanceBar({ tokens, used }) {
    const part = Math.min(1, used / tokens);
    return el("section", { class: "allowance" }, el("p", {}, t("This month: {0} of {1} tokens", numbers(used), numbers(tokens))),
      el("span", { class: `track ${part >= 1 ? "over" : part >= 0.8 ? "high" : ""}`, role: "meter", "aria-label": t("Used of this month's limit"), "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(100 * part)) }, el("span", { class: "fill", style: `width:${Math.round(100 * part)}%` })));
  }

  /** Those who have a limit of their own. */
  const ownLimit = (report, user) => (report.limits || []).find((l) => l.user.toLowerCase() === user.toLowerCase());

  function personLimit(report, user) {
    const own = ownLimit(report, user);
    return el("div", {}, own && own.tokens ? allowanceBar(own) : null,
      limitForm(user, t("Their limit in a month"), own ? own.tokens : null, own ? (own.tokens ? "" : t("0: no limit for this person.")) : report.limit ? t("Now they have everybody's. Write 0 for no limit.") : t("Now they have no limit.")));
  }

  /** The people with a limit who used nothing in these days, and a way to limit anybody. */
  function otherLimits(report) {
    const others = (report.limits || []).filter((l) => !report.users.some((u) => u.user.toLowerCase() === l.user.toLowerCase()));
    const name = el("input", { type: "email", placeholder: "ana@example.com", "aria-label": t("E-mail address") });
    const tokens = el("input", { type: "number", min: "0", step: "1000", "aria-label": t("Tokens a month") });
    return el("details", { class: "others" }, el("summary", {}, t("Limit somebody who is not in the list")),
      others.map((l) => el("div", {}, el("strong", {}, l.user), limitForm(l.user, t("Their limit in a month"), l.tokens, ""))),
      el("form", { class: "row limit", onsubmit: (e) => {
        e.preventDefault();
        if (name.value.trim() && tokens.value) post("setLimit", { user: name.value.trim(), tokens: Number(tokens.value) });
      } }, name, tokens, el("button", { type: "submit", class: "small" }, t("Save"))));
  }

  function limitForm(user, label, value, hint) {
    const input = el("input", { type: "number", min: "0", step: "1000", value: value === null || value === undefined ? "" : String(value), placeholder: t("No limit") });
    return el("form", { class: "limit", onsubmit: (e) => {
      e.preventDefault();
      post("setLimit", { user, tokens: input.value === "" ? null : Number(input.value) });
    } }, el("label", {}, label, el("span", { class: "row" }, input, el("button", { type: "submit", class: "small" }, t("Save")))),
    hint ? el("p", { class: "hint" }, hint) : null);
  }

  const messages = (count) => t("{0} message(s)", numbers(count));
  const share = (part, whole) => numbers(whole ? part / whole : 0, { style: "percent" });

  /** What the tokens were used for: a bar per kind of work. */
  const kindBars = (s, usage) => el("ul", { class: "kinds" }, usage.kinds.map((k) => el("li", { class: `mode-${k.kind}` },
    el("span", { class: "label" }, modeName(s, k.kind)),
    el("span", { class: "track", "aria-hidden": "true" }, el("span", { class: "fill", style: `width:${usage.tokens ? Math.round((100 * k.tokens) / usage.tokens) : 0}%` })),
    el("span", { class: "counts", title: messages(k.messages) }, `${share(k.tokens, usage.tokens)} · ${tokensOf(k.tokens) || t("{0} tokens", 0)}`))));

  /** How the answers were rated, the kinds of work with the most bad ones first. */
  const ratingBars = (s, ratings) => el("section", {}, el("h4", {}, t("What people think of the answers")),
    ratings.length ? el("ul", { class: "kinds ratings" }, ratings.map((r) => el("li", { class: `mode-${r.kind}` },
      el("span", { class: "label" }, modeName(s, r.kind)),
      el("span", { class: "track", "aria-hidden": "true" }, el("span", { class: "fill", style: `width:${Math.round((100 * r.good) / (r.good + r.bad))}%` })),
      el("span", { class: "counts" }, t("{0} good · {1} bad", numbers(r.good), numbers(r.bad)))))) : el("p", { class: "muted" }, t("Nobody has rated any in these days.")),
    el("p", { class: "hint" }, t("Counted by kind of work, without names, questions or code.")));

  function grow(box) {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  }

  function send() {
    if (!state || (state.busy && !state.listens)) return;
    post(state.listens ? "tell" : "send", { text: textarea.value });
    setDraft("");
  }

  /** The empty chat already offers to fix what failed. */
  const welcomes = (s) => s.tab === "chat" && !s.history.length && !s.firstSteps;

  function render() {
    if (!state) {
      app.replaceChildren(el("p", { class: "status" }, t("Loading…")));
      return;
    }
    const first = !chatBox.isConnected;
    const atBottom = first || chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 40;
    shown = new Set();
    place(app, [
      keep("connection", state.connection, () => connection(state) || el("span", { hidden: true })),
      state.update ? keep("update", state.update, () => updateNotice(state.update)) : null,
      keep("tabs", [state.tab, Boolean(state.page), state.agentTasks.map((task) => task.state), state.connection, menuOpen], () => tabs(state)),
      menuOpen ? keep("menu", [state.pages, state.connection, state.completions, state.check, state.thread, Boolean(state.history.length), menuMore], () => menu(state)) : null,
      state.page || state.listing ? null : keep("thread", [state.thread, state.tab, Boolean(state.history.length), Boolean(state.busy)], () => threadBar(state)),
      state.elsewhere.length ? keep("elsewhere", state.elsewhere, () => elsewhere(state)) : null,
      ...(state.page ? [page(state)] : [
        chat(state),
        state.failure && state.failure.help && !state.busy && !welcomes(state) ? keep("failure help", state.failure.command, () => failureHelp(state)) : null,
        state.lesson && !state.failure?.help && !state.busy ? keep("lesson", state.lesson, () => lessonOffer(state.lesson)) : null,
        composer(state)]),
    ]);
    for (const name of [...pieces.keys()]) {
      if (!shown.has(name)) pieces.delete(name);
    }
    if (first) grow(textarea);
    fitQuick();
    if (focusTab === state.tab) {
      focusTab = "";
      document.getElementById(`tab-${state.tab}`).focus();
    }

    for (const output of chatBox.querySelectorAll(".live .output, .check .output")) {
      if (output.closest("details") === null) output.scrollTop = output.scrollHeight;
    }
    const count = state.history.length + (state.busy ? 1 : 0) + (state.prompt ? 1 : 0) + (state.resume ? 1 : 0);
    const where = `${state.tab} ${state.listing}`;
    if (state.listing) {
      if (where !== lastPlace) chatBox.scrollTop = 0;
    } else if (atBottom || count !== lastCount || where !== lastPlace) {
      chatBox.scrollTop = chatBox.scrollHeight;
    }
    lastCount = count;
    lastPlace = where;
    if (state.focus) {
      const target = chatBox.querySelector(`[data-id="${CSS.escape(state.focus)}"]`);
      state.focus = undefined; // once: not again when only the panel redraws
      if (target) {
        target.scrollIntoView({ block: "center" });
        target.classList.add("flash");
        target.addEventListener("animationend", () => target.classList.remove("flash"), { once: true });
      }
    }
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type === "i18n") {
      bundle = message.bundle || {};
      document.documentElement.lang = message.language || "en";
      render();
    } else if (message.type === "mentions") {
      if (mention && message.seq === mention.seq) {
        mention.items = message.items || [];
        mention.index = 0;
        render();
      }
    } else if (message.type === "teamSaved") {
      writing = null;
      render();
    } else if (message.type === "state") {
      const { history = null, ...parts } = message.state;
      const before = state || { history: [] };
      state = { ...before, ...parts, history: history ? [...before.history.slice(0, message.from || 0), ...history] : before.history };
      for (const name of message.gone || []) delete state[name];
      // Not when another conversation opens: only when this one grows.
      arriving = before.history.length ? before.history[0].id === state.history[0]?.id : Boolean(before.tab) && state.history.length < 3;
      if (mention && mention.command) mention.items = commandItems(mention.query);
      render();
    } else if (message.type === "input") {
      // From a menu: what was being written stays in the box, unless the menu brings its own text to edit.
      if (message.send) {
        if (!state || !state.busy) post("send", { text: message.text || "" });
      } else if (message.text) {
        setDraft(message.text);
      }
      textarea.focus();
    }
  });

  setInterval(tick, 1000);
  render();
  post("ready");
})();
