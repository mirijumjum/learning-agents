// The MCP servers of the developer, as tools of the agent.
import { AgentTools } from "../core/agentTools";
import { t } from "../core/i18n";
import { describeMcp, externalTools, isAllowed, McpServer, McpSettings } from "../core/mcp";
import { Toolbox } from "../core/toolbox";
import { describe, settings } from "../host";

/** The developer's MCP servers that the company allows. One that fails does not stop the task. */
export async function connectServers(allowed: string[], did: (what: string) => void, signal: AbortSignal): Promise<McpServer[]> {
  const connected = await Promise.all(Object.entries(settings().mcpServers).map(async ([name, server]: [string, McpSettings]) => {
    if (!isAllowed(server, allowed)) {
      did(t("{0} is not used: your company's server does not allow “{1}”", name, describeMcp(server)));
      return undefined;
    }
    try {
      const connection = await McpServer.connect(name, server, signal);
      did(t("Connected to {0} ({1} tools)", name, connection.tools.length));
      return connection;
    } catch (error) {
      did(t("{0} could not be started: {1}", name, describe(error)));
      return undefined;
    }
  }));
  return connected.filter((server) => server !== undefined);
}

/** Adds their tools to `box`: each use is asked for. */
export function addExternalTools(box: Toolbox, tools: AgentTools, external: ReturnType<typeof externalTools>, signal: AbortSignal): void {
  for (const [name, { server, tool }] of external) {
    box.tools[name] = async (args) => {
      await tools.allow({ kind: "external", key: `${server.name}/${tool}`, title: t("Use {0} of {1}", tool, server.name), detail: JSON.stringify(args, null, 2) });
      return server.call(tool, args, signal);
    };
  }
}
