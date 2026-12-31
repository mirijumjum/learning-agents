using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using Patogramer.Core;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Task = System.Threading.Tasks.Task;

namespace Patogramer.VisualStudio;

[Guid("0d7c2a7e-52b1-4f0e-a3c6-5b8f4e9d1a60")]
public sealed class PanelWindow : ToolWindowPane
{
    public PanelWindow() : base(null)
    {
        Caption = "Patogramer";
        Content = Panel = new PanelControl();
    }

    internal PanelControl Panel { get; }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Panel.Dispose();
        }
        base.Dispose(disposing);
    }
}

/// <summary>The panel: the page of the VS Code extension (media/panel) in a WebView2. It draws the controller's state.</summary>
internal sealed class PanelControl : Grid, IDisposable
{
    private const string Host = "patogramer.example"; // reserved name (RFC 2606): it never leaves this machine
    private const string Page = $"https://{Host}/panel.html";
    private readonly WebView2 web = new();
    private PatogramerPackage? package;
    private readonly StateSender states = new();
    private bool ready;
    private bool drawing;
    private readonly DispatcherTimer pulse = new(DispatcherPriority.Background) { Interval = TimeSpan.FromSeconds(10) };
    private (string Text, bool Send)? pending;

    public PanelControl()
    {
        SetResourceReference(BackgroundProperty, EnvironmentColors.ToolWindowBackgroundBrushKey);
        Loaded += OnLoaded;
        IsVisibleChanged += (_, _) => Draw();
    }

    public void Dispose()
    {
        VSColorTheme.ThemeChanged -= OnThemeChanged;
        if (package is not null)
        {
            package.Controller.Changed -= Draw;
            package.LanguageChanged -= OnLanguageChanged;
        }
        ready = false;
        pulse.Stop();
        web.Dispose();
    }

    /// <summary>Puts a text in the message box; it waits until the page is loaded.</summary>
    public void Fill(string text, bool send)
    {
        if (ready)
        {
            Post(new { type = "input", text, send });
            web.Focus();
        }
        else
        {
            pending = (text, send);
        }
    }

    private void OnLoaded(object sender, RoutedEventArgs e)
    {
        Loaded -= OnLoaded; // docking the window somewhere else loads it again
        ThreadHelper.JoinableTaskFactory.RunAsync(StartAsync).Task.Forget();
    }

    private async Task StartAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        try
        {
            // A window restored with Visual Studio may be here before the package finishes loading.
            var shell = (Microsoft.VisualStudio.Shell.Interop.IVsShell7)Package.GetGlobalService(typeof(Microsoft.VisualStudio.Shell.Interop.SVsShell));
            var id = typeof(PatogramerPackage).GUID;
            await shell.LoadPackageAsync(ref id);
            package = PatogramerPackage.Current ?? throw new InvalidOperationException("PatogramerPackage");
            Children.Add(web);
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Files.DataFolder, "WebView2"));
            await web.EnsureCoreWebView2Async(environment);
        }
        catch (Exception ex)
        {
            Children.Clear();
            var text = new TextBlock
            {
                Text = ex is WebView2RuntimeNotFoundException
                    ? T("The panel needs the Microsoft Edge WebView2 Runtime. Install it from https://developer.microsoft.com/microsoft-edge/webview2 and open the panel again.")
                    : T("The panel could not be opened: {0}", ex.Message),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(12),
            };
            text.SetResourceReference(TextBlock.ForegroundProperty, EnvironmentColors.ToolWindowTextBrushKey);
            Children.Add(text);
            ActivityLog.TryLogError("Patogramer", ex.ToString());
            return;
        }
        var core = web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        var media = Path.Combine(Path.GetDirectoryName(typeof(PanelControl).Assembly.Location)!, "media");
        core.SetVirtualHostNameToFolderMapping(Host, media, CoreWebView2HostResourceAccessKind.Deny);
        // The panel only shows its own page; links open in the browser.
        core.NavigationStarting += (_, e) => e.Cancel = e.Uri != Page;
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            if (e.IsUserInitiated)
            {
                package.Ide.OpenBrowser(e.Uri);
            }
        };
        core.PermissionRequested += (_, e) => e.State = e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead ? CoreWebView2PermissionState.Deny : CoreWebView2PermissionState.Default;
        core.ProcessFailed += (_, e) =>
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
            {
                ready = false;
                core.Reload();
            }
        };
        core.WebMessageReceived += OnMessage;
        pulse.Tick += (_, _) => package.Run(package.Controller.Connection.LookAsync);
        pulse.Start();
        package.Controller.Changed += Draw;
        package.LanguageChanged += OnLanguageChanged;
        VSColorTheme.ThemeChanged += OnThemeChanged;
        web.DefaultBackgroundColor = VSColorTheme.GetThemedColor(EnvironmentColors.ToolWindowBackgroundColorKey);
        core.Navigate(Page);
    }

    private void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (e.Source != Page || package is not { } owner)
        {
            return;
        }
        var message = JObject.Parse(e.WebMessageAsJson);
        var type = message.Value<string>("type");
        if (type == "ready")
        {
            ready = true;
            states.Reset();
            Post(Theme.Message());
            OnLanguageChanged();
        }
        if (type == "dropFiles" && e.AdditionalObjects.OfType<CoreWebView2File>().Select(f => new Uri(f.Path).AbsoluteUri).ToArray() is { Length: > 0 } dropped)
        {
            message["uris"] = new JArray(dropped);
        }
        owner.Run(async () =>
        {
            if (await owner.Controller.HandleAsync(message) is { } reply)
            {
                Post(reply);
            }
        });
        if (type == "ready" && pending is { } input)
        {
            // After the state, which HandleAsync has just asked for.
            pending = null;
            Dispatcher.BeginInvoke(DispatcherPriority.ContextIdle, () => Fill(input.Text, input.Send)).Task.Forget();
        }
    }

    private void OnThemeChanged(ThemeChangedEventArgs e)
    {
        web.DefaultBackgroundColor = VSColorTheme.GetThemedColor(EnvironmentColors.ToolWindowBackgroundColorKey);
        Post(Theme.Message());
    }

    private void OnLanguageChanged()
    {
        Post(new { type = "i18n", language = I18n.Language, bundle = I18n.Bundle });
        Draw();
    }

    /// <summary>Sends the state once, however many things changed meanwhile (an answer comes word by word).</summary>
    private void Draw()
    {
        if (drawing || !ready || !IsVisible)
        {
            return;
        }
        drawing = true;
        Dispatcher.BeginInvoke(DispatcherPriority.Background, () =>
        {
            drawing = false;
            if (ready && package is not null)
            {
                Post(states.Changes(package.Controller.Panel.View()));
            }
        }).Task.Forget();
    }

    private void Post(object message)
    {
        if (ready)
        {
            web.CoreWebView2.PostWebMessageAsJson(JsonConvert.SerializeObject(message, Json.Panel));
        }
    }
}
