using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace Patogramer.Core;

/// <summary>The JSON contract of the Patolink server (snake_case on the wire), as in extensions/vscode models.ts.</summary>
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
    IReadOnlyList<string>? Features = null, int? GuideChars = null, int? ToolChars = null, IReadOnlyList<string>? McpAllowed = null,
    string? ModelState = null)
{
    public bool Can(string feature) => Features?.Contains(feature) == true;
}

/// <summary>The local model of a server of this computer (servers with "model_settings").</summary>
/// <param name="State">ok, down, missing (its server does not have it) or empty (not known)</param>
/// <param name="Models">Those its model server has.</param>
/// <param name="Context">The tokens it takes, or 0 if it is not known.</param>
public sealed record ModelSettings(string Mode, string Url, string Strong, string Fast, string State, IReadOnlyList<string> Models, int Context, int MaxOutputTokens);

/// <summary>The models of a model server.</summary>
public sealed record FoundModels(string Url, IReadOnlyList<string> Models);

/// <summary>The tokens somebody may use in a month, and those already used.</summary>
public sealed record Allowance(long Tokens, long Used);

/// <summary>The limit of a person of the team. 0 tokens: no limit.</summary>
public sealed record PersonLimit(string User, long Tokens, long Used);

/// <param name="Allowance">Null without a limit, or in old servers.</param>
/// <param name="Manager">May see what everybody uses, and change what others wrote for the team.</param>
/// <param name="Extensions">The versions of the extensions that came with the server.</param>
public sealed record WhoAmI(
    string User, string Auth, string Mode, IReadOnlyDictionary<string, string>? Models, bool Manager = false, Allowance? Allowance = null, Releases? Extensions = null);

/// <param name="Notes">What is new, by language.</param>
public sealed record Release(string Version, IReadOnlyDictionary<string, IReadOnlyList<string>> Notes);

/// <param name="Url">Where the company has them to download; may be empty.</param>
public sealed record Releases(Release? VisualStudio = null, string? Url = null);

/// <summary>What somebody thinks of an answer: it is only counted, by kind of work (servers with "feedback").</summary>
/// <param name="Kind">What was asked for: "ask", "agent", "review"...</param>
/// <param name="Good">Null takes back what they said.</param>
/// <param name="Before">What they had said until now.</param>
public sealed record Rating(string Kind, bool? Good, bool? Before);

/// <summary>How the answers to a kind of work were rated.</summary>
public sealed record KindRatings(string Kind, int Good, int Bad);

public sealed record SourceFile(string Path, string Content);

public sealed record Selection(string Path, string Text, int StartLine, int EndLine);

public sealed record Round(string Instruction, string Summary);

/// <summary>Something the model wants to look at or do in the project (see Toolbox).</summary>
public sealed record ToolCall(string Id, string Name, JObject Arguments);

/// <summary>What a call found.</summary>
/// <param name="Image">A screenshot, a JPEG in base64 (servers with "screenshots").</param>
public sealed record CallResult(string Id, string Text, string? Image = null);

/// <summary>What the model asked for once, and what was found.</summary>
public sealed record ToolStep(string Text, IReadOnlyList<ToolCall> Calls, IReadOnlyList<CallResult> Results);

/// <summary>What every request to a model may say about itself.</summary>
public abstract record ModelRequest
{
    /// <summary>The name of the project, for the rules of the team that are only for it.</summary>
    public string? Project { get; init; }

    /// <summary>What it is for, when the request does not tell: "commit", "pr" or "helper". The server counts it as that.</summary>
    public string? Activity { get; init; }

    /// <summary>The model that answers, "strong" or "fast", if the developer chose one (servers with "model_choice").</summary>
    public string? Model { get; init; }
}

/// <summary>The tools a request offers, and what was done with them so far (servers with "tools").</summary>
public abstract record ToolRequest : ModelRequest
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

/// <summary>Asks to sum up the first steps of a task, that no longer fit (servers with "agent_summary").</summary>
public sealed record SummaryRequest(string Question, IReadOnlyList<ToolStep> Steps) : ModelRequest;

public sealed record Summary(string Text, int Tokens);

public sealed record AskResponse(string Answer, int Tokens, IReadOnlyList<ToolCall>? Calls = null) : IToolReply;

public sealed record ProposeRequest(
    string Instruction, string Kind, IReadOnlyList<SourceFile> Files, Selection? Selection, IReadOnlyList<Round> History, string? Guide = null) : ToolRequest
{
    /// <summary>The server also sends what the model writes, as it does.</summary>
    public bool? Stream { get; init; }
}

/// <param name="Action">create, modify or delete</param>
public sealed record Change(string Path, string Action, string Content, string Diff);

public sealed record Proposal(string Summary, IReadOnlyList<Change> Changes, int Tokens, IReadOnlyList<ToolCall>? Calls = null) : IToolReply
{
    /// <summary>What the agent leaves that is not text. The server never sends any.</summary>
    [JsonIgnore]
    public IReadOnlyList<DocumentChange> Documents { get; init; } = [];
}

public sealed record ReviewRequest(string Diff, string Request, IReadOnlyList<SourceFile> Files) : ModelRequest;

public sealed record Finding(string Path, int Line, string Severity, string Message);

public sealed record Review(string Summary, IReadOnlyList<Finding> Findings, int Tokens);

/// <summary>Asks for one part of the project guide: the notes of some files ("area"), or the page about the whole project ("overview").</summary>
public sealed record GuideRequest(string Part, string Name, IReadOnlyList<SourceFile> Files);

public sealed record GuidePart(string Text, int Tokens);

/// <summary>A rule or a command of the team.</summary>
/// <param name="Kind">rule or command</param>
/// <param name="Project">Only for this project; empty for all of them.</param>
/// <param name="Mode">Of a command: the mode it runs in.</param>
/// <param name="Editable">This developer may change it.</param>
public sealed record TeamItem(string Kind, string Name, string Text, string Project = "", string Mode = "", string Author = "", string Updated = "", bool Editable = false);

public sealed record TeamItems(IReadOnlyList<TeamItem> Items);

public sealed record KindUsage(string Kind, int Messages, long Tokens);

public sealed record DayUsage(string Day, long Tokens);

public sealed record PersonUsage(string User, string Last, int Messages, long Tokens, IReadOnlyList<KindUsage> Kinds, IReadOnlyList<DayUsage> Days);

/// <summary>The tokens used between two days.</summary>
/// <param name="Kinds">What they were used for, the most used first.</param>
/// <param name="Users">Each person, for the managers.</param>
/// <param name="Allowance">One's own limit.</param>
/// <param name="Ratings">For the managers: how the answers were rated.</param>
/// <param name="Limit">For the managers: of whoever has none of their own (null: there is none). <paramref name="Limits"/>: of those who have.</param>
public sealed record UsageReport(
    string From, string To, int Messages, long Tokens, IReadOnlyList<KindUsage> Kinds, IReadOnlyList<DayUsage> Days, IReadOnlyList<PersonUsage>? Users = null,
    Allowance? Allowance = null, long? Limit = null, IReadOnlyList<PersonLimit>? Limits = null, IReadOnlyList<KindRatings>? Ratings = null);

public sealed record WeekTotals(int Messages, long Tokens, int People);

/// <summary>A week next to the one before, for the managers (servers with "summary").</summary>
/// <param name="Near">Who has used most of their limit of this month.</param>
public sealed record WeekSummary(
    string From, string To, int Messages, long Tokens, int People, IReadOnlyList<KindUsage> Kinds, WeekTotals Before,
    IReadOnlyList<KindRatings> Ratings, IReadOnlyList<PersonLimit> Near);

/// <param name="Seconds">On average; <paramref name="Waited"/>, of them, waiting for a turn.</param>
public sealed record KindStatus(string Kind, int Ok, int Failed, double Seconds, double Waited);

/// <param name="Reserve">How many times the reserve model answered instead of it.</param>
public sealed record ModelStatus(string Model, int Ok, int Failed, double Seconds, int Reserve);

public sealed record HourStatus(string Hour, int Ok, int Failed);

/// <summary>How the server is doing since it started, for the managers (servers with "status").</summary>
/// <param name="Running">Right now: being answered. <paramref name="Waiting"/>: waiting for a turn. <paramref name="Jobs"/>: full tasks in the queue.</param>
/// <param name="Hours">The last 24, the oldest first.</param>
public sealed record ServerStatus(
    string Since, int Running, int Waiting, int Jobs, IReadOnlyList<KindStatus> Kinds, IReadOnlyList<ModelStatus> Models, IReadOnlyList<HourStatus> Hours);

/// <summary>Asks for the text at the cursor (servers with "complete").</summary>
/// <param name="Context">Code of other files that may help; <paramref name="Edits"/>, what the developer has just changed. Older servers ignore them.</param>
public sealed record CompleteRequest(string Path, string Before, string After, IReadOnlyList<Snippet>? Context = null, IReadOnlyList<RecentEdit>? Edits = null);

public sealed record Snippet(string Path, string Text);

public sealed record RecentEdit(string Path, string Before, string After);

/// <summary>Asks what else to change after some edits (servers with "next_edit"). <paramref name="Line"/> is that of the caret, from 0.</summary>
public sealed record NextEditRequest(string Path, string Text, int Line, IReadOnlyList<RecentEdit> Edits);

/// <summary>Lines [Line, Line + Old.Count) become <paramref name="New"/>. Without <paramref name="Old"/> there is nothing to suggest.</summary>
public sealed record NextEdit(int Line, IReadOnlyList<string>? Old, IReadOnlyList<string>? New, int Tokens);

public sealed record Completion(string Text, int Tokens);

public static class Kinds
{
    public static readonly string[] All = ["edit", "tests", "fix", "refactor", "document"];
}
