using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>A step of the agent's plan. <paramref name="Status"/>: pending, doing or done.</summary>
public sealed record PlanStep(string Text, string Status);

/// <summary>The command that is running now, and the end of its output.</summary>
public sealed record LiveOutput(string Command, string Output);

/// <summary>What the developer said to the agent while it worked, and whether it has read it.</summary>
public sealed record SaidMeanwhile(string Text, bool Read);

/// <param name="Size">In bytes, if it is not text.</param>
public sealed record FileChange(string Path, string Action, int Added, int Removed, int? Size = null);

/// <summary>One message of the chat, as the panel draws it and as it is saved. Each kind uses some of the fields.</summary>
public sealed class Entry
{
    public string Id { get; set; } = "";

    /// <summary>ISO 8601, UTC.</summary>
    public string Time { get; set; } = "";

    /// <summary>user or assistant</summary>
    public string Role { get; set; } = "";

    /// <summary>Of the assistant's: answer, agent, proposal, review, job, check, error or note.</summary>
    public string? Kind { get; set; }

    public string? Mode { get; set; }

    public string? Text { get; set; }

    /// <summary>The user's: written by a button ("Go on"), so it cannot be edited.</summary>
    public bool? Fixed { get; set; }

    /// <summary>The user's: the names of the files sent. A proposal's: its <see cref="FileChange"/>s.</summary>
    public JArray? Files { get; set; }

    public bool? Streaming { get; set; }

    public string? Summary { get; set; }

    /// <summary>Which conversation and round: only the latest round of the current conversation has live buttons.</summary>
    public long? Conversation { get; set; }

    public int? Round { get; set; }

    public string? Source { get; set; }

    public IReadOnlyList<Finding>? Findings { get; set; }

    /// <summary>The repository of the files.</summary>
    public string? Root { get; set; }

    /// <summary>Of a job: how it was the last time it was looked at.</summary>
    public string? Status { get; set; }

    public string? Prompt { get; set; }

    public string? Command { get; set; }

    public int? ExitCode { get; set; }

    public string? Output { get; set; }

    /// <summary>What the model looked at, or what the agent did.</summary>
    public IReadOnlyList<string>? Looked { get; set; }

    /// <summary>The agent's plan.</summary>
    public IReadOnlyList<PlanStep>? Plan { get; set; }

    public LiveOutput? Live { get; set; }

    /// <summary>What the developer said to the agent while it worked.</summary>
    public IReadOnlyList<SaidMeanwhile>? Said { get; set; }

    /// <summary>The moments the agent can go back to, by what it had just done (see <see cref="Checkpoints"/>).</summary>
    public IReadOnlyList<string>? Points { get; set; }

    /// <summary>What was checked and what to look at, when the agent finishes with changes.</summary>
    public AgentReport? Report { get; set; }

    /// <summary>What it used.</summary>
    public int? Tokens { get; set; }

    /// <summary>Of a review: the findings whose fix was asked for.</summary>
    public IReadOnlyList<int>? Asked { get; set; }

    /// <summary>Whether the developer said the answer was good; null if they said nothing.</summary>
    public bool? Rating { get; set; }

    [JsonIgnore]
    public bool IsUser => Role == "user";

    [JsonIgnore]
    public IReadOnlyList<string> FileNames => IsUser ? Files?.Select(f => (string)f!).ToList() ?? [] : [];

    [JsonIgnore]
    public IReadOnlyList<FileChange> FileChanges => IsUser ? [] : Files?.Select(f => f.ToObject<FileChange>()!).ToList() ?? [];

    public static Entry User(string mode, string text, IEnumerable<string>? files = null, string? root = null) =>
        new() { Role = "user", Mode = mode, Text = text, Files = Names(files ?? []), Root = root };

    public static Entry Assistant(string kind, string? text = null) => new() { Role = "assistant", Kind = kind, Text = text };

    public static Entry Note(string text) => Assistant("note", text);

    public static JArray Names(IEnumerable<string> names) => new(names);

    public static JArray Changes(IEnumerable<FileChange> changes) => JArray.FromObject(changes, JsonSerializer.Create(Json.Panel));

    /// <summary>The text of a message, for titles and search.</summary>
    public string AllText() => Kind switch
    {
        "proposal" => string.Join("\n", new[] { Summary ?? "" }.Concat(FileChanges.Select(f => f.Path))),
        "review" => string.Join("\n", new[] { Summary ?? "" }.Concat((Findings ?? []).Select(f => $"{f.Path}:{f.Line} {f.Message}"))),
        "check" => $"{Command}\n{Output}",
        _ => Text ?? "",
    };
}

/// <summary>A task for the agent that waits its turn. The files are read when it starts.</summary>
/// <param name="Full">With the extra context, as the model gets it.</param>
public sealed record WaitingTask(long Since, string Text, string Full, string Root, IReadOnlyList<string> Files, Selection? Selection = null, string? Active = null);

/// <summary>A conversation: its messages and a name (the first message, until it is renamed).</summary>
public sealed class ChatThread
{
    public string Id { get; set; } = "";

    /// <summary>A task of the Agent tab, instead of a chat.</summary>
    public bool Agent { get; set; }

    public WaitingTask? Waiting { get; set; }

    public string Title { get; set; } = "";

    /// <summary>Renamed by hand: the first message no longer names it.</summary>
    public bool Named { get; set; }

    public string Updated { get; set; } = "";

    /// <summary>All it has used, also in messages that are no longer kept.</summary>
    public long Tokens { get; set; }

    public List<Entry> Entries { get; set; } = [];
}

public sealed record SearchMatch(ChatThread Thread, Entry Entry, string Snippet);

/// <summary>The conversations of a solution; the newest are kept.</summary>
public sealed class ChatHistory
{
    /// <summary>4: the tasks of the agent are apart from the chats.</summary>
    private const int Version = 4;
    private static readonly Random Random = new();
    private readonly Action<string> save;
    private readonly int maxEntries;
    private readonly int maxThreads;
    private List<ChatThread> threads = [];
    private string currentId;
    private string lastChatId = "";
    private int counter;

    /// <param name="saved">What <paramref name="save"/> was given the last time, if anything.</param>
    public ChatHistory(string? saved, Action<string> save, int maxEntries = 200, int maxThreads = 50)
    {
        this.save = save;
        this.maxEntries = maxEntries;
        this.maxThreads = maxThreads;
        Saved? data = null;
        try
        {
            data = saved is null ? null : JsonConvert.DeserializeObject<Saved>(saved, Json.Panel);
        }
        catch (JsonException)
        {
            // damaged: start again
        }
        foreach (var thread in data?.Threads ?? [])
        {
            if (thread is { Id.Length: > 0, Entries: not null })
            {
                thread.Entries.RemoveAll(e => e is not { Id.Length: > 0, Role: "user" or "assistant" } or { Kind: "check", Streaming: true });
                thread.Agent |= data!.Version < Version && thread.Entries.Find(e => e.IsUser) is { Mode: "agent" or "job" };
                Trim(thread);
                foreach (var entry in thread.Entries)
                {
                    entry.Streaming = null; // Visual Studio closed while it was being written
                    entry.Live = null;
                    if (entry.Kind == "job" || entry.Mode == "job")
                    {
                        // The full tasks of the server were once followed from here: what was said of them is kept as text.
                        (entry.Kind, entry.Mode, entry.Text) = entry.IsUser ? (entry.Kind, "agent", entry.Text) : ("answer", null, entry.Prompt);
                    }
                }
                threads.Add(thread);
            }
        }
        currentId = threads.Any(t => t.Id == data?.Current) ? data!.Current : threads.LastOrDefault()?.Id ?? "";
        if (currentId.Length == 0)
        {
            AddThread();
        }
    }

    public ChatThread Current => threads.First(t => t.Id == currentId);

    /// <summary>The messages of the current conversation.</summary>
    public IReadOnlyList<Entry> All => Current.Entries;

    /// <summary>Newest first.</summary>
    public IReadOnlyList<ChatThread> List => threads.OrderByDescending(t => t.Updated, StringComparer.Ordinal).ToList();

    /// <summary>The conversations of the Chat tab.</summary>
    public IReadOnlyList<ChatThread> Chats => List.Where(t => !t.Agent).ToList();

    /// <summary>The tasks of the Agent tab. An empty one is where the next task is being written.</summary>
    public IReadOnlyList<ChatThread> AgentTasks => List.Where(t => t.Agent && t.Entries.Count > 0).ToList();

    public ChatThread? Get(string id) => threads.Find(t => t.Id == id);

    /// <summary>Leaves a task waiting its turn, or takes it out of the queue.</summary>
    public void SetWaiting(string id, WaitingTask? waiting)
    {
        if (Get(id) is { } thread)
        {
            thread.Waiting = waiting;
            Persist();
        }
    }

    /// <summary>Adds a message to a conversation: the current one, unless <paramref name="threadId"/> names another that still exists.</summary>
    public Entry Add(Entry entry, string? threadId = null)
    {
        var thread = threads.Find(t => t.Id == threadId) ?? Current;
        entry.Id = NewId();
        entry.Time = Now();
        thread.Entries.Add(entry);
        Trim(thread);
        thread.Updated = entry.Time;
        if (!thread.Named && entry.IsUser && thread.Entries.Count(e => e.IsUser) == 1)
        {
            var line = Regex.Replace(entry.Text ?? "", @"\s+", " ").Trim();
            thread.Title = line.Length > 60 ? line.Substring(0, 59) + "…" : line;
        }
        Persist();
        return entry;
    }

    /// <summary>Adds what a request used to its conversation.</summary>
    public void Spend(string threadId, int tokens)
    {
        if (tokens != 0 && threads.Find(t => t.Id == threadId) is { } thread)
        {
            thread.Tokens += tokens;
            Persist();
        }
    }

    /// <summary>Drops a message (an answer that never arrived).</summary>
    public void RemoveEntry(string id)
    {
        threads.ForEach(t => t.Entries.RemoveAll(e => e.Id == id));
        Persist();
    }

    /// <summary>Drops a message of the open conversation and all that follows (it is going to be sent again).</summary>
    public void RemoveFrom(string id)
    {
        var entries = Current.Entries;
        if (entries.FindIndex(e => e.Id == id) is >= 0 and var at)
        {
            entries.RemoveRange(at, entries.Count - at);
            Persist();
        }
    }

    public Entry? Find(string id) => threads.SelectMany(t => t.Entries).FirstOrDefault(e => e.Id == id);

    public ChatThread? ThreadOf(string entryId) => threads.Find(t => t.Entries.Any(e => e.Id == entryId));

    /// <summary>Opens a new conversation (by default, of the same tab as the current one), or one that is still empty.</summary>
    public ChatThread NewThread(bool? agent = null)
    {
        var ofAgent = agent ?? Current.Agent;
        if (new[] { Current }.Concat(threads).FirstOrDefault(t => t.Agent == ofAgent && t.Entries.Count == 0) is { } empty)
        {
            Open(empty.Id);
        }
        else
        {
            AddThread(ofAgent);
        }
        Persist();
        return Current;
    }

    /// <summary>Back to the chat that was open before the Agent tab.</summary>
    public void SwitchToChat()
    {
        if (!Current.Agent)
        {
            return;
        }
        if ((Get(lastChatId) ?? Chats.FirstOrDefault()) is { } chat)
        {
            SwitchTo(chat.Id);
        }
        else
        {
            NewThread(agent: false);
        }
    }

    private void Open(string id)
    {
        if (Get(currentId) is { Agent: false })
        {
            lastChatId = currentId;
        }
        currentId = id;
    }

    public bool SwitchTo(string id)
    {
        if (Get(id) is null)
        {
            return false;
        }
        Open(id);
        Persist();
        return true;
    }

    public void Rename(string id, string title)
    {
        title = title.Trim();
        if (threads.Find(t => t.Id == id) is { } thread && title.Length > 0)
        {
            thread.Title = title.Length > 80 ? title.Substring(0, 80) : title;
            thread.Named = true;
            Persist();
        }
    }

    /// <summary>Deletes a conversation: the latest chat becomes the current one, or the list of tasks. Returns it, to restore it.</summary>
    public ChatThread? Remove(string id)
    {
        var thread = threads.Find(t => t.Id == id);
        threads.RemoveAll(t => t.Id == id);
        if (currentId == id || threads.Count == 0)
        {
            var next = thread?.Agent == true ? threads.Find(t => t.Agent && t.Entries.Count == 0) : Chats.FirstOrDefault();
            currentId = next?.Id ?? AddThread(thread?.Agent == true).Id;
        }
        Persist();
        return thread;
    }

    /// <summary>Puts a deleted conversation back and opens it.</summary>
    public void Restore(ChatThread thread)
    {
        if (threads.All(t => t.Id != thread.Id))
        {
            threads.RemoveAll(t => t.Entries.Count == 0 && !t.Named);
            threads.Add(thread);
        }
        currentId = thread.Id;
        Persist();
    }

    public void Clear()
    {
        threads = [];
        AddThread();
        Persist();
    }

    /// <summary>Messages that contain every word of the query (case and accents ignored), newest first.</summary>
    public List<SearchMatch> Search(string query, int limit = 50)
    {
        var words = Fold(query).Split([' ', '\t'], StringSplitOptions.RemoveEmptyEntries);
        var matches = new List<SearchMatch>();
        if (words.Length == 0)
        {
            return matches;
        }
        foreach (var thread in List)
        {
            foreach (var entry in Enumerable.Reverse(thread.Entries))
            {
                var text = entry.AllText();
                var folded = Fold(text);
                if (words.All(folded.Contains))
                {
                    var at = Math.Min(Math.Max(0, folded.IndexOf(words[0], StringComparison.Ordinal) - 30), text.Length);
                    var piece = text.Substring(at, Math.Min(120, text.Length - at));
                    matches.Add(new SearchMatch(thread, entry, (at > 0 ? "…" : "") + Regex.Replace(piece, @"\s+", " ")));
                    if (matches.Count >= limit)
                    {
                        return matches;
                    }
                }
            }
        }
        return matches;
    }

    /// <summary>A conversation as Markdown, to keep it or paste it in a pull request.</summary>
    public static string ToMarkdown(ChatThread thread)
    {
        var lines = new List<string> { $"# {(thread.Title.Length > 0 ? thread.Title : T("Patogramer conversation"))}", "" };
        foreach (var entry in thread.Entries)
        {
            lines.AddRange([$"## {(entry.IsUser ? T("You") : "Patogramer")} · {LocalTime(entry.Time)}", ""]);
            switch (entry.Kind)
            {
                case null:
                    lines.AddRange([entry.Text ?? "", ""]);
                    if (entry.FileNames.Count > 0)
                    {
                        lines.AddRange([string.Join(", ", entry.FileNames.Select(f => $"`{f}`")), ""]);
                    }
                    break;
                case "proposal":
                    lines.AddRange([entry.Summary ?? "", "", .. entry.FileChanges.Select(f => $"- `{f.Path}` ({f.Action}{(f.Size is null ? $", +{f.Added} −{f.Removed}" : "")})"), ""]);
                    break;
                case "review":
                    lines.AddRange([entry.Summary ?? "", "", .. (entry.Findings ?? []).Select(f => $"- **{f.Severity}** `{f.Path}:{f.Line}`: {f.Message}"), ""]);
                    break;
                case "check":
                    lines.AddRange([$"`{entry.Command}` → {entry.ExitCode}", "", "```", (entry.Output ?? "").TrimEnd(), "```", ""]);
                    break;
                default:
                    lines.AddRange([entry.Text ?? "", ""]);
                    break;
            }
        }
        return string.Join("\n", lines);
    }

    public static string LocalTime(string iso) =>
        DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var time)
            ? time.ToLocalTime().ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture)
            : iso;

    private ChatThread AddThread(bool agent = false)
    {
        var thread = new ChatThread { Id = NewId(), Updated = Now(), Agent = agent };
        threads.Add(thread);
        while (threads.Count > maxThreads && threads.Where(t => t != thread && t.Waiting is null).OrderBy(t => t.Updated, StringComparer.Ordinal).FirstOrDefault() is { } oldest)
        {
            threads.Remove(oldest);
        }
        Open(thread.Id);
        return thread;
    }

    private void Trim(ChatThread thread)
    {
        if (thread.Entries.Count > maxEntries)
        {
            thread.Entries.RemoveRange(0, thread.Entries.Count - maxEntries);
        }
    }

    private static string Now() => DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    private string NewId() => $"{DateTime.UtcNow.Ticks:x}-{counter++:x}-{Random.Next(0x10000):x4}";

    /// <summary>Saves everything (after changing a message).</summary>
    public void Persist() => save(JsonConvert.SerializeObject(new Saved(Version, currentId, threads), Json.Panel));

    /// <summary>Lower case, without accents, one character for each one of the text.</summary>
    private static string Fold(string text)
    {
        var folded = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            folded.Append(char.ToLowerInvariant(c < 128 || char.IsSurrogate(c) ? c : c.ToString().Normalize(NormalizationForm.FormD)[0]));
        }
        return folded.ToString();
    }

    private sealed record Saved(int Version, string Current, IReadOnlyList<ChatThread>? Threads);
}
