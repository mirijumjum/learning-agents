using System.Text;

namespace Patogramer.Core;

/// <summary>
/// The pages of the panel besides the chat: the rules and commands of the team and the tokens used, that live on the
/// server, how the server is doing, what is wrong with the connection and the suggestions while typing (see <see cref="TypingHelp"/>).
/// </summary>
public sealed class Pages(Controller host)
{
    private const string TeamPage = "team", UsagePage = "usage", SummaryPage = "summary", StatusPage = "status", SuggestionsPage = "suggestions", ConnectionPage = "connection", DiagnosisPage = "diagnosis";
    private const int MaxHint = 120;

    /// <summary>What others may have changed on the server is read again after this.</summary>
    private static readonly TimeSpan Fresh = TimeSpan.FromMinutes(1);

    private string? open;
    private bool loading;
    private string error = "";
    private IReadOnlyList<TeamItem> items = [];
    private DateTime readAt;
    private string project = "";
    private (string From, string To) range = Usage.MonthOf(DateTime.Today);

    /// <summary>The managers see everybody's first.</summary>
    private bool everybody = true;
    private UsageReport? report;

    /// <summary>How many weeks ago is the one of the summary.</summary>
    private int weeksAgo;
    private WeekSummary? week;
    private ServerStatus? status;
    private ModelSettings? model;

    /// <summary>The models of the server whose address was written, before choosing one.</summary>
    private FoundModels? found;
    private bool saved;
    private IReadOnlyList<DiagnosisStep> steps = [];
    private CancellationTokenSource? diagnosing;

    /// <summary>The last question to the server: an answer to an earlier one is not shown.</summary>
    private int asked;

    private bool IsManager => host.Connection.Who?.Manager == true;

    private bool Has(string page) => host.Connection.Info?.Can(page == SuggestionsPage ? "complete" : page) == true && (page is not (SummaryPage or StatusPage) || IsManager);

    /// <summary>Another server or another person: nothing of the one before is kept.</summary>
    public void Reset()
    {
        items = [];
        readAt = default;
        report = null;
        week = null;
        status = null;
        asked++;
        loading = false;
        model = null;
        found = null;
        if (open == ConnectionPage)
        {
            _ = LoadAsync(ReadModelAsync); // it stays: it is where the connection is changed
        }
        else if (open == DiagnosisPage)
        {
            _ = RefreshCommandsAsync(); // it stays: it may say why there is no connection
        }
        else if (open is not null && host.Connection.Client is not null && Has(open))
        {
            _ = ShowAsync(open);
        }
        else
        {
            open = null;
            _ = RefreshCommandsAsync();
        }
    }

    public async Task ShowAsync(string page)
    {
        diagnosing?.Cancel();
        open = page is TeamPage or UsagePage or SummaryPage or StatusPage or SuggestionsPage or ConnectionPage ? page : null;
        error = "";
        saved = false;
        found = null;
        if (open is null)
        {
            host.Notify();
            return;
        }
        await LoadAsync(open switch { TeamPage => ReadTeamAsync, SummaryPage => ReadWeekAsync, StatusPage => ReadStatusAsync, SuggestionsPage => () => Task.CompletedTask, ConnectionPage => ReadModelAsync, _ => ReadUsageAsync });
    }

    /// <summary>Runs something of the open page: what goes wrong is said there. True if nothing did.</summary>
    private async Task<bool> LoadAsync(Func<Task> action)
    {
        loading = true;
        error = "";
        host.Notify();
        try
        {
            await action();
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
        finally
        {
            loading = false;
            host.Notify();
        }
    }

    // --- Rules and commands -----------------------------------------------------------------------------
    private async Task ReadTeamAsync()
    {
        var client = await host.Connection.EnsureAsync();
        items = (await client.TeamAsync(CancellationToken.None)).Items;
        readAt = DateTime.UtcNow;
        project = host.Context.AnyRoot is { } root ? await Git.ProjectNameAsync(root) : "";
    }

    /// <summary>The commands to suggest, read again now and then. It never bothers with an error: there is just nothing to suggest.</summary>
    public async Task RefreshCommandsAsync()
    {
        if (!Has(TeamPage) || host.Connection.Who is null || DateTime.UtcNow - readAt < Fresh)
        {
            return;
        }
        readAt = DateTime.UtcNow;
        try
        {
            await ReadTeamAsync();
        }
        catch (Exception)
        {
            return;
        }
        host.Notify();
    }

    /// <summary>The message that "/name ..." stands for, or null if it is not a command of the team.</summary>
    public async Task<(string Mode, string Text)?> CommandAsync(string text)
    {
        await RefreshCommandsAsync();
        return Team.Expand(text, Team.CommandsFor(items, project));
    }

    /// <param name="here">Only for the project that is open.</param>
    /// <returns>True if it was saved.</returns>
    public Task<bool> SaveAsync(string kind, string name, string text, string mode, bool here, bool isNew) => LoadAsync(async () =>
    {
        name = isNew ? Team.CleanName(name) : name;
        text = text.Trim();
        if (name.Length == 0 || text.Length == 0)
        {
            throw new InvalidOperationException(T("Write a name and a text."));
        }
        if (here && project.Length == 0)
        {
            throw new InvalidOperationException(T("Open a folder or a file of the repository first."));
        }
        kind = kind == "command" ? kind : "rule";
        // Changing the text of one of another project does not move it to this one.
        var before = isNew ? null : items.FirstOrDefault(i => i.Kind == kind && i.Name == name);
        var where = !here ? "" : before is { Project.Length: > 0 } ? before.Project : project;
        var client = await host.Connection.EnsureAsync();
        await client.SaveTeamItemAsync(new TeamItem(kind, name, text, where, kind == "command" ? mode : ""), isNew, CancellationToken.None);
        await ReadTeamAsync();
    });

    public async Task DeleteAsync(string kind, string name)
    {
        var question = kind == "command" ? T("Delete the command /{0}?", name) : T("Delete the rule {0}?", name);
        if (await host.Ide.ConfirmAsync(question, T("It is deleted for the whole team."), T("Delete")))
        {
            await LoadAsync(async () =>
            {
                await (await host.Connection.EnsureAsync()).DeleteTeamItemAsync(kind, name, CancellationToken.None);
                await ReadTeamAsync();
            });
        }
    }

    // --- Usage --------------------------------------------------------------------------------------------
    private async Task ReadUsageAsync()
    {
        var mine = ++asked;
        var client = await host.Connection.EnsureAsync();
        var read = await client.UsageAsync(range.From, range.To, everybody && IsManager, CancellationToken.None);
        if (mine == asked)
        {
            report = read;
        }
    }

    public Task SetUsageAsync(string from, string to, bool ofEverybody)
    {
        range = Usage.Range(from, to) ?? range;
        everybody = ofEverybody;
        return LoadAsync(ReadUsageAsync);
    }

    private async Task ReadWeekAsync()
    {
        var mine = ++asked;
        var client = await host.Connection.EnsureAsync();
        var read = await client.WeekSummaryAsync(Usage.WeekEnd(weeksAgo, DateTime.Today), CancellationToken.None);
        if (mine == asked)
        {
            week = read;
        }
    }

    /// <summary>The week of the summary, by how many weeks ago it is.</summary>
    public Task SetWeekAsync(int ago)
    {
        weeksAgo = Math.Min(100, Math.Max(0, ago));
        return LoadAsync(ReadWeekAsync);
    }

    /// <summary>The tokens a month of a person, or of everybody without a name. Null takes the limit away.</summary>
    public Task SetLimitAsync(string user, long? tokens) => LoadAsync(async () =>
    {
        if (tokens < 0)
        {
            throw new InvalidOperationException(T("Write a whole number of tokens."));
        }
        await (await host.Connection.EnsureAsync()).SetLimitAsync(user.Length > 0 ? user : null, tokens, CancellationToken.None);
        await ReadUsageAsync();
    });

    public async Task SaveUsageAsync()
    {
        if (report is not { Users: not null } shown)
        {
            return;
        }
        var folder = host.Context.AnyRoot ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        if (await host.Ide.SaveAsAsync(Path.Combine(folder, $"patogramer-{shown.From}-{shown.To}.csv"), T("Save as CSV")) is { } target)
        {
            await LoadAsync(() =>
            {
                File.WriteAllText(target, Usage.ToCsv(shown), new UTF8Encoding(true)); // the mark tells Excel that it is UTF-8
                return Task.CompletedTask;
            });
        }
    }

    // --- The server ---------------------------------------------------------------------------------------
    private async Task ReadStatusAsync()
    {
        var mine = ++asked;
        var read = await (await host.Connection.EnsureAsync()).StatusAsync(CancellationToken.None);
        if (mine == asked)
        {
            status = read;
        }
    }

    /// <summary>The model can be changed from here: the server is of this computer alone.</summary>
    private bool ChoosesModel => host.Connection.Info?.Can("model_settings") == true;

    private async Task ReadModelAsync()
    {
        var client = host.Connection.Client; // it does not connect: the page is also for when that fails
        var read = client is not null && ChoosesModel ? await client.ModelSettingsAsync(CancellationToken.None) : null;
        if (client == host.Connection.Client)
        {
            model = read;
        }
    }

    public Task SetServerAsync(string address)
    {
        saved = false;
        return LoadAsync(() => host.Connection.SetServerAsync(address));
    }

    public Task FindModelsAsync(string url)
    {
        saved = false;
        return LoadAsync(async () => found = await (await host.Connection.EnsureAsync()).FindModelsAsync(url, CancellationToken.None));
    }

    public async Task SaveModelAsync(string url, string strong, string fast)
    {
        saved = await LoadAsync(async () =>
        {
            await (await host.Connection.EnsureAsync()).SaveModelAsync(url, strong, fast, CancellationToken.None);
            await host.Connection.ConnectAsync(quiet: true); // what the server can do depends on the model
        });
        host.Notify();
    }

    /// <summary>Looks at the connection step by step, and shows it. If it works after all, it connects.</summary>
    public async Task DiagnoseAsync()
    {
        diagnosing?.Cancel();
        var stop = diagnosing = new CancellationTokenSource();
        open = DiagnosisPage;
        error = "";
        try
        {
            var found = await host.Connection.DiagnoseAsync(now =>
            {
                if (!stop.IsCancellationRequested)
                {
                    steps = now;
                    host.Notify();
                }
            }, stop.Token);
            if (!stop.IsCancellationRequested && !host.Connection.IsReady && found.All(s => s.State != "fail"))
            {
                await host.Connection.ConnectAsync(quiet: true);
            }
        }
        catch (Exception ex)
        {
            if (!stop.IsCancellationRequested)
            {
                error = ex.Message;
                host.Notify();
            }
        }
    }

    // --- For the panel --------------------------------------------------------------------------------------
    public object Available => new { team = Has(TeamPage), usage = Has(UsagePage), summary = Has(SummaryPage), status = Has(StatusPage) };

    public IEnumerable<object> Commands => Team.CommandsFor(items, project).Select(c =>
    {
        var line = c.Text.Split('\n')[0];
        return new { name = c.Name, mode = c.Mode, hint = line.Length > MaxHint ? line.Substring(0, MaxHint) : line };
    });

    public object? View() => open switch
    {
        TeamPage => new { id = open, loading, error, items, project },
        UsagePage => new { id = open, loading, error, from = range.From, to = range.To, manager = IsManager, everybody = everybody && IsManager, limits = IsManager && Has("limits"), report },
        SummaryPage => new { id = open, loading, error, weeksAgo, week },
        StatusPage => new { id = open, loading, error, report = status },
        ConnectionPage => new { id = open, loading, error, server = host.Settings.ServerUrl, choosesModel = ChoosesModel, model, found, saved },
        DiagnosisPage => new { id = open, loading, error, steps },
        SuggestionsPage => new { id = open, loading, error },
        _ => null,
    };
}
