// The server the window talks to.
import { button, el } from "../panel/dom.js";
import { t } from "../panel/i18n.js";

let parts;

export function openServer(dialog, state, send) {
  const url = el("input", { type: "url", value: state.url, spellcheck: "false" });
  const token = el("input", { type: "password", autocomplete: "off", placeholder: state.hasToken ? t("Saved. Write another to change it.") : "" });
  const connect = (demo) => send({ type: "connect", url: url.value, token: token.value, demo });
  parts = {
    state: el("p", { role: "status" }),
    go: el("button", { type: "submit", class: "main" }, t("Connect")),
    demo: button(t("Try without a server"), () => connect(true)),
  };
  dialog.replaceChildren(el("form", { onsubmit: (e) => { e.preventDefault(); connect(false); } },
    el("h2", {}, t("Connection")),
    el("p", { class: "muted" }, t("Connect to your team's Patolink server, or try it with example answers.")),
    el("label", {}, t("Server address"), url),
    el("label", {}, t("API token (only if they gave you one)"), token),
    parts.state,
    el("div", { class: "row end" }, button(t("Cancel"), () => dialog.close()), parts.demo, parts.go)));
  dialog.onclose = () => send({ type: "cancelConnect" });
  dialog.wasConnecting = false;
  updateServer(dialog, state);
  dialog.showModal();
  url.select();
}

export function updateServer(dialog, { model, connecting, connection }) {
  if (!parts) return;
  parts.go.disabled = parts.demo.disabled = connecting;
  parts.state.textContent = connection || (connecting ? t("Connecting…") : "");
  parts.state.className = connecting ? "muted" : "error";
  if (dialog.open && dialog.wasConnecting && !connecting && model) dialog.close();
  dialog.wasConnecting = connecting;
}
