using System.ComponentModel.Design;
using DevFactory.Core;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Task = System.Threading.Tasks.Task;

namespace DevFactory.VisualStudio;

/// <summary>The commands of Commands.vsct. Their texts follow the panel's language.</summary>
internal static class Commands
{
    private static readonly Guid Set = new("c5a1f9d2-8f5e-4d0c-8f57-1d9e6a3b7c42");

    public static async Task RegisterAsync(DevFactoryPackage package)
    {
        var service = (OleMenuCommandService)(await package.GetServiceAsync(typeof(IMenuCommandService)))!;
        var controller = package.Controller;
        var previews = controller.Previews;

        void Add(int id, Func<string> text, Func<Task> action, Func<bool>? enabled = null)
        {
            var command = new OleMenuCommand((_, _) => package.Run(action), new CommandID(Set, id));
            command.BeforeQueryStatus += (_, _) =>
            {
                command.Text = text();
                command.Enabled = enabled?.Invoke() ?? true;
            };
            service.AddCommand(command);
        }

        Func<Task> Open(string mode, bool send = false, Func<string>? text = null) => () => package.ShowPanelAsync(mode, text?.Invoke() ?? "", send);
        Func<Task> Do(Action action) => () =>
        {
            action();
            return Task.CompletedTask;
        };
        bool Blocks() => package.Ide.Active is { } editor && previews.HunksOf(editor.Path).Count > 0;
        Task Whole(bool accept) => previews.DecideAllAsync(package.Ide.Active!.Path, accept);
        async Task Then(Func<Task> action)
        {
            await action();
            await package.ShowPanelAsync();
        }

        Add(0x100, () => T("Open the panel"), () => package.ShowPanelAsync());
        Add(0x101, () => T("Ask here, in the editor"), Do(() => InlineChat.Open(package)));
        Add(0x102, () => T("Ask about this code"), Open("ask"));
        Add(0x103, () => T("Explain this code"), Open("ask", true, () => T("Explain what this code does, step by step, and point out possible problems.")));
        Add(0x118, () => T("Why is this like this? (Git)"), async () =>
        {
            await package.ShowPanelAsync();
            await controller.WhyAsync();
        });
        Add(0x119, () => T("Resolve the Git conflicts"), async () =>
        {
            await package.ShowPanelAsync();
            await controller.ResolveConflictsAsync([]);
        });
        Add(0x10E, () => T("Give the agent a task"), Open("agent"));
        Add(0x10F, () => T("Give the agent what the chat has talked about"), async () =>
        {
            await package.ShowPanelAsync();
            await controller.ToAgentAsync("");
        });
        Add(0x104, () => T("Propose a change"), Open("edit"));
        Add(0x105, () => T("Generate tests"), Open("tests", true));
        Add(0x106, () => T("Fix a bug"), Open("fix"));
        Add(0x107, () => T("Refactor"), Open("refactor"));
        Add(0x108, () => T("Document"), Open("document", true));
        Add(0x109, () => T("Review my changes (Git)"), Open("review", true));
        Add(0x10A, () => T("Full task on the server"), Open("job"));
        Add(0x10B, () => T("Add to context"), () => Then(() =>
        {
            if (package.Ide.Active is not { } editor)
            {
                return controller.Context.PickAsync();
            }
            controller.Context.Add([editor.Path]);
            return Task.CompletedTask;
        }));
        Add(0x10C, () => T("Add the open files to the context"), () => Then(Do(() => controller.Context.Add(package.Ide.OpenFiles()))));
        Add(0x10D, () => T("Choose files for the context…"), () => Then(controller.Context.PickAsync));
        Add(0x110, () => T("Keep the proposed change at the cursor"), () => previews.DecideAtCaretAsync(true), Blocks);
        Add(0x111, () => T("Discard the proposed change at the cursor"), () => previews.DecideAtCaretAsync(false), Blocks);
        Add(0x112, () => T("Go to the next proposed change"), () => previews.MoveAsync(1), Blocks);
        Add(0x113, () => T("Go to the previous proposed change"), () => previews.MoveAsync(-1), Blocks);
        Add(0x114, () => T("Keep all the changes in this file"), () => Whole(true), Blocks);
        Add(0x115, () => T("Discard all the changes in this file"), () => Whole(false), Blocks);
        Add(0x117, () => T("Go to the next file with changes to decide"), () => previews.NextFileAsync(), Blocks);
        Add(0x116, () => T("Switch between deciding on the changes yourself and applying them at once"), Do(controller.ToggleAutoAccept));
        Add(0x120, () => T("Run the project check (tests or build)"), async () =>
        {
            await package.ShowPanelAsync();
            await controller.RunCheckAsync();
        });
        Add(0x121, () => T("Write the commit message"), async () =>
        {
            await package.ShowPanelAsync();
            await controller.CommitMessageAsync();
        });
        Add(0x122, () => T("Write the pull request description"), async () =>
        {
            await package.ShowPanelAsync();
            await controller.PullRequestAsync();
        });
        Add(0x123, () => T("Read the whole repository (project guide)…"), controller.LearnProjectAsync);
        Add(0x124, () => T("Open the project notes"), controller.OpenNotesAsync);
        Add(0x125, () => T("Forget what the agent may do in this project"), Do(controller.ForgetPermissions));
        Add(0x126, () => T("Rules and commands of the team"), () => Then(() => controller.Pages.ShowAsync("team")));
        Add(0x127, () => T("Token usage"), () => Then(() => controller.Pages.ShowAsync("usage")));
        Add(0x128, () => T("Suggest code while typing: on or off"), Do(controller.ToggleCompletions));
        Add(0x129, () => T("Suggestions while typing…"), () => Then(() => controller.Pages.ShowAsync("suggestions")));
        Add(0x130, () => T("New conversation"), () => Then(controller.NewConversationAsync));
        Add(0x131, () => T("Conversations…"), controller.PickConversationAsync);
        Add(0x132, () => T("Search the conversations…"), controller.SearchHistoryAsync);
        Add(0x133, () => T("Export the conversation to Markdown"), controller.ExportConversationAsync);
        Add(0x134, () => T("Delete this chat"), () => controller.DeleteConversationAsync());
        Add(0x135, () => T("Delete every conversation"), controller.ClearHistoryAsync);
        Add(0x140, () => T("Connect to the server"), () => Then(() => controller.Connection.ConnectAsync()));
        Add(0x141, () => T("Turn demo mode on or off"), Do(controller.ToggleDemo));
        Add(0x142, () => T("Sign in with your company account"), () => controller.GuardAsync(controller.Connection.SignInAsync));
        Add(0x143, () => T("Sign out"), Do(controller.Connection.SignOut));
        Add(0x146, () => T("Check the connection"), async () =>
        {
            package.ShowPanelAsync().FileAndForget("patogramer/diagnose");
            await controller.Pages.DiagnoseAsync();
        });
        Add(0x144, () => T("Save the API token (service mode)"), () => controller.GuardAsync(controller.Connection.SetApiTokenAsync));
        Add(0x145, () => T("Settings…"), Do(package.Ide.OpenSettings));
        Add(0x150, () => T("Patogramer: add to context"), () => Then(Do(() => controller.Context.Add(SelectedFiles(package)))));
    }

    /// <summary>The files selected in the Solution Explorer (or the one of the document tab).</summary>
    private static List<string> SelectedFiles(DevFactoryPackage package)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var files = new List<string>();
        if (Package.GetGlobalService(typeof(SVsShellMonitorSelection)) is not IVsMonitorSelection monitor)
        {
            return files;
        }
        // On a document tab, what matters is the document, whatever the Solution Explorer has selected.
        if (monitor.GetCurrentElementValue((uint)VSConstants.VSSELELEMID.SEID_WindowFrame, out var element) == VSConstants.S_OK && element is IVsWindowFrame frame
            && frame.GetProperty((int)__VSFPROPID.VSFPROPID_pszMkDocument, out var document) == VSConstants.S_OK && document is string path && System.IO.File.Exists(path))
        {
            return [path];
        }
        monitor.GetCurrentSelection(out var hierarchyPointer, out var item, out var several, out var containerPointer);
        try
        {
            if (several is not null)
            {
                several.GetSelectionInfo(out var count, out _);
                var items = new VSITEMSELECTION[count];
                several.GetSelectedItems(0, count, items);
                files.AddRange(items.Select(i => PathOf(i.pHier, i.itemid)).OfType<string>());
            }
            else if (hierarchyPointer != IntPtr.Zero && System.Runtime.InteropServices.Marshal.GetObjectForIUnknown(hierarchyPointer) is IVsHierarchy hierarchy
                && PathOf(hierarchy, item) is { } one)
            {
                files.Add(one);
            }
        }
        finally
        {
            foreach (var pointer in new[] { hierarchyPointer, containerPointer }.Where(p => p != IntPtr.Zero))
            {
                System.Runtime.InteropServices.Marshal.Release(pointer);
            }
        }
        return files;
    }

    private static string? PathOf(IVsHierarchy? hierarchy, uint item)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        return hierarchy is not null && hierarchy.GetCanonicalName(item, out var name) == VSConstants.S_OK && File.Exists(name) ? name : null;
    }
}
