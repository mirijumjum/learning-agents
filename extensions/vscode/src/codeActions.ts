import * as vscode from "vscode";
import { t } from "./core/i18n";

/** What the lightbulb sends: the error, where it is and what reported it. */
export interface DiagnosticRequest {
  uri: vscode.Uri;
  range: vscode.Range;
  message: string;
  source?: string;
  code?: string;
  explain?: boolean;
}

function codeOf(diagnostic: vscode.Diagnostic): string | undefined {
  const code = diagnostic.code;
  if (code === undefined) {
    return undefined;
  }
  return typeof code === "object" ? String(code.value) : String(code);
}

const short = (text: string) => {
  const line = text.split("\n")[0].trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

/** "DevFactory: fix …" and "explain …" in the lightbulb of every error and warning. */
export class DiagnosticActions implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];

  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    if (document.uri.scheme !== "file") {
      return [];
    }
    const diagnostics = context.diagnostics
      .filter((d) => d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning)
      .slice(0, 2);
    const actions: vscode.CodeAction[] = [];
    for (const diagnostic of diagnostics) {
      const request: DiagnosticRequest = {
        uri: document.uri, range: diagnostic.range, message: diagnostic.message, source: diagnostic.source, code: codeOf(diagnostic),
      };
      const fix = new vscode.CodeAction(t("DevFactory: fix “{0}”", short(diagnostic.message)), vscode.CodeActionKind.QuickFix);
      fix.diagnostics = [diagnostic];
      fix.command = { command: "devfactory.fixDiagnostic", title: fix.title, arguments: [request] };
      const explain = new vscode.CodeAction(t("DevFactory: explain “{0}”", short(diagnostic.message)), vscode.CodeActionKind.QuickFix);
      explain.diagnostics = [diagnostic];
      explain.command = { command: "devfactory.fixDiagnostic", title: explain.title, arguments: [{ ...request, explain: true }] };
      actions.push(fix, explain);
    }
    return actions;
  }
}

/** The message the panel sends for a lightbulb action (what the developer sees in the chat). */
export function diagnosticMessage(request: DiagnosticRequest): string {
  const where = [request.source, request.code].filter(Boolean).join(" ");
  const error = `${request.message.trim()}${where ? ` (${where})` : ""}`;
  const line = request.range.start.line + 1;
  return request.explain
    ? t("Explain this error and how to fix it, line {0}: {1}", line, error)
    : t("Fix this error, line {0}: {1}", line, error);
}
