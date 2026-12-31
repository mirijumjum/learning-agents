using Newtonsoft.Json;

namespace DevFactory.Core;

/// <summary>The MCP servers of the developer, as tools of the agent.</summary>
internal static class AgentServers
{
    /// <summary>The developer's MCP servers that the company allows. One that fails does not stop the task.</summary>
    public static async Task<IReadOnlyList<McpServer>> ConnectAsync(
        IReadOnlyDictionary<string, McpSettings> configured, IReadOnlyList<string> allowed, Action<string> did, CancellationToken ct)
    {
        var connected = await Task.WhenAll(configured.Select(async pair =>
        {
            var (name, settings) = (pair.Key, pair.Value);
            if (!settings.IsAllowed(allowed))
            {
                did(T("{0} is not used: your company's server does not allow “{1}”", name, settings.Describe()));
                return null;
            }
            try
            {
                var server = await McpServer.ConnectAsync(name, settings, ct);
                did(T("Connected to {0} ({1} tools)", name, server.Tools.Count));
                return server;
            }
            catch (Exception ex)
            {
                did(T("{0} could not be started: {1}", name, ex.Message));
                return null;
            }
        }));
        return connected.OfType<McpServer>().ToList();
    }

    /// <summary>Adds their tools to <paramref name="box"/>: each use is asked for.</summary>
    public static void AddTools(Toolbox box, AgentTools tools, IReadOnlyDictionary<string, McpTool> external)
    {
        foreach (var pair in external)
        {
            var (server, tool, _) = pair.Value;
            box.Tools[pair.Key] = async (args, _, stop) =>
            {
                await tools.AllowAsync(new PermissionRequest("external", T("Use {0} of {1}", tool, server.Name), args.ToString(Formatting.Indented), $"{server.Name}/{tool}"));
                return await server.CallAsync(tool, args, stop);
            };
        }
    }
}
