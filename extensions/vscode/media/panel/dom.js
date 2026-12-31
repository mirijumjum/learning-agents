/** el("div", {class: "x", onclick: f}, child, "text", ...) */
export function el(tag, attrs, ...children) {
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

export const button = (label, onclick, attrs) => el("button", Object.assign({ type: "button", onclick }, attrs || {}), label);
export const link = (label, onclick, attrs) => el("a", Object.assign({ href: "#", onclick: (e) => { e.preventDefault(); onclick(); } }, attrs || {}), label);
