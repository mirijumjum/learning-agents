// DevFactory panel. Draws the state the extension sends; every action is a message back to it.
// Text from the server is always inserted as text (never as HTML).
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const saved = vscode.getState() || {};
  let draft = saved.draft || "";
  let state = null;

  const post = (type, extra) => vscode.postMessage(Object.assign({ type }, extra || {}));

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
        const copy = button("Copiar", () => navigator.clipboard.writeText(code.join("\n")), { class: "copy", title: "Copiar el bloque" });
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
    let line;
    let actions = [];
    if (!c.connected) {
      line = el("span", { class: "dot off" }, c.error ? `Sin conexión: ${c.error}` : `Sin conexión con ${c.server}`);
      actions = [button("Conectar", () => post("connect")), button("Servidor…", () => post("settings"), { class: "secondary" })];
    } else if (c.user) {
      line = el("span", { class: "dot on" }, `${c.user} · ${c.server}`);
      if (c.foundry) actions = [button("Cerrar sesión", () => post("signOut"), { class: "link" })];
    } else if (c.foundry) {
      line = el("span", { class: "dot warn" }, `Conectado a ${c.server}`);
      actions = [button("Iniciar sesión en Foundry", () => post("signIn"))];
    } else {
      line = el("span", { class: "dot warn" }, "Falta el token de la API (servidor en modo servicio)");
    }
    const box = el("section", { class: "connection" }, line, el("div", { class: "row" }, actions));
    if (c.connected && !c.enabled) box.append(el("p", { class: "warning" }, "Los agentes están apagados en el servidor."));
    return box;
  }

  function composer(s) {
    const mode = s.modes.find((m) => m.id === s.mode) || s.modes[0];
    const select = el("select", { "aria-label": "Modo", onchange: (e) => post("mode", { mode: e.target.value }), disabled: Boolean(s.busy) },
      s.modes.map((m) => el("option", { value: m.id, selected: m.id === s.mode }, m.label)));

    const refining = s.proposal && s.proposal.rounds > 0 && ["edit", "tests", "fix", "refactor", "document"].includes(s.mode);
    const textarea = el("textarea", {
      id: "input",
      rows: 4,
      placeholder: refining ? "Escribe otra instrucción para refinar la propuesta…" : mode.placeholder,
      "aria-label": "Instrucción",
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
          ctx.active ? ["Archivo activo: ", el("code", {}, ctx.active.path), ctx.active.selection ? ` (líneas ${ctx.active.selection})` : ""] : "Archivo activo (ninguno abierto)"),
      );
      for (const f of ctx.files) {
        files.append(el("div", { class: "file" },
          el("code", { title: f.path }, f.path),
          f.secret ? el("span", { class: "badge warn", title: "Puede contener secretos: se pedirá confirmación antes de enviarlo" }, "secretos") : null,
          button("✕", () => post("removeFile", { path: f.path }), { class: "icon", title: `Quitar ${f.path}`, "aria-label": `Quitar ${f.path}` })));
      }
      files.append(button("Añadir archivos…", () => post("addFiles"), { class: "link" }));
    }

    const actions = el("div", { class: "row" });
    if (s.busy) {
      actions.append(el("span", { class: "spinner", role: "status" }, s.busy), button("Cancelar", () => post("cancel"), { class: "secondary" }));
    } else {
      actions.append(button(refining ? "Refinar" : "Enviar", send, { title: "Ctrl+Enter" }));
      if (s.proposal || s.answer || s.review) actions.append(button("Nueva conversación", () => post("newConversation"), { class: "secondary" }));
      if (s.mode === "job") actions.append(button("Mis tareas", () => post("listJobs"), { class: "secondary" }));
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
      el("div", { class: "result-head" }, el("h3", {}, "Respuesta"), button("Copiar", () => post("copy"), { class: "link" })),
      el("p", { class: "question" }, s.answer.question),
      markdown(s.answer.text));
  }

  const ACTION = { create: "nuevo", modify: "cambio", delete: "borrar" };
  const STATUS = { pending: "", applied: "aplicado", discarded: "descartado", failed: "error" };

  function proposal(s) {
    const p = s.proposal;
    if (!p) return null;
    const pending = p.changes.filter((c) => c.status === "pending").length;
    const rows = p.changes.map((c) => el("li", { class: `change ${c.status}` },
      el("div", { class: "change-head" },
        el("span", { class: `badge ${c.action}` }, ACTION[c.action]),
        el("a", { href: "#", title: "Ver el diff", onclick: (e) => { e.preventDefault(); post("diff", { id: c.id }); } }, c.path),
        c.sensitive ? el("span", { class: "badge warn", title: "CI, configuración, dependencias o secretos: se pedirá confirmación" }, "sensible") : null),
      el("div", { class: "change-foot" },
        el("span", { class: "counts" }, el("span", { class: "add" }, `+${c.added}`), " ", el("span", { class: "del" }, `−${c.removed}`)),
        c.status === "pending"
          ? el("span", { class: "row" },
            button("Diff", () => post("diff", { id: c.id }), { class: "secondary small" }),
            button("Aplicar", () => post("apply", { id: c.id }), { class: "small" }),
            button("Descartar", () => post("discard", { id: c.id }), { class: "secondary small" }))
          : el("span", { class: "state", title: c.error || "" }, STATUS[c.status])),
    ));
    return el("section", { class: "result" },
      el("h3", {}, p.rounds > 1 ? `Propuesta (ronda ${p.rounds})` : "Propuesta"),
      p.summary ? markdown(p.summary) : null,
      p.changes.length ? el("ul", { class: "changes" }, rows) : el("p", {}, "Sin cambios."),
      pending ? el("div", { class: "row" },
        button(`Aplicar todo (${pending})`, () => post("applyAll"), { disabled: Boolean(s.busy) }),
        button("Revisar la propuesta", () => post("reviewProposal"), { class: "secondary", disabled: Boolean(s.busy) }),
        button("Descartar todo", () => post("discardAll"), { class: "secondary" })) : null);
  }

  function review(s) {
    const r = s.review;
    if (!r) return null;
    const order = { error: 0, warning: 1, info: 2 };
    const findings = [...r.findings].sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
    return el("section", { class: "result" },
      el("h3", {}, "Revisión"),
      el("p", { class: "question" }, r.source),
      markdown(r.summary),
      findings.length
        ? el("ul", { class: "findings" }, findings.map((f) => el("li", {},
          el("span", { class: `badge ${f.severity}` }, f.severity),
          el("a", { href: "#", onclick: (e) => { e.preventDefault(); post("finding", { index: f.index }); } }, `${f.path}:${f.line}`),
          el("div", { class: "message" }, f.message))))
        : el("p", {}, "Sin hallazgos."));
  }

  function job(s) {
    const parts = [];
    if (s.jobs) {
      parts.push(el("section", { class: "result" }, el("h3", {}, "Mis tareas"),
        s.jobs.length ? el("ul", { class: "jobs" }, s.jobs.map((j) => el("li", {},
          el("a", { href: "#", onclick: (e) => { e.preventDefault(); post("followJob", { id: j.id }); } }, (j.prompt || j.id).slice(0, 80)),
          el("span", { class: `badge ${j.status}` }, j.status)))) : el("p", {}, "Ninguna.")));
    }
    const j = s.job;
    if (j) {
      parts.push(el("section", { class: "result" },
        el("h3", {}, "Tarea completa"),
        el("p", { class: j.status === "error" ? "error" : "status" }, j.text),
        j.progress.length ? el("pre", { class: "progress" }, j.progress.join("\n")) : null,
        el("div", { class: "row" },
          j.finished ? button("Descargar el resultado", () => post("downloadJob")) : button("Cancelar la tarea", () => post("cancelJob"), { class: "secondary" }))));
    }
    return parts;
  }

  function render() {
    if (!state) {
      app.replaceChildren(el("p", { class: "status" }, "Cargando…"));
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
    if (message.type === "state") {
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
