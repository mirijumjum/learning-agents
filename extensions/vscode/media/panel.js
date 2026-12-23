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
  /** The @mention being typed: where it starts in the text, what follows the @, and the suggestions. */
  let mention = null;
  let mentionSeq = 0;
  /** The messages whose attached files are being shown. */
  const openClips = new Set();

  const post = (type, extra) => vscode.postMessage(Object.assign({ type }, extra || {}));
  const CHANGE_MODES = ["edit", "tests", "fix", "refactor", "document"];

  /** The text in the panel's language, with {0}, {1}... replaced. */
  function t(message, ...args) {
    const text = Object.prototype.hasOwnProperty.call(bundle, message) ? bundle[message] : message;
    return text.replace(/\{(\d+)\}/g, (match, index) => (args[Number(index)] === undefined ? match : String(args[Number(index)])));
  }

  /** el("div", {class: "x", onclick: f}, child, "text", ...) */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "class") node.className = value;
      else if (value === true) node.setAttribute(key, "");
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const button = (label, onclick, attrs) => el("button", Object.assign({ type: "button", onclick }, attrs || {}), label);
  const link = (label, onclick, attrs) => el("a", Object.assign({ href: "#", onclick: (e) => { e.preventDefault(); onclick(); } }, attrs || {}), label);

  // The duck (Material Design Icons "duck", Apache 2.0), in the theme's text color. A constant drawing (no data in it), so parsing it is safe.
  const DUCK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M8.5,5A1.5,1.5 0 0,0 7,6.5A1.5,1.5 0 0,0 8.5,8A1.5,1.5 0 0,0 10,6.5A1.5,1.5 0 0,0 8.5,5M10,2A5,5 0 0,1 15,7C15,8.7 14.15,10.2 12.86,11.1C14.44,11.25 16.22,11.61 18,12.5C21,14 22,12 22,12C22,12 21,21 15,21H9C9,21 4,21 4,16C4,13 7,12 6,10C2,10 2,6.5 2,6.5C3,7 4.24,7 5,6.65C5.19,4.05 7.36,2 10,2Z"/></svg>';
  function duck(size) {
    const box = el("span", { class: `avatar ${size || ""}` });
    const template = document.createElement("template");
    template.innerHTML = DUCK;
    box.append(template.content);
    return box;
  }

  /** A bin, in the theme's text color (a constant drawing, as the duck). */
  function bin() {
    const template = document.createElement("template");
    template.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.6 9.5h6.8L12 4M6.6 6.5v4.5M9.4 6.5v4.5"/></svg>';
    return template.content;
  }

  /** A paper clip (a constant drawing, as the duck). */
  function clip() {
    const template = document.createElement("template");
    template.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 7.3 7.9 12.4a3 3 0 0 1-4.3-4.3l5.5-5.5a2 2 0 0 1 2.9 2.9l-5.5 5.4a1 1 0 0 1-1.4-1.4l4.9-4.9"/></svg>';
    return template.content;
  }

  /** A small, safe Markdown subset for the answers: fences, `code`, **bold**, headings and lists. */
  function markdown(text) {
    const root = el("div", { class: "md" });
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let list = null;
    let paragraph = [];
    const flush = () => {
      if (paragraph.length) {
        root.append(el("p", {}, inline(paragraph.join(" "))));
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
        const pre = el("pre", {}, el("code", {}, code.join("\n")));
        const copy = button(t("Copy"), () => navigator.clipboard.writeText(code.join("\n")), { class: "copy", title: t("Copy the block") });
        root.append(el("div", { class: "code" }, copy, pre));
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      const item = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/);
      if (heading) {
        flush();
        list = null;
        root.append(el("h4", {}, inline(heading[2])));
      } else if (item) {
        flush();
        if (!list) {
          list = el(/^\s*\d/.test(line) ? "ol" : "ul");
          root.append(list);
        }
        list.append(el("li", {}, inline(item[1])));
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

  function inline(text) {
    const parts = [];
    const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) parts.push(text.slice(last, match.index));
      const token = match[0];
      parts.push(token.startsWith("`") ? el("code", {}, token.slice(1, -1)) : el("strong", {}, token.slice(2, -2)));
      last = match.index + token.length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  }

  const time = (iso) => {
    const date = new Date(iso);
    return isNaN(date) ? "" : date.toLocaleTimeString(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit" });
  };

  // --- Top bar -----------------------------------------------------------------------------------
  function connection(s) {
    const c = s.connection;
    if (c.demo) {
      return el("header", { class: "top demo" },
        el("span", { class: "dot demo", title: t("Demo mode: no server or Foundry. The answers and changes are examples.") }, t("Demo mode")),
        link(t("Leave demo mode"), () => post("demo", { value: false })));
    }
    if (!c.connected) {
      return el("header", { class: "top off" },
        el("span", { class: "dot off", title: c.error || "" }, c.error ? t("Not connected: {0}", c.error) : t("Not connected to {0}", c.server)),
        el("span", { class: "row" },
          button(t("Connect"), () => post("connect"), { class: "small" }),
          button(t("Server…"), () => post("settings"), { class: "secondary small" }),
          button(t("Try demo mode"), () => post("demo", { value: true }), { class: "secondary small", title: t("Without a server or Foundry: example answers and changes") })));
    }
    if (c.user) {
      return el("header", { class: "top" },
        el("span", { class: "dot on", title: c.server }, c.user),
        c.foundry ? link(t("Sign out"), () => post("signOut")) : null,
        !c.enabled ? el("span", { class: "warning" }, t("The agents are switched off on the server.")) : null);
    }
    if (c.foundry) {
      return el("header", { class: "top" },
        el("span", { class: "dot warn" }, t("Connected to {0}", c.server)),
        button(t("Sign in to Foundry"), () => post("signIn"), { class: "small" }));
    }
    return el("header", { class: "top" }, el("span", { class: "dot warn" }, t("The API token is missing (server in service mode)")));
  }

  /** The conversation's name: click to see the others. */
  function threadBar(s) {
    const thread = s.thread || { title: "", count: 1 };
    return el("nav", { class: "thread", "aria-label": t("Conversation") },
      el("button", { type: "button", class: "thread-name", title: t("Conversations: open, rename or delete"), onclick: () => post("conversations") },
        el("span", { class: "label" }, thread.title || t("New conversation")),
        thread.count > 1 ? el("span", { class: "count" }, String(thread.count)) : null,
        el("span", { class: "caret" }, "▾")),
      button("⌕", () => post("searchHistory"), { class: "icon", title: t("Search the conversations"), "aria-label": t("Search the conversations") }),
      button("⇩", () => post("exportConversation"), { class: "icon", title: t("Export the conversation to Markdown"), "aria-label": t("Export the conversation to Markdown") }),
      button("+", () => post("newConversation"), { class: "icon", title: t("New conversation"), "aria-label": t("New conversation") }),
      s.history.length || thread.count > 1
        ? button(bin(), () => post("deleteConversation"), { class: "icon delete", title: t("Delete this chat"), "aria-label": t("Delete this chat"), disabled: Boolean(s.busy) })
        : null);
  }

  /** Who wrote a message and when, above it. */
  const byline = (who, at) => el("div", { class: "who" }, el("span", { class: "name" }, who), at ? el("span", { class: "time" }, time(at)) : null);

  // --- Chat --------------------------------------------------------------------------------------
  function welcome(s) {
    return el("div", { class: "welcome" },
      duck("big"),
      el("h2", {}, t("Hi! What are we doing?")),
      el("p", {}, t("Ask about your code or ask for a change. Proposed changes appear in the file: green lines are added, red ones removed and yellow ones changed. On every change, Keep or Discard.")),
      el("p", { class: "hint" }, t("The open file goes with your message. Add more with the + button, or right click a tab or a file → Patogramer.")),
      el("p", { class: "hint" }, t("Tip: the lightbulb on an error has “Patogramer: fix”. In the file, Alt+Y accepts a block, Alt+N rejects it and Alt+] / Alt+[ move between blocks.")),
      s.connection.connected ? null : el("p", { class: "hint" }, t("Without a server, try demo mode.")));
  }

  function userEntry(s, e) {
    const mode = s.modes.find((m) => m.id === e.mode);
    const special = { check: t("Check"), commit: t("Commit"), pr: t("Pull request") }[e.mode];
    const label = mode ? mode.label : special;
    const files = e.files || [];
    const open = openClips.has(e.id);
    // Only the text: the color says what was asked for (the tooltip and screen readers, in words).
    return el("div", { class: `msg user mode-${e.mode}`, "data-id": e.id },
      byline(t("You"), e.time),
      el("div", { class: "bubble", title: label },
        label ? el("span", { class: "sr-only" }, `${label}: `) : null,
        el("div", { class: "text" }, e.text)),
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
      }, clip(), String(files.length)) : null,
      files.length && open ? el("ul", { class: "attached" }, files.map((f) => el("li", {}, f))) : null);
  }

  function assistant(e, ...body) {
    return el("div", { class: `msg assistant ${e.kind}`, "data-id": e.id }, duck(),
      el("div", { class: "body" }, byline("Patogramer", e.time), el("div", { class: "bubble" }, ...body)));
  }

  function answerEntry(e) {
    if (e.streaming) {
      return assistant(e, e.text ? markdown(e.text) : null, el("span", { class: "typing", role: "status", "aria-label": t("Writing…") }, el("i"), el("i"), el("i")),
        el("div", { class: "row end" }, link(t("Stop"), () => post("cancel"))));
    }
    return assistant(e, markdown(e.text), el("div", { class: "row end" }, link(t("Copy"), () => post("copy", { id: e.id }))));
  }

  /** Puts back the files of a round, as they were before it. */
  function undoLink(e) {
    return e.undo ? link(t("Undo this round"), () => post("undoRound", { id: e.id }), { class: "undo", title: t("Put the files of this round back as they were before it") }) : null;
  }

  function checkEntry(s, e) {
    const passed = e.exitCode === 0;
    const lines = e.output ? e.output.split("\n").length : 0;
    return assistant(e,
      el("div", { class: "title" }, t("Check"), " ", el("span", { class: `badge ${passed ? "pass" : "fail"}` }, passed ? t("passes") : t("fails ({0})", e.exitCode))),
      el("p", {}, el("code", {}, e.command)),
      e.output ? el("details", passed ? {} : { open: true }, el("summary", {}, t("Output ({0} lines)", lines)), el("pre", { class: "output" }, e.output)) : el("p", { class: "muted" }, t("No output.")),
      el("div", { class: "row" },
        passed ? null : button(t("Fix it"), () => post("fixCheck", { id: e.id }), { disabled: Boolean(s.busy), title: t("Ask for a fix with this output") }),
        button(t("Run again"), () => post("runCheck"), { class: "secondary small", disabled: Boolean(s.busy) })));
  }

  function proposalEntry(s, e) {
    const action = { create: t("new"), modify: t("change"), delete: t("delete") };
    const head = el("div", { class: "title" }, t("Proposal"));
    if (!e.live || !s.proposal) {
      return assistant(e, head, e.summary ? markdown(e.summary) : null,
        e.files.length
          ? el("ul", { class: "changes static" }, e.files.map((f) => el("li", {},
            el("span", { class: `badge ${f.action}` }, action[f.action] || f.action),
            el("code", { title: f.path }, f.path),
            el("span", { class: "counts" }, el("span", { class: "add" }, `+${f.added}`), " ", el("span", { class: "del" }, `−${f.removed}`)))))
          : el("p", { class: "muted" }, t("No changes.")),
        e.undo ? el("div", { class: "row" }, undoLink(e)) : null);
    }
    const status = { pending: "", applied: t("applied"), discarded: t("discarded"), failed: t("error") };
    const changes = s.proposal.changes;
    const pending = changes.filter((c) => c.status === "pending").length;
    const rows = changes.map((c) => {
      const inFile = c.blocks !== null && c.blocks !== undefined;
      let actions;
      if (c.status !== "pending") {
        actions = el("span", { class: `state ${c.status}`, title: c.error || "" }, status[c.status]);
      } else if (inFile) {
        actions = el("span", { class: "row" },
          el("span", { class: "blocks" }, t("{0} block(s) left in the file", c.blocks)),
          button(t("Go"), () => post("showInFile", { id: c.id }), { class: "secondary small", title: t("Go to the blocks in the file") }),
          button("✓", () => post("apply", { id: c.id }), { class: "small", title: t("Keep every change in this file"), "aria-label": t("Keep every change in this file") }),
          button("✕", () => post("discard", { id: c.id }), { class: "secondary small", title: t("Discard every change in this file"), "aria-label": t("Discard every change in this file") }));
      } else {
        actions = el("span", { class: "row" },
          c.action !== "delete" ? button(t("Show in file"), () => post("showInFile", { id: c.id }), { class: "small", title: t("Show the change in the file, block by block") }) : null,
          button(t("Diff"), () => post("diff", { id: c.id }), { class: "secondary small" }),
          button(t("Apply"), () => post("apply", { id: c.id }), { class: c.action === "delete" ? "small" : "secondary small" }),
          button(t("Discard"), () => post("discard", { id: c.id }), { class: "secondary small" }));
      }
      return el("li", { class: `change ${c.status}` },
        el("div", { class: "change-head" },
          el("span", { class: `badge ${c.action}` }, action[c.action]),
          link(c.path, () => post(inFile ? "showInFile" : "diff", { id: c.id }), { title: c.path }),
          c.sensitive ? el("span", { class: "badge warn", title: t("CI, settings, dependencies or secrets: never accepted without you") }, t("sensitive")) : null,
          el("span", { class: "counts" }, el("span", { class: "add" }, `+${c.added}`), " ", el("span", { class: "del" }, `−${c.removed}`))),
        c.status === "pending" && !inFile && c.note ? el("p", { class: "hint why" }, c.note) : null,
        el("div", { class: "change-foot" }, actions));
    });
    return assistant(e, head, e.summary ? markdown(e.summary) : null,
      changes.length ? el("ul", { class: "changes" }, rows) : el("p", { class: "muted" }, t("No changes.")),
      pending ? el("div", { class: "row" },
        button(t("Keep all ({0})", pending), () => post("applyAll"), { disabled: Boolean(s.busy) }),
        button(t("Discard all"), () => post("discardAll"), { class: "secondary" }),
        button(t("Review the proposal"), () => post("reviewProposal"), { class: "secondary", disabled: Boolean(s.busy) })) : null,
      pending ? el("p", { class: "hint" }, t("Write another message to refine it.")) : null,
      !pending && (e.undo || s.check) ? el("div", { class: "row" },
        s.check && changes.some((c) => c.status === "applied")
          ? button(t("Run the check ({0})", s.check), () => post("runCheck"), { class: "secondary small", disabled: Boolean(s.busy), title: t("Save the changed files and run the project's tests or build") })
          : null,
        undoLink(e)) : null);
  }

  function reviewEntry(e) {
    const order = { error: 0, warning: 1, info: 2 };
    const findings = e.findings.map((f, index) => Object.assign({ index }, f)).sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
    return assistant(e,
      el("div", { class: "title" }, t("Review")),
      el("p", { class: "muted" }, e.source),
      markdown(e.summary),
      findings.length
        ? el("ul", { class: "findings" }, findings.map((f) => el("li", {},
          el("span", { class: `badge ${f.severity}` }, f.severity),
          link(`${f.path}:${f.line}`, () => post("finding", { id: e.id, index: f.index })),
          el("div", { class: "message" }, f.message))))
        : el("p", { class: "muted" }, t("No findings.")));
  }

  function jobEntry(s, e) {
    const head = [el("div", { class: "title" }, t("Full task")), el("p", { class: "muted" }, e.prompt)];
    const j = s.job;
    if (!e.live || !j) {
      return assistant(e, ...head, el("div", { class: "row" }, link(t("Show its progress"), () => post("followJob", { id: e.job, prompt: e.prompt }))));
    }
    return assistant(e, ...head,
      el("p", { class: j.status === "error" ? "error" : "" }, j.text),
      j.progress.length ? el("pre", { class: "progress" }, j.progress.join("\n")) : null,
      el("div", { class: "row" },
        j.finished ? button(t("Download the result"), () => post("downloadJob")) : button(t("Cancel the task"), () => post("cancelJob"), { class: "secondary" })));
  }

  function entry(s, e) {
    if (e.role === "user") return userEntry(s, e);
    switch (e.kind) {
      case "answer": return answerEntry(e);
      case "proposal": return proposalEntry(s, e);
      case "review": return reviewEntry(e);
      case "job": return jobEntry(s, e);
      case "check": return checkEntry(s, e);
      case "error": return assistant(e, el("p", { class: "error", role: "alert" }, e.text));
      default: return el("div", { class: "note" }, el("span", {}, e.text));
    }
  }

  function chat(s) {
    const box = el("main", { id: "chat", class: "chat" });
    if (!s.history.length && !s.busy) box.append(welcome(s));
    for (const e of s.history) box.append(entry(s, e));
    if (s.jobs) {
      box.append(el("div", { class: "msg assistant" }, duck(), el("div", { class: "body" }, byline("Patogramer"), el("div", { class: "bubble" },
        el("div", { class: "title" }, t("My tasks")),
        s.jobs.length ? el("ul", { class: "jobs" }, s.jobs.map((j) => el("li", {},
          link((j.prompt || j.id).slice(0, 80), () => post("followJob", { id: j.id, prompt: j.prompt || "" })),
          el("span", { class: `badge ${j.status}` }, j.status)))) : el("p", { class: "muted" }, t("None."))))));
    }
    const last = s.history[s.history.length - 1];
    if (s.busy && !(last && last.streaming)) {
      box.append(el("div", { class: "msg assistant busy", role: "status" }, duck(),
        el("div", { class: "body" }, byline("Patogramer"), el("div", { class: "bubble" },
          el("span", { class: "typing" }, el("i"), el("i"), el("i")), el("span", { class: "muted" }, s.busy),
          button(t("Cancel"), () => post("cancel"), { class: "secondary small" })))));
    }
    return box;
  }

  // --- Composer ----------------------------------------------------------------------------------
  function composer(s) {
    const mode = s.modes.find((m) => m.id === s.mode) || s.modes[0];
    const refining = s.proposal && s.proposal.changes.some((c) => c.status === "pending") && CHANGE_MODES.includes(s.mode);
    const textarea = el("textarea", {
      id: "input",
      rows: 1,
      placeholder: refining ? t("Write another instruction to refine the proposal…") : mode.placeholder,
      "aria-label": t("Message (@ adds a file)"),
      "aria-autocomplete": "list",
      "aria-controls": "mentions",
      "aria-expanded": mention && mention.items.length ? "true" : "false",
      "aria-activedescendant": mention && mention.items.length ? `mention-${mention.index}` : undefined,
      oninput: (e) => {
        draft = e.target.value;
        vscode.setState({ draft });
        grow(e.target);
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

    const ctx = s.context;
    const chips = el("div", { class: "context" });
    if (!["review", "job"].includes(s.mode)) {
      if (ctx.active) {
        chips.append(el("button", {
          type: "button",
          class: `chip file active ${ctx.includeActive ? "on" : "off"}`,
          "aria-pressed": ctx.includeActive ? "true" : "false",
          "aria-label": t("Send the open file: {0}", ctx.active.path),
          title: ctx.includeActive ? t("The open file goes with your message (click to leave it out)") : t("The open file is left out (click to send it)"),
          onclick: () => post("includeActive", { value: !ctx.includeActive }),
        }, el("span", { "aria-hidden": "true" }, ctx.includeActive ? "◉ " : "○ "), ctx.active.path.split("/").pop(), ctx.active.selection ? ` :${ctx.active.selection}` : ""));
      }
      for (const f of ctx.files) {
        if (ctx.active && ctx.includeActive && f.path === ctx.active.path) continue;
        const about = f.other ? t("In another repository than the open file: it is not sent") : f.secret ? t("May hold secrets: you will be asked before it is sent") : "";
        chips.append(el("span", { class: `chip file${f.secret ? " secret" : ""}${f.other ? " other" : ""}`, role: "group", "aria-label": about ? `${f.path}, ${about}` : f.path, title: about ? `${f.path} — ${about}` : f.path },
          f.path.split("/").pop(),
          button("✕", () => post("removeFile", { path: f.path }), { class: "x", title: t("Remove {0}", f.path), "aria-label": t("Remove {0}", f.path) })));
      }
      chips.append(button("+", () => post("pickFiles"), { class: "chip add", title: t("Add files (several at once)"), "aria-label": t("Add files (several at once)") }));
      if (ctx.active && s.mode !== "job") {
        chips.append(el("button", {
          type: "button",
          class: `chip extra ${s.related ? "on" : "off"}`,
          "aria-pressed": s.related ? "true" : "false",
          title: s.related ? t("Also sends the files the code near the cursor uses (click to stop)") : t("Only the files above are sent (click to add the related ones)"),
          onclick: () => post("includeRelated", { value: !s.related }),
        }, el("span", { "aria-hidden": "true" }, s.related ? "◉ " : "○ "), t("related files")));
      }
      if (s.failure) {
        chips.append(el("button", {
          type: "button",
          class: `chip extra failure ${s.failure.include ? "on" : "off"}`,
          "aria-pressed": s.failure.include ? "true" : "false",
          title: s.failure.include ? t("The output of “{0}” goes with your message (click to leave it out)", s.failure.command) : t("Click to send the output of “{0}”", s.failure.command),
          onclick: () => post("includeTerminal", { value: !s.failure.include }),
        }, el("span", { "aria-hidden": "true" }, s.failure.include ? "◉ " : "○ "), t("failed: {0}", s.failure.command.length > 28 ? s.failure.command.slice(0, 27) + "…" : s.failure.command)));
      }
    }

    const select = el("select", { class: `mode-select mode-${s.mode}`, "aria-label": t("Mode"), title: t("Mode"), onchange: (e) => post("mode", { mode: e.target.value }), disabled: Boolean(s.busy) },
      s.modes.map((m) => el("option", { value: m.id, selected: m.id === s.mode }, m.label)));
    const actions = el("div", { class: "bar" }, select, CHANGE_MODES.includes(s.mode) ? acceptChoice(s) : null, el("span", { class: "grow" }));
    if (s.mode === "job") actions.append(button(t("My tasks"), () => post("listJobs"), { class: "secondary small" }));
    actions.append(s.busy
      ? button("■", () => post("cancel"), { class: "send", title: t("Cancel"), "aria-label": t("Cancel") })
      : button("➤", send, { class: "send", title: `${refining ? t("Refine") : t("Send")} (Enter)`, "aria-label": refining ? t("Refine") : t("Send") }));

    const box = el("div", {
      class: "box",
      ondragover: (e) => {
        e.preventDefault();
        e.currentTarget.classList.add("drop");
      },
      ondragleave: (e) => e.currentTarget.classList.remove("drop"),
      ondrop: (e) => {
        e.preventDefault();
        e.currentTarget.classList.remove("drop");
        const uris = droppedUris(e.dataTransfer);
        if (uris.length) post("dropFiles", { uris });
      },
    }, chips, mentionList(), textarea, !["review", "job"].includes(s.mode) ? sizeMeter(s) : null, actions);

    return el("footer", { class: "composer" },
      s.error ? el("p", { class: "error", role: "alert" }, s.error) : null,
      el("p", { class: "status", role: "status", "aria-live": "polite" }, s.status || ""),
      box);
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

  function chooseMention(item) {
    if (!mention || !item) return;
    const box = document.getElementById("input");
    const text = box ? box.value : draft;
    const end = mention.start + 1 + mention.query.length;
    const insert = `@${item.label} `;
    draft = text.slice(0, mention.start) + insert + text.slice(end);
    vscode.setState({ draft });
    const caret = mention.start + insert.length;
    mention = null;
    post("addMention", { full: item.full });
    render();
    const input = document.getElementById("input");
    if (input) {
      input.focus();
      input.setSelectionRange(caret, caret);
    }
  }

  function mentionList() {
    if (!mention || !mention.items.length) return null;
    return el("ul", { id: "mentions", class: "mentions", role: "listbox", "aria-label": t("Files and symbols") },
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
      el("span", { class: `kind ${item.kind}`, "aria-hidden": "true" }, item.kind === "file" ? "📄" : "ƒ"),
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
    option("review", t("HITL · Human in the loop")),
    option("auto", t("Auto")),
    s.proposalMode === "diff" ? option("diff", t("Only the diff")) : null);
  }

  function grow(box) {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  }

  function send() {
    const box = document.getElementById("input");
    const text = box ? box.value : draft;
    if (state && state.busy) return;
    post("send", { text });
    draft = "";
    vscode.setState({ draft });
    if (box) {
      box.value = "";
      grow(box);
    }
  }

  function render() {
    if (!state) {
      app.replaceChildren(el("p", { class: "status" }, t("Loading…")));
      return;
    }
    const oldChat = document.getElementById("chat");
    const atBottom = !oldChat || oldChat.scrollHeight - oldChat.scrollTop - oldChat.clientHeight < 40;
    const oldTop = oldChat ? oldChat.scrollTop : 0;
    const focused = document.activeElement && document.activeElement.id === "input";
    const selection = focused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;

    app.replaceChildren(connection(state), threadBar(state), chat(state), composer(state));

    const box = document.getElementById("input");
    grow(box);
    if (focused) {
      box.focus();
      box.setSelectionRange(selection[0], selection[1]);
    }
    const newChat = document.getElementById("chat");
    const count = state.history.length + (state.busy ? 1 : 0);
    newChat.scrollTop = atBottom || count !== lastCount ? newChat.scrollHeight : oldTop;
    lastCount = count;
    if (state.focus) {
      const target = newChat.querySelector(`[data-id="${CSS.escape(state.focus)}"]`);
      if (target) {
        target.scrollIntoView({ block: "center" });
        target.classList.add("flash");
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
    } else if (message.type === "state") {
      state = message.state;
      render();
    } else if (message.type === "input") {
      draft = message.text || "";
      vscode.setState({ draft });
      render();
      const box = document.getElementById("input");
      if (box) box.focus();
      if (message.send) send();
    }
  });

  render();
  post("ready");
})();
