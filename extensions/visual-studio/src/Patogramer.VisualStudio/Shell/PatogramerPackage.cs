using System.Runtime.InteropServices;
using System.Windows.Threading;
using Patogramer.Core;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Events;
using Microsoft.VisualStudio.Shell.Interop;
using Task = System.Threading.Tasks.Task;

namespace Patogramer.VisualStudio;

[PackageRegistration(UseManagedResourcesOnly = true, AllowsBackgroundLoading = true)]
[InstalledProductRegistration("#110", "#112", "3.4.0")]
[ProvideMenuResource("Menus.ctmenu", 1)]
[ProvideToolWindow(typeof(PanelWindow), Style = VsDockStyle.Tabbed, Window = ToolWindowGuids.SolutionExplorer)]
[ProvideOptionPage(typeof(OptionsPage), "Patogramer", "General", 0, 0, true)]
[ProvideAutoLoad(VSConstants.UICONTEXT.ShellInitialized_string, PackageAutoLoadFlags.BackgroundLoad)]
[Guid("6b0f7c0e-3f0a-4a6d-9a53-7f1d5b0e2c41")]
public sealed class PatogramerPackage : AsyncPackage, IVsUpdateSolutionEvents
{
    private IVsSolutionBuildManager? builds;
    private uint buildCookie;
    private string solutionShown = "";

    /// <summary>Null until it is loaded (a few seconds after Visual Studio opens). Main thread only.</summary>
    internal static PatogramerPackage? Current { get; private set; }

    /// <summary>It is loaded: the editors opened before can use it.</summary>
    internal static event Action? Started;

    internal Controller Controller { get; private set; } = null!;

    internal Ide Ide { get; private set; } = null!;

    internal ClientSettings Settings { get; private set; } = null!;

    protected override async Task InitializeAsync(CancellationToken cancellationToken, IProgress<ServiceProgressData> progress)
    {
        await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);
        Files.AdoptOldFolders();
        Settings = ClientSettings.Load();
        ApplyLanguage();
        Settings.Saved += ApplyLanguage;
        Ide = new Ide(this);
        Controller = new Controller(Ide, Settings) { Version = typeof(PatogramerPackage).Assembly.GetName().Version.ToString(3) };
        solutionShown = SolutionKey();
        await Commands.RegisterAsync(this);

        SolutionEvents.OnAfterBackgroundSolutionLoadComplete += OnSolutionChanged;
        SolutionEvents.OnAfterOpenSolution += OnSolutionChanged;
        SolutionEvents.OnAfterCloseSolution += OnSolutionChanged;
        SolutionEvents.OnAfterOpenFolder += OnSolutionChanged;
        SolutionEvents.OnAfterCloseFolder += OnSolutionChanged;
        builds = await GetServiceAsync(typeof(SVsSolutionBuildManager)) as IVsSolutionBuildManager;
        builds?.AdviseUpdateSolutionEvents(this, out buildCookie);

        // The caret moves often: draw the selection in the panel once it stops.
        var moved = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(150) };
        moved.Tick += (_, _) =>
        {
            moved.Stop();
            Controller.CaretMoved();
        };
        EditorViews.Moved += () =>
        {
            moved.Stop();
            moved.Start();
        };
        Current = this;
        Started?.Invoke();
    }

    protected override void Dispose(bool disposing)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (disposing && Controller is not null)
        {
            Controller.Dispose();
            if (buildCookie != 0)
            {
                builds?.UnadviseUpdateSolutionEvents(buildCookie);
            }
        }
        base.Dispose(disposing);
    }

    /// <summary>Runs something of the panel without waiting; an unexpected error goes to the status bar and the activity log.</summary>
    internal void Run(Func<Task> action) => JoinableTaskFactory.RunAsync(async () =>
    {
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            ActivityLog.TryLogError("Patogramer", ex.ToString());
            Ide.Announce($"Patogramer: {ex.Message}");
        }
    }).Task.Forget();

    /// <summary>The panel is open and not behind another tab.</summary>
    internal bool PanelVisible =>
        FindToolWindow(typeof(PanelWindow), 0, false)?.Frame is IVsWindowFrame frame && frame.IsOnScreen(out var shown) == VSConstants.S_OK && shown != 0;

    /// <summary>Shows the panel; optionally changes the mode and fills the message box (and sends it).</summary>
    internal async Task ShowPanelAsync(string? mode = null, string? text = null, bool send = false)
    {
        await JoinableTaskFactory.SwitchToMainThreadAsync();
        if (mode is not null)
        {
            await Controller.Tabs.SetModeAsync(mode);
        }
        var window = (PanelWindow)await ShowToolWindowAsync(typeof(PanelWindow), 0, true, DisposalToken);
        if (text is not null)
        {
            window.Panel.Fill(text, send);
        }
    }

    // --- Languages, solutions and builds -----------------------------------------------------------------
    private void ApplyLanguage()
    {
        var language = I18n.Pick(Settings.Language, System.Globalization.CultureInfo.CurrentUICulture.Name);
        if (language != I18n.Language)
        {
            I18n.Use(language);
            LanguageChanged?.Invoke();
        }
    }

    internal event Action? LanguageChanged;

    private string SolutionKey() => Ide.Solution ?? Ide.WorkspaceFolder ?? "";

    private void OnSolutionChanged(object sender, EventArgs e)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (solutionShown != SolutionKey())
        {
            solutionShown = SolutionKey();
            Run(Controller.SolutionChangedAsync);
        }
    }

    int IVsUpdateSolutionEvents.UpdateSolution_Begin(ref int cancel) => VSConstants.S_OK;

    int IVsUpdateSolutionEvents.UpdateSolution_StartUpdate(ref int cancel) => VSConstants.S_OK;

    int IVsUpdateSolutionEvents.UpdateSolution_Cancel() => VSConstants.S_OK;

    int IVsUpdateSolutionEvents.OnActiveProjectCfgChange(IVsHierarchy hierarchy) => VSConstants.S_OK;

    int IVsUpdateSolutionEvents.UpdateSolution_Done(int succeeded, int modified, int cancelled)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (cancelled != 0)
        {
            return VSConstants.S_OK;
        }
        var build = new FailedCommand(T("Build"), succeeded != 0 ? 0 : 1, Check.Tail(Ide.BuildOutput().Trim()), DateTime.UtcNow);
        if (build.ExitCode == 0)
        {
            Controller.Context.BuildPassed(build);
        }
        else
        {
            Controller.Context.BuildFailed(build);
        }
        return VSConstants.S_OK;
    }
}
