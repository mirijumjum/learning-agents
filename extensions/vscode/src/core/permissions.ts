// What the agent may do without asking. With "ask", the developer says yes to each thing, and may say yes for good;
// with "auto" nobody is asked, so what could do harm beyond the copy of the project is refused.

export type Autonomy = "ask" | "auto";

export interface PermissionRequest {
  /** "edit" changes a file of the copy; "command" runs something; "external" uses a tool of an MCP server; "note" writes a note of the project; "page" reads a web page. */
  kind: "edit" | "command" | "external" | "note" | "page";
  /** What it wants, in the developer's words. */
  title: string;
  /** Why, in the model's words. */
  reason?: string;
  /** Exactly what would run or change. */
  detail: string;
  /** Names what "always" allows: this very command, this very tool. */
  key: string;
  /** The project's check: the developer chose that command, so it is not looked at for risks. */
  chosen?: boolean;
  /** Why it deserves a second look, when it is known. That of a command is worked out here. */
  risk?: string;
}

export type Answer = "once" | "always" | "no";

/** Asks the developer. `always` is not offered for what could do harm. */
export type AskPermission = (request: PermissionRequest, options: { always: boolean; risk: string | undefined }) => Promise<{ answer: Answer; comment?: string }>;

const RISKS: Array<[RegExp, string]> = [
  [/\bgit\b[^&|;]*\b(push|remote)\b/i, "it publishes or connects to a repository"],
  [/\b(npm|pnpm|yarn|cargo|poetry|gem|vsce|ovsx)\b[^&|;]*\bpublish\b|\btwine\s+upload\b|\bnuget\b[^&|;]*\bpush\b|\bdocker\b[^&|;]*\bpush\b|\bgh\s+(pr|release|repo|api|workflow|secret)\b/i, "it publishes something"],
  [/(^|[&|;(]\s*)(kubectl|helm|terraform|pulumi|ansible|aws|az|gcloud|ssh|scp|rsync|ftp|sftp)\b/i, "it reaches other systems"],
  [/(^|[&|;(]\s*)(sudo|runas|su|doas|gsudo)\b|-Verb\s+RunAs/i, "it asks for administrator rights"],
  [/(^|[&|;(]\s*)(shutdown|reboot|mkfs|diskpart|fdisk|reg|regedit|schtasks|crontab|setx|systemctl|sc|bcdedit|cipher|vssadmin|icacls|takeown|chown)(\.exe)?(\s|$)|\bformat\s+[a-z]:/i, "it changes this computer"],
  [/\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|bitsadmin|certutil)\b/i, "it downloads or sends data"],
  [/\b(iex|invoke-expression|encodedcommand)\b|-enc\b|\|\s*(sh|bash|zsh|cmd|powershell|pwsh|python|node)\b/i, "it runs code that cannot be read here"],
  [/\bgit\s+clean\b|\b(rm|rmdir|rd|del|erase|remove-item|ri)\b[^&|;]*(\s["']?([a-z]:|~|\\|\/(?![a-z]\b)|\$|%)|\.\.)/i, "it could delete things outside the copy of the project"],
  [/(^|[\s"'=>])(~[\\/]|\$home\b|%userprofile%|%appdata%|\$env:|\/etc\/|\/home\/|\/users\/|[a-z]:[\\/])/i, "it uses files outside the copy of the project"],
  [/(^|[\s"'=\\/])(\.ssh|\.aws|\.env|\.npmrc|\.netrc|id_rsa|credentials)\b/i, "it touches files that may hold secrets"],
];

/** Why a command deserves a second look. A help, not a barrier: a program can do anything the developer can. */
export function riskOf(command: string): string | undefined {
  return RISKS.find(([pattern]) => pattern.test(command))?.[1];
}

/** The variables a command gets: those of VS Code, without the ones that look like credentials. */
export function safeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !/(token|secret|passw(or)?d|credential|api_?key|private_?key|access_?key)/i.test(name)));
}

export class Permissions {
  private editsAllowed = false;
  /** Helpers work at the same time, but the developer is asked for one thing at a time. */
  private asking: Promise<unknown> = Promise.resolve();

  constructor(
    readonly autonomy: Autonomy,
    private readonly ask: AskPermission,
    /** What the developer allowed for good in this project. */
    private readonly remembered: { has(key: string): boolean; add(key: string): void },
  ) {}

  /** Undefined if it may go on, or what to tell the model. */
  refusal(request: PermissionRequest): Promise<string | undefined> {
    const answer = this.asking.then(() => this.decide(request));
    this.asking = answer.catch(() => undefined);
    return answer;
  }

  private async decide(request: PermissionRequest): Promise<string | undefined> {
    const risk = request.kind === "command" && !request.chosen ? riskOf(request.detail) : request.risk;
    if (this.autonomy === "auto") {
      if (request.kind === "page") {
        // Never without the developer's yes: here, the one they gave for good to that site.
        return !risk && this.remembered.has(`page:${request.key}`) ? undefined : "Refused: the developer has not allowed this site, and nobody is being asked now. Go on without it, and say in the final answer which page you needed.";
      }
      return risk ? `Refused: ${risk}, and nobody is being asked for permission. Do it another way within the project, or tell the developer to run it.` : undefined;
    }
    const key = `${request.kind}:${request.key}`;
    if (request.kind === "edit" ? this.editsAllowed : !risk && this.remembered.has(key)) {
      return undefined;
    }
    const { answer, comment } = await this.ask(request, { always: !risk && request.kind !== "note", risk });
    if (answer === "always" && request.kind === "edit") {
      this.editsAllowed = true;
    } else if (answer === "always" && !risk) {
      this.remembered.add(key);
    }
    return answer === "no"
      ? `The developer said no.${comment ? ` They say: ${comment}` : ""} Do not try to get it another way.`
      : undefined;
  }
}
