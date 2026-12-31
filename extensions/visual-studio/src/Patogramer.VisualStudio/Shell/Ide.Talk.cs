using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using Patogramer.Core;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Imaging;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.TaskStatusCenter;
using Task = System.Threading.Tasks.Task;

namespace Patogramer.VisualStudio;

/// <summary>Questions, notices and the other windows of Visual Studio.</summary>
internal sealed partial class Ide
{
    private static string TempFolder => Path.Combine(Path.GetTempPath(), "Patogramer", Path.GetRandomFileName());

    public Task<bool> ConfirmAsync(string message, string detail, string action) => Task.FromResult(new ConfirmDialog(message, detail, action).ShowModal() == true);

    public Task<int?> ChooseAsync(string message, string detail, params string[] actions)
    {
        var dialog = new ConfirmDialog(message, detail, actions);
        return Task.FromResult(dialog.ShowModal() == true ? dialog.Chosen : (int?)null);
    }

    /// <summary>In the background tasks of the status bar, where it can be cancelled; what it is doing is written there too.</summary>
    public async Task WithProgressAsync(string title, Func<Action<string, double>, CancellationToken, Task> action)
    {
        var center = Service<IVsTaskStatusCenterService>(typeof(SVsTaskStatusCenterService));
        var options = new TaskHandlerOptions { Title = $"Patogramer: {title}", ActionsAfterCompletion = CompletionActions.None };
        var handler = center.PreRegister(options, new TaskProgressData { CanBeCanceled = true, PercentComplete = null });
        Announce($"Patogramer: {title}");
        var work = action((text, fraction) =>
        {
            handler.Progress.Report(new TaskProgressData { CanBeCanceled = true, ProgressText = text, PercentComplete = (int)(fraction * 100) });
            Announce($"Patogramer: {title}: {text}");
        }, handler.UserCancellation);
        handler.RegisterTask(work);
        try
        {
            await work;
        }
        finally
        {
            Announce("");
        }
    }

    public Task<string?> InputAsync(string title, string prompt, string value, bool password = false)
    {
        var dialog = new InputDialog(title, prompt, value, password);
        return Task.FromResult(dialog.ShowModal() == true ? dialog.Value : null);
    }

    public Task<IReadOnlyList<string>?> PickManyAsync(string title, string hint, IReadOnlyList<PickItem> items)
    {
        var dialog = new PickDialog(title, hint, text => items.Where(i => Matches(i, text)).ToList(), items.Where(i => i.Picked).Select(i => i.Id));
        return Task.FromResult<IReadOnlyList<string>?>(dialog.ShowModal() == true ? items.Where(i => dialog.Ticked.Contains(i.Id)).Select(i => i.Id).ToList() : null);
    }

    public Task<(PickItem Item, PickAction Action)?> PickOneAsync(string title, string hint, Func<string, IReadOnlyList<PickItem>> search)
    {
        var dialog = new PickDialog(title, hint, search, null);
        return Task.FromResult(dialog.ShowModal() == true ? dialog.Chosen : null);
    }

    /// <summary>Every word, anywhere in the name or the folder.</summary>
    private static bool Matches(PickItem item, string text) =>
        text.Split([' '], StringSplitOptions.RemoveEmptyEntries).All(w => $"{item.Description}\\{item.Label}".IndexOf(w, StringComparison.CurrentCultureIgnoreCase) >= 0);

    // --- Notices ------------------------------------------------------------------------------------------
    /// <summary>A bar at the top of Visual Studio. Without a button, or once pressed or closed, it is over.</summary>
    public Task<bool> NoticeAsync(string message, string? action = null, bool warning = false)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var shell = Service<IVsShell>(typeof(SVsShell));
        if (shell.GetProperty((int)__VSSPROPID7.VSSPROPID_MainWindowInfoBarHost, out var value) != VSConstants.S_OK || value is not IVsInfoBarHost host)
        {
            Announce(message);
            return Task.FromResult(false);
        }
        var model = new InfoBarModel(
            [new InfoBarTextSpan(message)],
            action is null ? [] : new[] { new InfoBarButton(action) },
            warning ? KnownMonikers.StatusWarning : KnownMonikers.StatusInformation);
        var bar = Service<IVsInfoBarUIFactory>(typeof(SVsInfoBarUIFactory)).CreateInfoBar(model);
        var notice = new Notice(bar);
        host.AddInfoBar(bar);
        if (action is null)
        {
            notice.CloseLater();
        }
        return notice.Answer;
    }

    private sealed class Notice : IVsInfoBarUIEvents
    {
        private readonly TaskCompletionSource<bool> answer = new();
        private readonly IVsInfoBarUIElement bar;
        private readonly uint cookie;

        public Notice(IVsInfoBarUIElement bar)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            this.bar = bar;
            bar.Advise(this, out cookie);
        }

        public Task<bool> Answer => answer.Task;

        public void CloseLater()
        {
            var timer = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromSeconds(12) };
            timer.Tick += (_, _) =>
            {
                ThreadHelper.ThrowIfNotOnUIThread();
                timer.Stop();
                if (!answer.Task.IsCompleted)
                {
                    bar.Close();
                }
            };
            timer.Start();
        }

        public void OnClosed(IVsInfoBarUIElement element)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            bar.Unadvise(cookie);
            answer.TrySetResult(false);
        }

        public void OnActionItemClicked(IVsInfoBarUIElement element, IVsInfoBarActionItem item)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            answer.TrySetResult(true);
            bar.Close();
        }
    }

    public bool InFront
    {
        get
        {
            GetWindowThreadProcessId(GetForegroundWindow(), out var process);
            return process == Process.GetCurrentProcess().Id;
        }
    }

    /// <summary>Through an icon next to the clock, that goes away with the notice.</summary>
    public void SystemNotice(string message, Action open)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var icon = new System.Windows.Forms.NotifyIcon { Icon = System.Drawing.Icon.ExtractAssociatedIcon(Process.GetCurrentProcess().MainModule.FileName), Text = "Patogramer", Visible = true };
        icon.BalloonTipClosed += (_, _) => icon.Dispose();
        icon.BalloonTipClicked += (_, _) =>
        {
            icon.Dispose();
            Application.Current.MainWindow?.Activate();
            open();
        };
        icon.ShowBalloonTip(10_000, "Patogramer", message, System.Windows.Forms.ToolTipIcon.None);
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int process);

    public void Announce(string message)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        Service<IVsStatusbar>(typeof(SVsStatusbar)).SetText(message);
    }

    // --- Other windows ---------------------------------------------------------------------------------------
    public Task<string?> SaveAsAsync(string suggestedPath, string title)
    {
        var dialog = new Microsoft.Win32.SaveFileDialog
        {
            Title = title, FileName = Path.GetFileName(suggestedPath), InitialDirectory = Path.GetDirectoryName(suggestedPath), Filter = "Zip|*.zip",
        };
        return Task.FromResult(dialog.ShowDialog() == true ? dialog.FileName : null);
    }

    public void ShowInFolder(string path) => Process.Start("explorer.exe", $"/select,\"{path}\"");

    public void Copy(string text) => Clipboard.SetDataObject(text, copy: true);

    public void OpenWithItsProgram(string path)
    {
        try
        {
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true })?.Dispose();
        }
        catch (System.ComponentModel.Win32Exception)
        {
            throw new InvalidOperationException(T("{0} could not be opened: this computer may have no program for it.", Path.GetFileName(path)));
        }
    }

    public void OpenBrowser(string url)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http")
        {
            try
            {
                Process.Start(new ProcessStartInfo(uri!.AbsoluteUri) { UseShellExecute = true })?.Dispose();
            }
            catch (System.ComponentModel.Win32Exception ex)
            {
                throw new InvalidOperationException(T("Could not open the browser: {0}", ex.Message));
            }
        }
    }

    public Task ShowDiffAsync(string relative, string? before, string? after, string title)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var folder = TempFolder;
        var name = Path.GetFileName(relative);
        string Write(string side, string? text)
        {
            var path = Path.Combine(folder, side, name); // the same name, so it is colored as code
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, Workspace.MatchLineEndings(text ?? "", null));
            return path;
        }
        var options = __VSDIFFSERVICEOPTIONS.VSDIFFOPT_LeftFileIsTemporary | __VSDIFFSERVICEOPTIONS.VSDIFFOPT_RightFileIsTemporary;
        Service<IVsDifferenceService>(typeof(SVsDifferenceService)).OpenComparisonWindow2(
            Write("before", before), Write("after", after), title, title, T("Now"), T("Proposed by Patogramer"), null, null, (uint)options);
        return Task.CompletedTask;
    }

    public async Task OpenMarkdownAsync(string name, string text)
    {
        var path = Path.Combine(TempFolder, $"{name}.md");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, text);
        await OpenAsync(path, focus: true);
    }

    public void ShowGitChanges()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try
        {
            ((EnvDTE.DTE)Package.GetGlobalService(typeof(EnvDTE.DTE))).ExecuteCommand("View.GitWindow");
        }
        catch (System.Runtime.InteropServices.COMException)
        {
            // without Git tools: the message is copied anyway
        }
    }

    public void OpenSettings() => package.ShowOptionPage(typeof(OptionsPage));

    public bool PanelVisible => package.PanelVisible;

    public void ShowPanel() => package.Run(() => package.ShowPanelAsync());
}
