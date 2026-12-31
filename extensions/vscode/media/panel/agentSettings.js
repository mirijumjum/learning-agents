import { post } from "./bridge.js";
import { modelChoice, permissionChoice } from "./choices.js";
import { button, el } from "./dom.js";
import { compact, t } from "./i18n.js";
import { icon } from "./icons.js";
import { render } from "./redraw.js";
import { ui } from "./state.js";
import { toggleChip } from "./widgets.js";

/** How the agent works: who decides and how much it puts into the task, and the details for who wants them. */
export function agentSettings(s) {
  const usual = s.agentEstimate;
  return el("div", { class: "agent-settings", role: "group", "aria-label": t("How the agent works") },
    permissionChoice(s),
    levelChoice(s),
    button(icon("tune"), () => {
      ui.tuning = !ui.tuning;
      render();
    }, { class: `chip extra tune ${ui.tuning ? "on" : "off"}`, title: t("Details: choose each thing yourself"), "aria-label": t("Details: choose each thing yourself"), "aria-expanded": String(ui.tuning) }),
    usual ? el("span", { class: "hint usual", title: t("What your latest {0} tasks with this level took in this project. A larger one takes more.", usual.tasks) },
      t("usually {0}–{1} tokens, {2}", compact(usual.tokens[0]), compact(usual.tokens[1]), usual.time)) : null,
    ui.tuning ? agentDetails(s) : null);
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
  const limits = [...new Set([250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, s.agentMaxTokens])].sort((a, b) => a - b);
  return el("div", { class: "agent-details" },
    modelChoice(s, "agentModel", s.agentModel),
    s.agentPlan.available && s.agentPermissions === "ask" ? toggleChip(s.agentPlan.on, t("plan first"), s.agentPlan.on ? t("The agent shows you its plan and waits for your yes before it changes anything (click to let it start at once)") : t("The agent starts at once (click to see its plan first)"), () => post("agentPlan", { value: !s.agentPlan.on })) : null,
    toggleChip(s.agentReview, t("reviews itself"), s.agentReview ? t("Before it finishes, it reviews its own changes and fixes what it finds: it uses more tokens (click to skip it)") : t("It finishes without reviewing its changes (click to make it review them)"), () => post("setting", { name: "agentReview", value: !s.agentReview })),
    toggleChip(s.agentTestFirst, t("test first"), s.agentTestFirst ? t("It fixes a bug with a test that fails without the fix and passes with it (click to skip it)") : t("It fixes bugs without proving it with a test (click to make it prove them)"), () => post("setting", { name: "agentTestFirst", value: !s.agentTestFirst })),
    toggleChip(s.agentHelpers, t("helpers that write"), s.agentHelpers ? t("In large changes, several helpers may write at the same time: it uses more tokens (click to let only one write)") : t("Only one writes (click to share large changes among helpers)"), () => post("setting", { name: "agentHelpers", value: !s.agentHelpers })),
    s.model.available ? toggleChip(s.agentMixModels, t("each model its part"), s.agentMixModels ? t("The powerful model plans and reviews, the fast one searches and does what is simple, and the one you choose does the rest (click to use only that one)") : t("The model you choose does everything (click to let the powerful one plan and review, and the fast one search and do what is simple)"), () => post("setting", { name: "agentMixModels", value: !s.agentMixModels })) : null,
    el("select", { "aria-label": t("Tokens a task may use"), title: t("Tokens a task may use"), onchange: (e) => post("setting", { name: "agentMaxTokens", value: Number(e.target.value) }) },
      limits.map((n) => el("option", { value: String(n), selected: n === s.agentMaxTokens }, t("up to {0} tokens", compact(n))))));
}
