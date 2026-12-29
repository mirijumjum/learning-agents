namespace DevFactory.Core;

/// <summary>The conversations: open, rename, delete, search and export.</summary>
public sealed class Conversations(Controller host)
{
    private string? focus;

    private ChatHistory History => host.History;

    /// <summary>The message to scroll to in the panel (after a search), once.</summary>
    public string? TakeFocus()
    {
        var entry = focus;
        focus = null;
        return entry;
    }

    public Task NewAsync()
    {
        History.NewThread();
        return OpenedAsync();
    }

    public Task OpenAsync(string id) => History.SwitchTo(id) ? OpenedAsync() : Task.CompletedTask;

    /// <summary>Another chat is on screen: with its own changes in the files.</summary>
    public async Task OpenedAsync()
    {
        host.Jobs.List = null;
        host.HalfWay.Look(changed: true);
        host.Notify();
        await host.Proposals.ChatOpenedAsync();
    }

    /// <summary>Deletes a conversation (the open one by default), with a way back in the notice.</summary>
    public async Task RemoveAsync(string? id = null)
    {
        id ??= History.Current.Id;
        if (host.Tasks.IsBusy(id))
        {
            host.Tasks.TellBusy();
            return;
        }
        await host.Proposals.DropAsync(id);
        var history = History;
        if (history.Remove(id) is { Entries.Count: > 0 } deleted)
        {
            OfferUndo(history, deleted);
        }
        await OpenedAsync();
    }

    private async void OfferUndo(ChatHistory history, ChatThread deleted)
    {
        if (await host.Ide.NoticeAsync(T("Chat “{0}” deleted.", TitleOf(deleted)), T("Undo")))
        {
            history.Restore(deleted);
            await OpenedAsync();
        }
    }

    public static string TitleOf(ChatThread thread) => thread.Title.Length > 0 ? thread.Title : T("(empty)");

    /// <summary>True if everything was deleted.</summary>
    public async Task<bool> ClearAsync()
    {
        if (host.Tasks.AnyBusy)
        {
            host.Tasks.TellBusy();
            return false;
        }
        if (!await host.Ide.ConfirmAsync(T("Delete every Patogramer conversation of this workspace?"), "", T("Clear")))
        {
            return false;
        }
        await host.Proposals.DropAsync();
        History.Clear();
        await OpenedAsync();
        return true;
    }

    /// <summary>Lists the conversations: open one, rename it or delete it.</summary>
    public async Task PickAsync()
    {
        const string New = "+", All = "*";
        while (true)
        {
            List<PickItem> items =
            [
                new PickItem(New, $"+ {T("New conversation")}"),
                .. History.Chats.Select(t => new PickItem(
                    t.Id, $"{(t.Id == History.Current.Id ? "● " : "")}{TitleOf(t)}", $"{T("{0} message(s)", t.Entries.Count)} · {ChatHistory.LocalTime(t.Updated)}", CanEdit: true)),
                new PickItem(All, T("Delete every conversation…")),
            ];
            var chosen = await host.Ide.PickOneAsync(
                T("Patogramer conversations"), T("Open a conversation; the buttons rename or delete it"),
                text => items.Where(i => i.Id is New or All || i.Label.IndexOf(text, StringComparison.CurrentCultureIgnoreCase) >= 0).ToList());
            if (chosen is not var (item, action))
            {
                return;
            }
            switch (action)
            {
                case PickAction.Rename:
                    var title = await host.Ide.InputAsync(T("Name of the conversation"), "", History.List.First(t => t.Id == item.Id).Title);
                    if (title is not null)
                    {
                        History.Rename(item.Id, title);
                        host.Notify();
                    }
                    continue;
                case PickAction.Delete:
                    await RemoveAsync(item.Id);
                    continue;
            }
            if (item.Id == New)
            {
                await NewAsync();
            }
            else if (item.Id == All)
            {
                await host.ClearHistoryAsync();
            }
            else
            {
                await OpenAsync(item.Id);
            }
            return;
        }
    }

    /// <summary>Searches every conversation; choosing a result opens it at that message.</summary>
    public async Task SearchAsync()
    {
        var found = new Dictionary<string, SearchMatch>();
        var chosen = await host.Ide.PickOneAsync(T("Search the Patogramer conversations"), T("Words to look for"), text =>
        {
            found = History.Search(text).ToDictionary(m => m.Entry.Id);
            return found.Values.Select(m => new PickItem(m.Entry.Id, m.Snippet, $"{TitleOf(m.Thread)} · {ChatHistory.LocalTime(m.Entry.Time)}")).ToList();
        });
        if (chosen is var (item, _) && found.TryGetValue(item.Id, out var match))
        {
            focus = match.Entry.Id;
            await OpenAsync(match.Thread.Id);
            host.Ide.ShowPanel();
        }
    }

    public Task ExportAsync() => host.Ide.OpenMarkdownAsync("conversation", ChatHistory.ToMarkdown(History.Current));
}
