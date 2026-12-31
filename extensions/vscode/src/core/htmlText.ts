// What a web page says, from its HTML, in something like Markdown.
/** With less text than this, what was left out was probably the page itself. */
const MIN_TEXT = 200;

/** What a page has around its text. */
const AROUND = new Set(["nav", "footer", "aside", "svg", "noscript", "template", "iframe", "form", "button", "select", "dialog"]);
/** Their content is not HTML. */
const RAW = new Set(["script", "style", "title", "textarea"]);
const BLOCKS = new Set(["p", "div", "section", "article", "main", "header", "ul", "ol", "dl", "dt", "dd", "table", "tr", "blockquote", "figure", "figcaption", "hr", "br", "details", "summary"]);
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", copy: "©", reg: "®", trade: "™",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", bull: "•", middot: "·", rarr: "→", larr: "←", times: "×", para: "¶",
};

/** What a page says, in something like Markdown. */
export function htmlToText(html: string, base: URL): string {
  const title = new HtmlReader(/<title[^>]{0,200}>([^<]{0,500})/i.exec(html)?.[1] ?? "", base).read();
  const start = html.search(/<main[\s>]/i);
  const end = html.search(/<\/main\s*>/i);
  const main = start >= 0 && end > start ? html.slice(start, end) : html;
  const text = [() => new HtmlReader(main, base, AROUND).read(), () => new HtmlReader(html, base, AROUND).read(), () => new HtmlReader(html, base).read()]
    .reduce((found, next) => (found.length >= MIN_TEXT ? found : next()), "");
  return title && !text.includes(title) ? `# ${title}\n\n${text}` : text;
}

interface Tag {
  name: string;
  /** It closes the element. */
  ends: boolean;
  /** As it is written, up to a length. */
  text: string;
}

/** Goes over the HTML once, from tag to tag. `left` are the elements that are left out. */
class HtmlReader {
  /** What has been written, in pieces: a long page would be too slow as one text that grows. */
  private readonly out: string[] = [];
  private pre = 0;
  private link?: { at: number; href: string };
  private skipping?: { name: string; depth: number };
  private at = 0;

  constructor(private readonly html: string, private readonly base: URL, private readonly left: ReadonlySet<string> = new Set()) {}

  read(): string {
    const { html } = this;
    const lastClose = html.lastIndexOf(">");
    while (this.at < html.length) {
      const open = html.indexOf("<", this.at);
      if (open < 0 || open > lastClose) {
        this.add(html.slice(this.at));
        break;
      }
      this.add(html.slice(this.at, open));
      const tag = this.tagAt(open);
      if (tag && this.isWanted(tag)) {
        this.take(tag);
      }
    }
    return this.out.join("").split("\n").map((l) => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /** The tag that starts there, and goes on after it. Undefined: it was a comment, a mark or a loose "<". */
  private tagAt(open: number): Tag | undefined {
    const { html } = this;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      this.at = end < 0 ? html.length : end + 3;
      return undefined;
    }
    const close = html.indexOf(">", open);
    const tag = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(html.slice(open, Math.min(close, open + 40)));
    if (!tag) {
      const isMark = /[!?/]/.test(html[open + 1] ?? "");
      this.add(isMark ? "" : "<");
      this.at = isMark ? close + 1 : open + 1;
      return undefined;
    }
    this.at = close + 1;
    return { name: tag[2].toLowerCase(), ends: tag[1] === "/", text: html.slice(open, Math.min(close, open + 4000)) };
  }

  /** False for what is left out, with everything inside it, and for what is not HTML. */
  private isWanted({ name, ends }: Tag): boolean {
    const inside = this.skipping;
    if (inside?.name === name) {
      inside.depth += ends ? -1 : 1;
      this.skipping = inside.depth ? inside : undefined;
    }
    if (RAW.has(name)) {
      if (!ends) {
        const end = new RegExp(`</${name}`, "gi");
        end.lastIndex = this.at;
        this.at = end.exec(this.html)?.index ?? this.html.length;
      }
      return false;
    }
    if (inside) {
      return false;
    }
    if (this.left.has(name)) {
      if (!ends && this.html[this.at - 2] !== "/") {
        this.skipping = { name, depth: 1 };
      }
      return false;
    }
    return true;
  }

  private take({ name, ends, text }: Tag): void {
    if (/^h[1-6]$/.test(name)) {
      this.line(ends ? "\n\n" : `\n\n${"#".repeat(Number(name[1]))} `);
    } else if (name === "pre") {
      this.line("\n```\n");
      this.pre = Math.max(0, this.pre + (ends ? -1 : 1));
    } else if (name === "code" && !this.pre) {
      this.add("`");
    } else if (name === "li") {
      this.line(ends ? "\n" : "\n- ");
    } else if (name === "td" || name === "th") {
      this.add(ends ? " | " : "");
    } else if (name === "a") {
      this.takeLink(ends, text);
    } else if (BLOCKS.has(name)) {
      this.line(name === "p" ? "\n\n" : "\n");
    }
  }

  private takeLink(ends: boolean, tag: string): void {
    if (!ends) {
      this.link = { at: this.out.length, href: target(tag, this.base) };
      return;
    }
    if (!this.link) {
      return;
    }
    const { at, href } = this.link;
    const text = this.out.slice(at).join("").trim();
    if (href && text && !this.pre && !text.includes("\n")) {
      this.out.splice(at, this.out.length, `[${text}](${href})`);
    }
    this.link = undefined;
  }

  private add(text: string): void {
    if (this.skipping || !text) {
      return;
    }
    const plain = unescape(text);
    const last = this.out.at(-1);
    const words = this.pre ? plain : plain.replace(/\s+/g, " ").slice(!last || /\s/.test(last.at(-1)!) ? Number(/^\s/.test(plain)) : 0);
    if (words) {
      this.out.push(words);
    }
  }

  private line(text: string): void {
    while (!this.pre && this.out.length) {
      const last = this.out.pop()!.trimEnd();
      if (last) {
        this.out.push(last);
        break;
      }
    }
    this.out.push(text);
  }
}

/** Where a link goes, or nothing if it is only to another place of the same page. */
function target(tag: string, base: URL): string {
  const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
  try {
    const url = new URL(unescape(href?.[1] ?? href?.[2] ?? href?.[3] ?? "#"), base);
    url.hash = "";
    return /^https?:$/.test(url.protocol) && url.href !== base.href ? url.href : "";
  } catch {
    return "";
  }
}

function unescape(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (all, decimal?: string, hex?: string, name?: string) => {
    if (name) {
      return ENTITIES[name] ?? all;
    }
    const code = decimal ? Number(decimal) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}
