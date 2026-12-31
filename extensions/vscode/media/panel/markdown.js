import { post } from "./bridge.js";
import { codeBlock } from "./code.js";
import { el, link } from "./dom.js";
import { t } from "./i18n.js";

/** A file named in a message: a click opens it. */
export const fileLink = (e, name, ...content) => link(content.length ? content : name, () => post("openLink", { id: e.id, text: name }), { class: "file-link", title: t("Open {0}", name) });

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
export function markdown(text, e) {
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

export function inline(text, e) {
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
