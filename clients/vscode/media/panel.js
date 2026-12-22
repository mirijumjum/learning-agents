// DevFactory panel. Draws the state the extension sends; every action is a message back to it.
// Text from the server is always inserted as text (never as HTML).
// Texts are in English; the extension sends the translations ("i18n" message), same keys as l10n/.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const saved = vscode.getState() || {};
  let draft = saved.draft || "";
  let state = null;
  let bundle = {};

  const post = (type, extra) => vscode.postMessage(Object.assign({ type }, extra || {}));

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

  // --- Sections ----------------------------------------------------------------------------------
  function connection(s) {
    const c = s.connection;
    if (c.demo) {
      return el("section", { class: "connection demo" },
        el("span", { class: "dot demo" }, t("Demo mode: no server or Foundry. The answers and changes are examples.")),
        el("div", { class: "row" }, button(t("Leave demo mode"), () => post("demo", { value: false }), { class: "secondary" })));
    }
    let line;
    let actions = [];
    if (!c.connected) {
      line = el("span", { class: "dot off" }, c.error ? t("Not connected: {0}", c.error) : t("Not connected to {0}", c.server));
      actions = [
        button(t("Connect"), () => post("connect")),
        button(t("Server…"), () => post("settings"), { class: "secondary" }),
        button(t("Try demo mode"), () => post("demo", { value: true }), { class: "secondary", title: t("Without a server or Foundry: example answers and changes") }),
      ];
    } else if (c.user) {
      line = el("span", { class: "dot on" }, `${c.user} · ${c.server}`);
      if (c.foundry) actions = [button(t("Sign out"), () => post("signOut"), { class: "link" })];
    } else if (c.foundry) {
      line = el("span", { class: "dot warn" }, t("Connected to {0}", c.server));
      actions = [button(t("Sign in to Foundry"), () => post("signIn"))];
    } else {
      line = el("span", { class: "dot warn" }, t("The API token is missing (server in service mode)"));
    }
    const box = el("section", { class: "connection" }, line, el("div", { class: "row" }, actions));
    if (c.connected && !c.enabled) box.append(el("p", { class: "warning" }, t("The agents are switched off on the server.")));
    return box;
  }

  function composer(s) {
    const mode = s.modes.find((m) => m.id === s.mode) || s.modes[0];
    const select = el("select", { "aria-label": t("Mode"), onchange: (e) => post("mode", { mode: e.target.value }), disabled: Boolean(s.busy) },
      s.modes.map((m) => el("option", { value: m.id, selected: m.id === s.mode }, m.label)));

    const refining = s.proposal && s.proposal.rounds > 0 && ["edit", "tests", "fix", "refactor", "document"].includes(s.mode);
    const textarea = el("textarea", {
      id: "input",
      rows: 4,
      placeholder: refining ? t("Write another instruction to refine the proposal…") : mode.placeholder,
      "aria-label": t("Instruction"),
      oninput: (e) => {
        draft = e.target.value;
        vscode.setState({ draft });
      },
      onkeydown: (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          send();
        }
      },
    });
    textarea.value = draft;

    const ctx = s.context;
    const files = el("div", { class: "context" });
    if (!["review", "job"].includes(s.mode)) {
      files.append(
        el("label", { class: "check" },
          el("input", { type: "checkbox", checked: ctx.includeActive, onchange: (e) => post("includeActive", { value: e.target.checked }) }),
          ctx.active
            ? [t("Active file:") + " ", el("code", {}, ctx.active.path), ctx.active.selection ? " " + t("(lines {0})", ctx.active.selection) : ""]
            : t("Active file (none open)")),
      );
      for (const f of ctx.files) {
        files.append(el("div", { class: "file" },
          el("code", { title: f.path }, f.path),
          f.secret ? el("span", { class: "badge warn", title: t("May hold secrets: you will be asked before it is sent") }, t("secrets")) : null,
          button("✕", () => post("removeFile", { path: f.path }), { class: "icon", title: t("Remove {0}", f.path), "aria-label": t("Remove {0}", f.path) })));
      }
      files.append(button(t("Add files…"), () => post("addFiles"), { class: "link" }));
    }

    const actions = el("div", { class: "row" });
    if (s.busy) {
      actions.append(el("span", { class: "spinner", role: "status" }, s.busy), button(t("Cancel"), () => post("cancel"), { class: "secondary" }));
    } else {
      actions.append(button(refining ? t("Refine") : t("Send"), send, { title: "Ctrl+Enter" }));
      if (s.proposal || s.answer || s.review) actions.append(button(t("New conversation"), () => post("newConversation"), { class: "secondary" }));
      if (s.mode === "job") actions.append(button(t("My tasks"), () => post("listJobs"), { class: "secondary" }));
    }
    return el("section", { class: "composer" }, select, files, textarea, actions);
  }

  function send() {
    const box = document.getElementById("input");
    const text = box ? box.value : draft;
    post("send", { text });
  }

  function messages(s) {
    return [
      s.error ? el("p", { class: "error", role: "alert" }, s.error) : null,
      s.status ? el("p", { class: "status" }, s.status) : null,
    ];
  }

  function answer(s) {
    if (!s.answer) return null;
    return el("section", { class: "result" },
      el("div", { class: "result-head" }, el("h3", {}, t("Answer")), button(t("Copy"), () => post("copy"), { class: "link" })),
      el("p", { class: "question" }, s.answer.question),
      markdown(s.answer.text));
  }

  function proposal(s) {
    const p = s.proposal;
    if (!p) return null;
    const action = { create: t("new"), modify: t("change"), delete: t("delete") };
    const status = { pending: "", applied: t("applied"), discarded: t("discarded"), failed: t("error") };
    const pending = p.changes.filter((c) => c.status === "pending").length;
    const rows = p.changes.map((c) => el("li", { class: `change ${c.status}` },
      el("div", { class: "change-head" },
        el("span", { class: `badge ${c.action}` }, action[c.action]),
        el("a", { href: "#", title: t("Show the diff"), onclick: (e) => { e.preventDefault(); post("diff", { id: c.id }); } }, c.path),
        c.sensitive ? el("span", { class: "badge warn", title: t("CI, settings, dependencies or secrets: you will be asked to confirm") }, t("sensitive")) : null),
      el("div", { class: "change-foot" },
        el("span", { class: "counts" }, el("span", { class: "add" }, `+${c.added}`), " ", el("span", { class: "del" }, `−${c.removed}`)),
        c.status === "pending"
          ? el("span", { class: "row" },
            button(t("Diff"), () => post("diff", { id: c.id }), { class: "secondary small" }),
            button(t("Apply"), () => post("apply", { id: c.id }), { class: "small" }),
            button(t("Discard"), () => post("discard", { id: c.id }), { class: "secondary small" }))
          : el("span", { class: "state", title: c.error || "" }, status[c.status])),
    ));
    return el("section", { class: "result" },
      el("h3", {}, p.rounds > 1 ? t("Proposal (round {0})", p.rounds) : t("Proposal")),
      p.summary ? markdown(p.summary) : null,
      p.changes.length ? el("ul", { class: "changes" }, rows) : el("p", {}, t("No changes.")),
      pending ? el("div", { class: "row" },
        button(t("Apply all ({0})", pending), () => post("applyAll"), { disabled: Boolean(s.busy) }),
        button(t("Review the proposal"), () => post("reviewProposal"), { class: "secondary", disabled: Boolean(s.busy) }),
        button(t("Discard all"), () => post("discardAll"), { class: "secondary" })) : null);
  }

  function review(s) {
    const r = s.review;
    if (!r) return null;
    const order = { error: 0, warning: 1, info: 2 };
    const findings = [...r.findings].sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
    return el("section", { class: "result" },
      el("h3", {}, t("Review")),
      el("p", { class: "question" }, r.source),
      markdown(r.summary),
      findings.length
        ? el("ul", { class: "findings" }, findings.map((f) => el("li", {},
          el("span", { class: `badge ${f.severity}` }, f.severity),
          el("a", { href: "#", onclick: (e) => { e.preventDefault(); post("finding", { index: f.index }); } }, `${f.path}:${f.line}`),
          el("div", { class: "message" }, f.message))))
        : el("p", {}, t("No findings.")));
  }

  function job(s) {
    const parts = [];
    if (s.jobs) {
      parts.push(el("section", { class: "result" }, el("h3", {}, t("My tasks")),
        s.jobs.length ? el("ul", { class: "jobs" }, s.jobs.map((j) => el("li", {},
          el("a", { href: "#", onclick: (e) => { e.preventDefault(); post("followJob", { id: j.id }); } }, (j.prompt || j.id).slice(0, 80)),
          el("span", { class: `badge ${j.status}` }, j.status)))) : el("p", {}, t("None."))));
    }
    const j = s.job;
    if (j) {
      parts.push(el("section", { class: "result" },
        el("h3", {}, t("Full task")),
        el("p", { class: j.status === "error" ? "error" : "status" }, j.text),
        j.progress.length ? el("pre", { class: "progress" }, j.progress.join("\n")) : null,
        el("div", { class: "row" },
          j.finished ? button(t("Download the result"), () => post("downloadJob")) : button(t("Cancel the task"), () => post("cancelJob"), { class: "secondary" }))));
    }
    return parts;
  }

  function render() {
    if (!state) {
      app.replaceChildren(el("p", { class: "status" }, t("Loading…")));
      return;
    }
    const focused = document.activeElement && document.activeElement.id === "input";
    const selection = focused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    const sections = [connection(state), composer(state), ...messages(state), answer(state), proposal(state), review(state), ...job(state)];
    app.replaceChildren(...sections.filter(Boolean));
    if (focused) {
      const box = document.getElementById("input");
      box.focus();
      box.setSelectionRange(selection[0], selection[1]);
    }
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type === "i18n") {
      bundle = message.bundle || {};
      document.documentElement.lang = message.language || "en";
      render();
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
