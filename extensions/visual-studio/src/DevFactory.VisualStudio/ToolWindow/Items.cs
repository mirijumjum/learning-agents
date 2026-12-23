using System.Runtime.Serialization;
using DevFactory.Core;
using Microsoft.VisualStudio.Extensibility.UI;

namespace DevFactory.VisualStudio;

/// <summary>A file the agents will see.</summary>
[DataContract]
internal sealed class ContextFileItem
{
    public ContextFileItem(string fullPath, string relative, Func<ContextFileItem, Task> remove)
    {
        FullPath = fullPath;
        Path = relative;
        RemoveCommand = new AsyncCommand((_, _) => remove(this));
    }

    public string FullPath { get; }

    [DataMember]
    public string Path { get; }

    [DataMember]
    public AsyncCommand RemoveCommand { get; }
}

/// <summary>One proposed change in the list, with its own buttons.</summary>
[DataContract]
internal sealed class ChangeItem : NotifyPropertyChangedObject
{
    private string state = "";
    private bool canApply = true;

    public ChangeItem(PendingChange pending, Func<ChangeItem, CancellationToken, Task> showDiff,
        Func<ChangeItem, CancellationToken, Task> apply, Func<ChangeItem, CancellationToken, Task> discard)
    {
        Pending = pending;
        var (added, removed) = DiffText.Count(pending.Diff());
        Action = pending.Action switch { "create" => "NUEVO", "delete" => "BORRAR", _ => "CAMBIO" };
        Counts = pending.Action == "delete" ? $"-{removed}" : $"+{added} -{removed}";
        Warning = pending.IsSensitive ? "archivo sensible: revísalo con cuidado" : "";
        ShowDiffCommand = new AsyncCommand((_, ct) => showDiff(this, ct));
        ApplyCommand = new AsyncCommand((_, ct) => apply(this, ct));
        DiscardCommand = new AsyncCommand((_, ct) => discard(this, ct));
    }

    public PendingChange Pending { get; }

    [DataMember]
    public string Path => Pending.Path;

    [DataMember]
    public string Action { get; }

    [DataMember]
    public string Counts { get; }

    [DataMember]
    public string Warning { get; }

    [DataMember]
    public string State { get => state; set => SetProperty(ref state, value); }

    [DataMember]
    public bool CanApply { get => canApply; set => SetProperty(ref canApply, value); }

    [DataMember]
    public AsyncCommand ShowDiffCommand { get; }

    [DataMember]
    public AsyncCommand ApplyCommand { get; }

    [DataMember]
    public AsyncCommand DiscardCommand { get; }
}

[DataContract]
internal sealed class DiffLineItem(DiffLine line)
{
    [DataMember]
    public string Text { get; } = line.Text.Length > 400 ? line.Text[..400] + " …" : line.Text;

    /// <summary>"added", "removed", "hunk", "header" or "context": the XAML colours by it.</summary>
    [DataMember]
    public string Kind { get; } = line.Kind.ToString().ToLowerInvariant();
}

[DataContract]
internal sealed class FindingItem(Finding finding, Func<Finding, CancellationToken, Task> open)
{
    [DataMember]
    public string Severity { get; } = finding.Severity switch { "error" => "ERROR", "warning" => "AVISO", _ => "INFO" };

    [DataMember]
    public string Location { get; } = $"{finding.Path}:{finding.Line}";

    [DataMember]
    public string Message { get; } = finding.Message;

    [DataMember]
    public AsyncCommand OpenCommand { get; } = new AsyncCommand((_, ct) => open(finding, ct));
}

[DataContract]
internal sealed class JobItem(JobSummary job, Func<string, CancellationToken, Task> show)
{
    [DataMember]
    public string Text { get; } = $"{job.Created[..Math.Min(16, job.Created.Length)].Replace('T', ' ')}  {job.Status,-10}  {(job.Prompt.Length > 70 ? job.Prompt[..70] + "…" : job.Prompt)}";

    [DataMember]
    public AsyncCommand ShowCommand { get; } = new AsyncCommand((_, ct) => show(job.Id, ct));
}
