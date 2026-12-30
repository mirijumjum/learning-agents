// How closely a change deserves to be looked at, so the delicate ones go first. By simple rules that can be read here: a
// help to choose the order, not a judgement of the code.
import { isDocument } from "./documents";
import { DiffOp, diffLines } from "./lineDiff";
import type { ChangeAction } from "./models";
import { isTestFile } from "./relatedTests";
import { isSensitive } from "./workspace";

export type RiskLevel = "high" | "normal" | "low";
export type RiskReason = "security" | "money" | "data" | "commands" | "deleted" | "settings" | "docs" | "tests" | "comments";

export interface Risk {
  level: RiskLevel;
  reason?: RiskReason;
}

/** Words of a line, alone or inside a name: "price" is in unitPrice, total_price and PRICE, but not in priceless. */
function asWords(...words: string[]): RegExp {
  const capital = words.map((word) => word[0].toUpperCase() + word.slice(1));
  return new RegExp(`((?<![A-Za-z])(${words.join("|")})|(${capital.join("|")}))s?(?![a-z]|Of[A-Z])|(?<![A-Z])(${words.join("|").toUpperCase()})(?![A-Z]{2})`);
}

const PATHS: Array<[RegExp, RiskReason]> = [
  [/(^|[/_.-])(auth(?!or(?!i[sz]))|oauth|login|signin|security|permissions?|crypto|password)/i, "security"],
  [/(^|[/_.-])migrations?[/_.-]|\.sql$/i, "data"],
  [/(^|[/_.-])(payments?|billing|invoices?|checkout)/i, "money"],
];
const LINES: Array<[RegExp, RiskReason]> = [
  [/passw(or)?d|\bsecret(?!ar)|api_?key|(access|auth|bearer|refresh)_?token|encrypt|decrypt|authori[sz]|authenticat|(check|has|grant|require|revoke|deny|allow)\w{0,20}permissions?(?![a-z])|verify_?(ssl|cert)/i, "security"],
  [/\b(drop|truncate|alter)\s+(table|column|database)\b|\bdelete\s+from\b|(File|Directory)\.Delete\(|\brm\s+-\w*r|\b(rmSync|unlinkSync|unlink|rmtree|deleteMany|DropTable|DropColumn)\(/i, "data"],
  [/(?<![.\w])(eval|exec|execSync|spawn|spawnSync|system|popen)\(|\b(child_process|cp|os|getRuntime\(\))\.(exec|execSync|spawn|spawnSync|system|popen)\(|Process\.Start\(|subprocess\.|innerHTML\b/, "commands"],
  [asWords("price", "amount", "currency", "vat", "discount", "invoice", "payment", "precio", "importe", "iva", "descuento", "factura"), "money"],
];
/** How something looks, whatever its name says. */
const STYLE = /\.(css|scss|sass|less|svg)$/i;
const DOCS = /\.(md|markdown|txt|rst|adoc)$/i;
const COMMENT = /^\s*(\/\/|\/\*|\*|#(?!\s*(include|define|if|else|endif|pragma|region|nullable)\b)|<!--|--\s|'''|""")/;
const ORDER: Record<RiskLevel, number> = { high: 0, normal: 1, low: 2 };

export function riskOf(path: string, action: ChangeAction, before: string | undefined, after: string | undefined): Risk {
  if (DOCS.test(path)) {
    return { level: "low", reason: "docs" };
  }
  if (isSensitive(path)) {
    return { level: "high", reason: "settings" };
  }
  if (isTestFile(path)) {
    return action === "delete" ? { level: "high", reason: "deleted" } : { level: "low", reason: "tests" };
  }
  if (action === "delete") {
    return { level: "high", reason: "deleted" };
  }
  if (isDocument(path)) {
    return { level: "normal" };
  }
  const changed = diffLines(before, after).filter((op: DiffOp) => op.kind !== " " && op.text.trim());
  if (action === "modify" && changed.every((op) => COMMENT.test(op.text))) {
    return { level: "low", reason: "comments" };
  }
  if (STYLE.test(path)) {
    return { level: "normal" };
  }
  const reason = PATHS.find(([pattern]) => pattern.test(path))?.[1] ?? LINES.find(([pattern]) => changed.some((op) => !COMMENT.test(op.text) && pattern.test(op.text)))?.[1];
  return reason ? { level: "high", reason } : { level: "normal" };
}

/** The delicate ones first and the trivial ones last; those alike, as they were. */
export function byRisk<T extends { risk: Risk }>(changes: T[]): T[] {
  return [...changes].sort((a, b) => ORDER[a.risk.level] - ORDER[b.risk.level]);
}
