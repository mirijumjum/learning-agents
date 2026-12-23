using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.Serialization;
using DevFactory.Core;
using Microsoft.VisualStudio.Extensibility;
using Microsoft.VisualStudio.Extensibility.UI;

namespace DevFactory.VisualStudio;

/// <summary>
/// The DevFactory panel. One instance for the whole Visual Studio window: the commands of the menus
/// fill it and run it, the tool window shows it.
/// </summary>
[DataContract]
internal sealed class PanelViewModel : NotifyPropertyChangedObject
{
    internal const int Ask = 0, Edit = 1, Tests = 2, Fix = 3, Refactor = 4, Document = 5, ReviewChanges = 6, FullTask = 7;

    private static readonly string[] KindOfMode = ["", Kinds.Edit, Kinds.Tests, Kinds.Fix, Kinds.Refactor, Kinds.Document];

    private readonly EditorBridge editor;
    private readonly ClientSettings settings = ClientSettings.Load();
    private DevFactoryService? service;
    private ProposalConversation? conversation;
    private CancellationTokenSource? running;
    private Selection? selection;
    private string? root;
    private string? jobId;

    private string serverUrl;
    private string connection = "Sin conectar.";
    private bool showSignIn;
    private bool showSignOut;
    private bool rememberSignIn;
    private int mode = Edit;
    private string selectionText = "";
    private string instruction = "";
    private string sendLabel = "Enviar";
    private bool isBusy;
    private string status = "";
    private string answer = "";
    private string proposalSummary = "";
    private bool hasProposal;
    private string diffTitle = "";
    private string reviewSummary = "";
    private string jobStatus = "";
    private bool hasJob;
    private bool jobFinished;

    public PanelViewModel(EditorBridge editor)
    {
        this.editor = editor;
        serverUrl = settings.ServerUrl;
        rememberSignIn = settings.RememberSignIn;
        ConnectCommand = new AsyncCommand((_, ct) => RunAsync("Conectando…", ConnectAsync, ct));
        SignInCommand = new AsyncCommand((_, ct) => RunAsync("Abre el navegador e inicia sesión con tu cuenta de empresa…", SignInAsync, ct));
        SignOutCommand = new AsyncCommand((_, ct) => RunAsync("", SignOutAsync, ct));
        AddActiveFileCommand = new AsyncCommand(async (_, context, ct) =>
        {
            if (await editor.ActiveAsync(context, ct) is { } active)
            {
                AddContextFile(active.FullPath);
            }
        });
        AddFilesCommand = new AsyncCommand(async (_, ct) =>
        {
            foreach (var file in await editor.PickFilesAsync(root, ct))
            {
                AddContextFile(file);
            }
        });
        ClearContextCommand = new AsyncCommand((_, _) =>
        {
            ContextFiles.Clear();
            ClearSelection();
            ResetConversation();
            return Task.CompletedTask;
        });
        ClearSelectionCommand = new AsyncCommand((_, _) =>
        {
            ClearSelection();
            return Task.CompletedTask;
        });
        SendCommand = new AsyncCommand((_, ct) => RunAsync("Los agentes están trabajando…", SendAsync, ct));
        CancelCommand = new AsyncCommand(async (_, _) =>
        {
            if (running is { } current)
            {
                await current.CancelAsync();
            }
        });
        NewConversationCommand = new AsyncCommand((_, _) =>
        {
            ResetConversation();
            ClearResults();
            return Task.CompletedTask;
        });
        ApplyAllCommand = new AsyncCommand((_, ct) => RunAsync("Aplicando…", ApplyAllAsync, ct));
        DiscardAllCommand = new AsyncCommand(async (_, ct) =>
        {
            foreach (var item in Changes.Where(c => c.CanApply).ToList())
            {
                await DiscardAsync(item, ct);
            }
        });
        ReviewProposalCommand = new AsyncCommand((_, ct) => RunAsync("Revisando la propuesta…", ReviewProposalAsync, ct));
        CancelJobCommand = new AsyncCommand((_, ct) => RunAsync("", CancelJobAsync, ct));
        OpenJobFolderCommand = new AsyncCommand((_, ct) => RunAsync("Descargando el resultado…", OpenJobFolderAsync, ct));
        RefreshJobsCommand = new AsyncCommand((_, ct) => RunAsync("", RefreshJobsAsync, ct));
    }

    // --- Connection -----------------------------------------------------------------------
    [DataMember]
    public string ServerUrl { get => serverUrl; set => SetProperty(ref serverUrl, value); }

    [DataMember]
    public string Connection { get => connection; private set => SetProperty(ref connection, value); }

    [DataMember]
    public bool ShowSignIn { get => showSignIn; private set => SetProperty(ref showSignIn, value); }

    [DataMember]
    public bool ShowSignOut { get => showSignOut; private set => SetProperty(ref showSignOut, value); }

    [DataMember]
    public bool RememberSignIn
    {
        get => rememberSignIn;
        set
        {
            if (SetProperty(ref rememberSignIn, value))
            {
                settings.RememberSignIn = value;
                settings.Save();
            }
        }
    }

    [DataMember]
    public AsyncCommand ConnectCommand { get; }

    [DataMember]
    public AsyncCommand SignInCommand { get; }

    [DataMember]
    public AsyncCommand SignOutCommand { get; }

    // --- What to do -----------------------------------------------------------------------
    [DataMember]
    public IReadOnlyList<string> Modes { get; } =
    [
        "Preguntar",
        "Proponer un cambio",
        "Generar pruebas",
        "Corregir un error",
        "Refactorizar",
        "Documentar",
        "Revisar mis cambios sin confirmar (git)",
        "Tarea completa en el servidor (código, pruebas y documentación)",
    ];

    [DataMember]
    public int Mode
    {
        get => mode;
        set
        {
            if (SetProperty(ref mode, value))
            {
                ResetConversation();
                RaiseNotifyPropertyChangedEvent(nameof(Hint));
            }
        }
    }

    [DataMember]
    public string Hint => mode switch
    {
        Ask => "Tu pregunta sobre los archivos del contexto.",
        Edit => "Qué cambio quieres. Después puedes refinarlo con más instrucciones.",
        Tests => "Opcional: qué casos probar. Vacío = pruebas para la selección o el archivo.",
        Fix => "Describe el error o pega el mensaje del compilador o de la prueba.",
        Refactor => "Qué mejorar sin cambiar el comportamiento.",
        Document => "Opcional: qué documentar. Vacío = comentarios de documentación.",
        ReviewChanges => "Opcional: en qué fijarse. Se envía el diff de git del repositorio.",
        _ => "Describe la tarea completa. Se ejecuta en el servidor y tarda varios minutos.",
    };

    [DataMember]
    public ObservableList<ContextFileItem> ContextFiles { get; } = [];

    [DataMember]
    public string SelectionText { get => selectionText; private set => SetProperty(ref selectionText, value); }

    [DataMember]
    public AsyncCommand AddActiveFileCommand { get; }

    [DataMember]
    public AsyncCommand AddFilesCommand { get; }

    [DataMember]
    public AsyncCommand ClearContextCommand { get; }

    [DataMember]
    public AsyncCommand ClearSelectionCommand { get; }

    [DataMember]
    public string Instruction { get => instruction; set => SetProperty(ref instruction, value); }

    [DataMember]
    public string SendLabel { get => sendLabel; private set => SetProperty(ref sendLabel, value); }

    [DataMember]
    public AsyncCommand SendCommand { get; }

    [DataMember]
    public AsyncCommand CancelCommand { get; }

    [DataMember]
    public AsyncCommand NewConversationCommand { get; }

    [DataMember]
    public bool IsBusy
    {
        get => isBusy;
        private set
        {
            if (SetProperty(ref isBusy, value))
            {
                RaiseNotifyPropertyChangedEvent(nameof(IsIdle));
            }
        }
    }

    [DataMember]
    public bool IsIdle => !isBusy;

    [DataMember]
    public string Status { get => status; private set => SetProperty(ref status, value); }

    // --- Results -----------------------------------------------------------------------------
    [DataMember]
    public string Answer { get => answer; private set => SetProperty(ref answer, value); }

    [DataMember]
    public string ProposalSummary { get => proposalSummary; private set => SetProperty(ref proposalSummary, value); }

    [DataMember]
    public bool HasProposal { get => hasProposal; private set => SetProperty(ref hasProposal, value); }

    [DataMember]
    public ObservableList<ChangeItem> Changes { get; } = [];

    [DataMember]
    public AsyncCommand ApplyAllCommand { get; }

    [DataMember]
    public AsyncCommand DiscardAllCommand { get; }

    [DataMember]
    public AsyncCommand ReviewProposalCommand { get; }

    [DataMember]
    public string DiffTitle { get => diffTitle; private set => SetProperty(ref diffTitle, value); }

    [DataMember]
    public ObservableList<DiffLineItem> DiffLines { get; } = [];

    [DataMember]
    public string ReviewSummary { get => reviewSummary; private set => SetProperty(ref reviewSummary, value); }

    [DataMember]
    public ObservableList<FindingItem> Findings { get; } = [];

    [DataMember]
    public bool HasJob { get => hasJob; private set => SetProperty(ref hasJob, value); }

    [DataMember]
    public string JobStatus { get => jobStatus; private set => SetProperty(ref jobStatus, value); }

    [DataMember]
    public bool JobFinished { get => jobFinished; private set => SetProperty(ref jobFinished, value); }

    [DataMember]
    public ObservableList<string> JobProgress { get; } = [];

    [DataMember]
    public ObservableList<JobItem> Jobs { get; } = [];

    [DataMember]
    public AsyncCommand CancelJobCommand { get; }

    [DataMember]
    public AsyncCommand OpenJobFolderCommand { get; }

    [DataMember]
    public AsyncCommand RefreshJobsCommand { get; }

    // --- Entry points for the menu commands ------------------------------------------------
    /// <summary>Puts the editor's file and selection in the context and chooses what to do.</summary>
    public void Prepare(EditorContext? active, int newMode, string? newInstruction = null)
    {
        if (active is not null)
        {
            AddContextFile(active.FullPath);
            if (active.SelectedText is { Length: > 0 } text && root is not null)
            {
                selection = new Selection(Workspace.ToRelative(root, active.FullPath), text, active.StartLine, active.EndLine);
                SelectionText = $"Selección: {selection.Path}, líneas {selection.StartLine}-{selection.EndLine}";
            }
            else
            {
                ClearSelection();
            }
        }
        Mode = newMode;
        ResetConversation();
        if (newInstruction is not null)
        {
            Instruction = newInstruction;
        }
    }

    public void AddFile(string fullPath) => AddContextFile(fullPath);

    public Task RunNowAsync(CancellationToken ct) => RunAsync("Los agentes están trabajando…", SendAsync, ct);

    // --- Work ------------------------------------------------------------------------------
    private async Task RunAsync(string message, Func<CancellationToken, Task> work, CancellationToken ct)
    {
        if (IsBusy)
        {
            Status = "Espera a que termine lo anterior (o pulsa Cancelar).";
            return;
        }
        IsBusy = true;
        Status = message;
        running = CancellationTokenSource.CreateLinkedTokenSource(ct);
        try
        {
            await work(running.Token);
            if (Status == message)
            {
                Status = "";
            }
        }
        catch (OperationCanceledException)
        {
            Status = "Cancelado.";
        }
        catch (ApiException ex) when (ex.NeedsSignIn)
        {
            Status = "Inicia sesión con tu cuenta de empresa (botón «Iniciar sesión») y vuelve a intentarlo.";
            await RefreshSignInAsync();
        }
        catch (Exception ex) when (ex is ApiException or SignInException or HttpRequestException or InvalidOperationException or IOException or UnauthorizedAccessException or ArgumentException)
        {
            Status = ex.Message;
        }
        finally
        {
            running.Dispose();
            running = null;
            IsBusy = false;
        }
    }

    private async Task<DevFactoryService> ServiceAsync(CancellationToken ct)
    {
        if (service is null || service.Client.BaseAddress.ToString().TrimEnd('/') != ServerUrl.Trim().TrimEnd('/'))
        {
            await ConnectAsync(ct);
        }
        return service!;
    }

    private async Task ConnectAsync(CancellationToken ct)
    {
        if (!Uri.TryCreate(ServerUrl.Trim(), UriKind.Absolute, out _))
        {
            throw new ArgumentException("La dirección del servidor no es válida (ejemplo: https://devfactory.miempresa.local).");
        }
        settings.ServerUrl = ServerUrl.Trim();
        settings.Save();
        service?.Dispose();
        service = null;
        var fresh = new DevFactoryService(settings);
        var info = await fresh.ConnectAsync(ct);
        service = fresh;
        if (!info.Enabled)
        {
            Connection = "Conectado, pero los agentes están apagados en el servidor.";
        }
        await RefreshSignInAsync();
    }

    private async Task RefreshSignInAsync()
    {
        if (service?.Info is null)
        {
            return;
        }
        var needsSignIn = service.UsesCompanySignIn;
        ShowSignIn = needsSignIn && !service.IsSignedIn;
        ShowSignOut = needsSignIn && service.IsSignedIn;
        if (needsSignIn && !service.IsSignedIn)
        {
            Connection = $"Conectado a {service.Client.BaseAddress.Host}. Falta iniciar sesión con tu cuenta de empresa.";
            return;
        }
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            var me = await service.Client.WhoAmIAsync(timeout.Token);
            var model = me.Models.TryGetValue("strong", out var m) ? m.Split('.').Last() : "?";
            var source = me.Mode switch { "palantir" => "Palantir", "local" => "modelo local", _ => "servidor en modo demo" };
            Connection = me.Auth == "company"
                ? $"Conectado como {me.User}. {source}: {model}."
                : $"Conectado. {source}: {model}.";
        }
        catch (HttpRequestException ex)
        {
            Connection = ex.Message;
        }
        catch (ApiException ex)
        {
            ShowSignIn = needsSignIn;
            ShowSignOut = false;
            Connection = ex.NeedsSignIn ? $"Vuelve a iniciar sesión. {ex.Message}" : ex.Message;
        }
    }

    private async Task SignInAsync(CancellationToken ct)
    {
        var current = await ServiceAsync(ct);
        await current.SignInAsync(null, ct);
        Status = "";
        await RefreshSignInAsync();
    }

    private async Task SignOutAsync(CancellationToken ct)
    {
        service?.SignOut();
        await RefreshSignInAsync();
    }

    private async Task SendAsync(CancellationToken ct)
    {
        var current = await ServiceAsync(ct);
        switch (Mode)
        {
            case Ask:
                await AskAsync(current, ct);
                break;
            case ReviewChanges:
                await ReviewChangesAsync(current, ct);
                break;
            case FullTask:
                await StartJobAsync(current, ct);
                break;
            default:
                await ProposeAsync(current, ct);
                break;
        }
    }

    private async Task AskAsync(DevFactoryService current, CancellationToken ct)
    {
        var question = Instruction.Trim();
        if (question.Length == 0)
        {
            throw new ArgumentException("Escribe la pregunta.");
        }
        ClearResults();
        var result = await current.Client.AskAsync(new AskRequest(question, await ReadContextAsync(ct), selection), ct);
        Answer = result.Answer;
        Status = $"Respondido ({result.Tokens} tokens).";
    }

    private async Task ProposeAsync(DevFactoryService current, CancellationToken ct)
    {
        var text = Instruction.Trim();
        if (text.Length == 0)
        {
            text = Mode switch
            {
                Tests => selection is null ? "Write unit tests for this file." : "Write unit tests for the selected code.",
                Document => selection is null ? "Add documentation comments to this file." : "Add documentation comments to the selected code.",
                _ => throw new ArgumentException("Escribe qué quieres cambiar."),
            };
        }
        if (conversation is null)
        {
            var files = await ReadContextAsync(ct);
            if (files.Count == 0)
            {
                throw new ArgumentException("Añade al menos un archivo al contexto (botón «Archivo activo» o «Añadir…»).");
            }
            conversation = new ProposalConversation(KindOfMode[Mode], files, selection);
        }
        var proposal = await current.Client.ProposeAsync(conversation.Request(text), ct);
        conversation.Accept(text, proposal);
        ShowProposal(proposal.Summary);
        Instruction = "";
        SendLabel = "Refinar la propuesta";
        Status = conversation.Changes.Count == 0
            ? $"Sin cambios ({proposal.Tokens} tokens)."
            : $"{conversation.Changes.Count} archivo(s) cambiado(s) ({proposal.Tokens} tokens). Revisa el diff y aplica.";
    }

    private void ShowProposal(string summary)
    {
        Answer = "";
        ClearReview();
        ProposalSummary = summary;
        HasProposal = true;
        Changes.Clear();
        foreach (var pending in conversation!.Changes)
        {
            Changes.Add(new ChangeItem(pending, ShowDiffAsync, (item, ct) => RunAsync("Aplicando…", c => ApplyAsync(item, c), ct), DiscardAsync));
        }
        if (Changes.Count > 0)
        {
            _ = ShowDiffAsync(Changes[0], CancellationToken.None);
        }
        else
        {
            DiffLines.Clear();
            DiffTitle = "";
        }
    }

    private Task ShowDiffAsync(ChangeItem item, CancellationToken ct)
    {
        DiffTitle = $"{item.Path} ({item.Counts})";
        DiffLines.Clear();
        foreach (var line in item.Pending.Diff())
        {
            DiffLines.Add(new DiffLineItem(line));
        }
        return Task.CompletedTask;
    }

    private async Task ApplyAsync(ChangeItem item, CancellationToken ct)
    {
        if (!item.CanApply || root is null || conversation is null)
        {
            return;
        }
        var pending = item.Pending;
        var full = Workspace.ToFull(root, pending.Path);
        if (pending.IsSensitive && !await editor.ConfirmAsync(
                $"{pending.Path} es un archivo sensible (CI, configuración o secretos). ¿Aplicar el cambio propuesto?", ct))
        {
            return;
        }
        var current = await editor.ReadAsync(full, ct);
        if (pending.Conflicts(current) && !await editor.ConfirmAsync(
                $"{pending.Path} cambió desde que se hizo la propuesta. Si aplicas, se pierden esos cambios. ¿Aplicar de todos modos?", ct))
        {
            item.State = "no aplicado: el archivo cambió";
            return;
        }
        try
        {
            switch (pending.Action)
            {
                case "delete":
                    if (!await editor.ConfirmAsync($"¿Borrar {pending.Path}? Irá a la Papelera de reciclaje.", ct))
                    {
                        return;
                    }
                    await editor.DeleteAsync(full, ct);
                    item.State = "borrado (en la Papelera)";
                    break;
                case "create" when current is null:
                    await editor.CreateAsync(full, pending.Change.Content, ct);
                    item.State = "creado; añádelo al proyecto si no usa el formato SDK";
                    break;
                default:
                    await editor.ReplaceAsync(full, pending.Change.Content, ct);
                    item.State = "aplicado sin guardar (Ctrl+Z deshace, Ctrl+S guarda)";
                    break;
            }
            conversation.MarkApplied(pending);
            item.CanApply = false;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            pending.Status = ChangeStatus.Failed;
            item.State = $"error: {ex.Message}";
        }
    }

    private async Task ApplyAllAsync(CancellationToken ct)
    {
        foreach (var item in Changes.Where(c => c.CanApply).ToList())
        {
            await ApplyAsync(item, ct);
        }
        Status = "Hecho. Revisa los archivos y guarda (Ctrl+Mayús+S).";
    }

    private Task DiscardAsync(ChangeItem item, CancellationToken ct)
    {
        if (item.CanApply && conversation is not null)
        {
            conversation.Discard(item.Pending);
            item.CanApply = false;
            item.State = "descartado";
        }
        return Task.CompletedTask;
    }

    private async Task ReviewProposalAsync(CancellationToken ct)
    {
        var current = await ServiceAsync(ct);
        var diff = string.Concat(Changes.Where(c => c.CanApply).Select(c => string.Join("\n", c.Pending.Diff().Select(l => l.Text)) + "\n"));
        if (diff.Trim().Length == 0)
        {
            throw new ArgumentException("No hay cambios pendientes que revisar.");
        }
        var review = await current.Client.ReviewAsync(new ReviewRequest(diff, "Review this proposed change before it is applied.", []), ct);
        ShowReview(review);
    }

    private async Task ReviewChangesAsync(DevFactoryService current, CancellationToken ct)
    {
        if (root is null)
        {
            throw new ArgumentException("Abre o añade un archivo del repositorio para saber qué repositorio revisar.");
        }
        var diff = await Workspace.GitDiffAsync(root, 380_000, ct);
        if (diff.Trim().Length == 0)
        {
            throw new ArgumentException("No hay cambios sin confirmar en el repositorio.");
        }
        ClearResults();
        ShowReview(await current.Client.ReviewAsync(new ReviewRequest(diff, Instruction.Trim(), []), ct));
    }

    private void ShowReview(Review review)
    {
        ReviewSummary = review.Summary;
        Findings.Clear();
        foreach (var finding in review.Findings)
        {
            Findings.Add(new FindingItem(finding, OpenFindingAsync));
        }
        Status = $"{review.Findings.Count} hallazgo(s) ({review.Tokens} tokens).";
    }

    private async Task OpenFindingAsync(Finding finding, CancellationToken ct)
    {
        if (root is null)
        {
            return;
        }
        try
        {
            await editor.OpenAtLineAsync(Workspace.ToFull(root, finding.Path), finding.Line, ct);
        }
        catch (Exception ex) when (ex is InvalidOperationException or IOException)
        {
            Status = ex.Message;
        }
    }

    // --- Full tasks (jobs) -------------------------------------------------------------------
    private async Task StartJobAsync(DevFactoryService current, CancellationToken ct)
    {
        var prompt = Instruction.Trim();
        if (prompt.Length == 0)
        {
            throw new ArgumentException("Describe la tarea.");
        }
        ClearResults();
        var job = await current.Client.CreateJobAsync(new JobRequest(prompt, settings.LanguageList()), ct);
        await FollowJobAsync(current, job.Id, ct);
    }

    private async Task FollowJobAsync(DevFactoryService current, string id, CancellationToken ct)
    {
        jobId = id;
        HasJob = true;
        JobFinished = false;
        JobProgress.Clear();
        var shown = 0;
        while (true)
        {
            var job = await current.Client.GetJobAsync(id, ct);
            foreach (var line in job.Progress.Skip(shown))
            {
                JobProgress.Add(line.Length > 26 ? $"{line[11..19]} {line[26..]}" : line); // "2026-01-31T10:00:00+00:00 text"
            }
            shown = job.Progress.Count;
            JobStatus = job.Status switch
            {
                "queued" => "En cola…",
                "running" => "Trabajando…",
                "done" => $"Terminado: {ResultText(job)}",
                "cancelled" => "Cancelado.",
                _ => $"Error: {job.Error}",
            };
            if (job.Status is "done" or "error" or "cancelled")
            {
                JobFinished = true;
                return;
            }
            Status = "La tarea sigue en el servidor aunque cierres esta ventana. «Cancelar» deja de seguirla.";
            await Task.Delay(TimeSpan.FromSeconds(3), ct);
        }
    }

    private static string ResultText(Job job) =>
        job.Result is { } result && result.TryGetProperty("status", out var s)
            ? s.GetString() switch { "passed" => "todas las pruebas pasan", "tests_failed" => "hay pruebas que fallan", _ => "pruebas no ejecutadas" }
            : "listo";

    private async Task CancelJobAsync(CancellationToken ct)
    {
        if (jobId is not null && service is not null)
        {
            await service.Client.CancelJobAsync(jobId, ct);
            JobStatus = "Cancelando…";
        }
    }

    private async Task OpenJobFolderAsync(CancellationToken ct)
    {
        if (jobId is null || service is null)
        {
            return;
        }
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DevFactory", "jobs", jobId[..8]);
        if (!Directory.Exists(folder))
        {
            var zip = await service.Client.DownloadArtifactsAsync(jobId, ct);
            Directory.CreateDirectory(folder);
            using var archive = new ZipArchive(new MemoryStream(zip));
            archive.ExtractToDirectory(folder); // .NET refuses entries that would land outside the folder
        }
        Process.Start(new ProcessStartInfo("explorer.exe") { ArgumentList = { folder }, UseShellExecute = false });
    }

    private async Task RefreshJobsAsync(CancellationToken ct)
    {
        var current = await ServiceAsync(ct);
        var list = await current.Client.ListJobsAsync(ct);
        Jobs.Clear();
        foreach (var job in list.Jobs.Take(15))
        {
            Jobs.Add(new JobItem(job, (id, c) => RunAsync("", t => FollowJobAsync(current, id, t), c)));
        }
    }

    // --- Context -----------------------------------------------------------------------------
    private void AddContextFile(string fullPath)
    {
        var fileRoot = Workspace.FindRoot(fullPath);
        if (root is not null && !string.Equals(root, fileRoot, StringComparison.OrdinalIgnoreCase))
        {
            if (ContextFiles.Count > 0)
            {
                Status = $"{Path.GetFileName(fullPath)} es de otro repositorio: se ha empezado un contexto nuevo.";
            }
            ContextFiles.Clear();
            ClearSelection();
        }
        root = fileRoot;
        var relative = Workspace.ToRelative(root, fullPath);
        if (ContextFiles.Any(f => string.Equals(f.FullPath, fullPath, StringComparison.OrdinalIgnoreCase)))
        {
            return;
        }
        if (!Workspace.IsText(fullPath))
        {
            Status = $"{relative} no parece un archivo de texto o es demasiado grande.";
            return;
        }
        ContextFiles.Add(new ContextFileItem(fullPath, relative, item =>
        {
            ContextFiles.Remove(item);
            if (selection is not null && string.Equals(selection.Path, item.Path, StringComparison.OrdinalIgnoreCase))
            {
                ClearSelection();
            }
            ResetConversation();
            return Task.CompletedTask;
        }));
        ResetConversation();
    }

    private async Task<List<SourceFile>> ReadContextAsync(CancellationToken ct)
    {
        var files = new List<SourceFile>();
        foreach (var item in ContextFiles.ToList())
        {
            var text = await editor.ReadAsync(item.FullPath, ct);
            if (text is not null)
            {
                files.Add(new SourceFile(item.Path, text));
            }
        }
        return files;
    }

    private void ClearSelection()
    {
        selection = null;
        SelectionText = "";
    }

    private void ResetConversation()
    {
        conversation = null;
        SendLabel = Mode switch { Ask => "Preguntar", ReviewChanges => "Revisar", FullTask => "Enviar la tarea", _ => "Proponer" };
    }

    private void ClearResults()
    {
        Answer = "";
        ProposalSummary = "";
        HasProposal = false;
        Changes.Clear();
        DiffLines.Clear();
        DiffTitle = "";
        ClearReview();
        HasJob = false;
    }

    private void ClearReview()
    {
        ReviewSummary = "";
        Findings.Clear();
    }
}
