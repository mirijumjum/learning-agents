using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace DevFactory.Core;

/// <summary>The JSON contract of the DevFactory server (snake_case on the wire), as in extensions/vscode models.ts.</summary>
public static class Json
{
    public static readonly JsonSerializerSettings Wire = new()
    {
        ContractResolver = new DefaultContractResolver { NamingStrategy = new SnakeCaseNamingStrategy() },
        NullValueHandling = NullValueHandling.Ignore,
        DateParseHandling = DateParseHandling.None,
    };

    /// <summary>What the panel draws and the saved conversations (camelCase).</summary>
    public static readonly JsonSerializerSettings Panel = new()
    {
        ContractResolver = new DefaultContractResolver { NamingStrategy = new CamelCaseNamingStrategy() },
        NullValueHandling = NullValueHandling.Ignore,
        DateParseHandling = DateParseHandling.None,
    };
}

/// <summary>How to sign in with the company account (OpenID Connect).</summary>
public sealed record SignInInfo(string Issuer, string AuthorizeUrl, string TokenUrl, string ClientId, string Scopes, string RedirectUri);

/// <param name="Mode">Which models answer: "demo", "local" or "palantir".</param>
/// <param name="Auth">How to identify yourself: "company" (sign-in), "token" (API token) or "none".</param>
/// <param name="SignIn">Present when developers sign in with their company account.</param>
/// <param name="Features">Optional abilities, such as "ask_stream" (answers sent as they are written).</param>
/// <param name="GuideChars">Characters of code to send at a time for the project guide (servers with "project_guide").</param>
/// <param name="ToolChars">Characters the results of the tools may add up to in a message (servers with "tools").</param>
/// <param name="McpAllowed">The MCP servers the company allows: the beginning of a command or an address, or "*" (servers with "agent").</param>
public sealed record ServerInfo(
    string Name, string Version, string Mode, string Auth, bool Enabled, IReadOnlyList<string>? Kinds = null, SignInInfo? SignIn = null,
    IReadOnlyList<string>? Features = null, int? GuideChars = null, int? ToolChars = null, IReadOnlyList<string>? McpAllowed = null)
{
    public bool Can(string feature) => Features?.Contains(feature) == true;
}

public sealed record WhoAmI(string User, string Auth, string Mode, IReadOnlyDictionary<string, string>? Models);

public sealed record SourceFile(string Path, string Content);

public sealed record Selection(string Path, string Text, int StartLine, int EndLine);

public sealed record Round(string Instruction, string Summary);

/// <summary>Something the model wants to look at or do in the project (see Toolbox).</summary>
public sealed record ToolCall(string Id, string Name, JObject Arguments);

/// <summary>What a call found.</summary>
public sealed record CallResult(string Id, string Text);

/// <summary>What the model asked for once, and what was found.</summary>
public sealed record ToolStep(string Text, IReadOnlyList<ToolCall> Calls, IReadOnlyList<CallResult> Results);

/// <summary>The tools a request offers, and what was done with them so far (servers with "tools").</summary>
public abstract record ToolRequest
{
    public IReadOnlyList<string>? Tools { get; init; }

    public IReadOnlyList<ToolStep>? Steps { get; init; }

    /// <summary>No more calls: it has to answer now.</summary>
    public bool? Last { get; init; }

    /// <summary>Files it read whole, so it may change them.</summary>
    public IReadOnlyList<SourceFile>? Opened { get; init; }
}

public sealed record ToolUse : ToolRequest
{
    /// <summary>The request with these tools and steps.</summary>
    public T In<T>(T request) where T : ToolRequest => (T)((ToolRequest)request with { Tools = Tools, Steps = Steps, Last = Last, Opened = Opened });
}

/// <summary>An answer of the model that may ask for tools instead.</summary>
public interface IToolReply
{
    int Tokens { get; }

    /// <summary>Instead of an answer: what the model wants to look at first.</summary>
    IReadOnlyList<ToolCall>? Calls { get; }
}

/// <param name="Guide">Notes about the whole project (see ProjectGuide).</param>
public record AskRequest(string Question, IReadOnlyList<SourceFile> Files, Selection? Selection = null, string? Guide = null) : ToolRequest;

/// <summary>A tool of an MCP server, as it is described to the model.</summary>
public sealed record ExternalTool(string Name, string Description, JObject Parameters);

/// <summary>One turn of the agent mode: the task, and the tools that only the agent has (servers with "agent").</summary>
/// <param name="Environment">The system, the shell and how the project is checked.</param>
/// <param name="External">Tools of the developer's MCP servers.</param>
public sealed record AgentRequest(
    string Question, IReadOnlyList<SourceFile> Files, Selection? Selection, string? Guide, string Environment, IReadOnlyList<ExternalTool> External)
    : AskRequest(Question, Files, Selection, Guide);

public sealed record AskResponse(string Answer, int Tokens, IReadOnlyList<ToolCall>? Calls = null) : IToolReply;

public sealed record ProposeRequest(
    string Instruction, string Kind, IReadOnlyList<SourceFile> Files, Selection? Selection, IReadOnlyList<Round> History, string? Guide = null) : ToolRequest;

/// <param name="Action">create, modify or delete</param>
public sealed record Change(string Path, string Action, string Content, string Diff);

public sealed record Proposal(string Summary, IReadOnlyList<Change> Changes, int Tokens, IReadOnlyList<ToolCall>? Calls = null) : IToolReply;

public sealed record ReviewRequest(string Diff, string Request, IReadOnlyList<SourceFile> Files);

public sealed record Finding(string Path, int Line, string Severity, string Message);

public sealed record Review(string Summary, IReadOnlyList<Finding> Findings, int Tokens);

/// <summary>Asks for one part of the project guide: the notes of some files ("area"), or the page about the whole project ("overview").</summary>
public sealed record GuideRequest(string Part, string Name, IReadOnlyList<SourceFile> Files);

public sealed record GuidePart(string Text, int Tokens);

public sealed record JobRequest(string Prompt, IReadOnlyList<string>? Languages);

public sealed record JobSummary(string Id, string Status, string? Created = null, string? Finished = null, string? Prompt = null, string? Error = null);

public sealed record JobList(IReadOnlyList<JobSummary> Jobs);

public sealed record Job(
    string Id, string Status, string? Created, string? Started, string? Finished, string? Prompt,
    IReadOnlyList<string>? Progress, string? Error, JObject? Result);

public static class Kinds
{
    public static readonly string[] All = ["edit", "tests", "fix", "refactor", "document"];
}
