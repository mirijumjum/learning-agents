// The window shows answers, code and icons as the panel of the extensions does: with its own files.
const fs = require("node:fs");
const path = require("node:path");

const from = path.join(__dirname, "..", "vscode", "media", "panel");
const to = path.join(__dirname, "out", "panel");
const FILES = ["bridge.js", "code.js", "dom.js", "i18n.js", "icons.js", "markdown.js", "state.js", "styles/base.css", "styles/code.css", "styles/markdown.css"];

fs.rmSync(to, { recursive: true, force: true });
fs.mkdirSync(path.join(to, "styles"), { recursive: true });
FILES.forEach((file) => fs.copyFileSync(path.join(from, file), path.join(to, file)));
