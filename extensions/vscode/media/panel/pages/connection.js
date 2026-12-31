import { post } from "../bridge.js";
import { button, el } from "../dom.js";
import { numbers, t } from "../i18n.js";
import { icon } from "../icons.js";
import { keep } from "../pieces.js";
import { badModel, dots, isOff } from "../widgets.js";

/** The connection step by step: what works, what does not and how to fix it. */
export function diagnosisPage(p) {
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
export function connectionPage(s, p) {
  const c = s.connection;
  const [dot, how] = c.demo ? ["demo", t("Demo mode: no server or model. The answers and changes are examples.")]
    : isOff(c) ? ["off", c.lost ? t("The server does not answer. Trying again…") : c.error ? t("Not connected: {0}", c.error) : t("Not connected to {0}", c.server)]
    : badModel(c) ? ["warn", badModel(c)] : c.user ? ["on", t("Connected to {0}", c.server)] : ["warn", t("Not connected or not signed in")];
  const model = p.model;
  const at = p.found || model;
  return [
    keep("connection state", [dot, how], () => el("p", { class: `connection-state s-${{ on: "ok", off: "bad" }[dot] || "warn"}`, role: "status" }, el("span", { class: `dot ${dot}` }), el("span", {}, how))),
    keep("connection server", [p.server, isOff(c)], () => serverForm(p.server, isOff(c))),
    model ? keep("connection model", [at.url, at.models, model.url, model.strong, model.fast], () => modelForms(model, at))
      : c.connected && !p.loading && !p.choosesModel ? keep("connection model", 0, () => el("p", { class: "hint" }, c.demo ? t("To choose a model, leave demo mode and connect to a server of this computer.") : t("Whoever takes care of this server chooses its model."))) : null,
    model && model.context ? keep("connection context", [model.context, model.max_output_tokens], () => el("p", { class: "hint" }, t("This model takes {0} tokens at a time. Its answers have up to {1}.", numbers(model.context), numbers(model.max_output_tokens)))) : null,
    p.saved ? keep("connection saved", 0, () => el("p", { class: "with-icon s-ok", role: "status" }, icon("check"), t("Saved. The first answer may take a few minutes, while the model loads."))) : null,
  ];
}

function serverForm(server, off) {
  const save = el("button", { type: "submit", class: off ? "small" : "secondary small" }, t("Save and connect"));
  const input = el("input", { type: "url", value: server, required: true, spellcheck: "false", oninput: () => save.classList.toggle("secondary", !off && input.value === server) });
  return el("form", { onsubmit: submits(() => post("server", { url: input.value })) },
    el("h4", {}, t("Patogramer server")), el("label", {}, t("Address"), input),
    el("p", { class: "hint" }, t("https:// for a server of your company; http:// only for this computer.")),
    el("div", { class: "row" }, save, button(t("Check the connection"), () => post("diagnose"), { class: "secondary small" })));
}

/** Where the model is, and which one of those there. `at` is the last place where they were looked for. */
function modelForms(model, at) {
  const mine = at.url === model.url;
  const names = [...new Set([...(mine ? [model.strong, model.fast] : []), ...at.models].filter(Boolean))];
  const use = el("button", { type: "submit", class: "small", disabled: !names.length }, t("Use this model"));
  const url = el("input", { type: "url", value: at.url, required: true, spellcheck: "false", oninput: () => { use.disabled = url.value !== at.url; } });
  const options = (chosen) => names.map((name) => el("option", { value: name, selected: name === chosen }, name));
  const strong = el("select", {}, options(model.strong));
  const fast = el("select", {}, el("option", { value: "" }, t("The same one")), options(mine ? model.fast : ""));
  return el("section", {}, el("h4", {}, t("The model")),
    el("form", { onsubmit: submits(() => post("findModels", { url: url.value })) },
      el("label", {}, t("Address of the model server"), url),
      el("div", { class: "row" }, MODEL_SERVERS.map(([name, address]) => button(name, () => post("findModels", { url: address }), { class: "secondary small", title: address })),
        el("button", { type: "submit", class: names.length ? "secondary small" : "small" }, t("Look for models")))),
    names.length ? el("form", { onsubmit: submits(() => post("saveModel", { url: at.url, strong: strong.value, fast: fast.value })) },
      el("label", {}, t("Model"), strong),
      el("label", {}, t("Fast model, for simple things"), fast),
      use) : el("p", { class: "hint" }, t("There are no models there yet: look for them, or download one in the model server.")));
}

/** What a form does when it is sent, instead of loading another page. */
const submits = (action) => (e) => {
  e.preventDefault();
  action();
};
