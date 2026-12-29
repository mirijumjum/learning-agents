namespace DevFactory.Core;

/// <summary>Keeps up to date what the start screen says is half way in the repository. It asks Git only while that screen is there.</summary>
public sealed class HalfWay : IDisposable
{
    /// <summary>Without a reason to think that it has changed, it is not read again before this.</summary>
    private static readonly TimeSpan Fresh = TimeSpan.FromSeconds(10);

    private readonly Controller host;
    private readonly CancellationTokenSource closed = new();
    private DateTime readAt;
    private bool reading;

    /// <summary>Something changed while it was being read.</summary>
    private bool again;

    public HalfWay(Controller host)
    {
        this.host = host;
        host.Ide.DocumentSaved += OnSaved;
    }

    public Moment? Moment { get; private set; }

    public void Dispose()
    {
        host.Ide.DocumentSaved -= OnSaved;
        closed.Cancel();
    }

    private void OnSaved(string path) => Look(changed: true);

    private bool IsShown => host.History.Current is { Agent: false, Entries.Count: 0 } && host.Ide.PanelVisible;

    /// <param name="changed">Something has happened that may change it.</param>
    public void Look(bool changed = false)
    {
        if (closed.IsCancellationRequested || !IsShown || (!changed && DateTime.UtcNow - readAt < Fresh))
        {
            return;
        }
        if (reading)
        {
            again |= changed;
            return;
        }
        _ = ReadAsync();
    }

    private async Task ReadAsync()
    {
        reading = true;
        readAt = DateTime.UtcNow;
        var now = host.Context.AnyRoot is { } root ? await DevFactory.Core.Moment.OfAsync(root, closed.Token) : null;
        reading = false;
        if (closed.IsCancellationRequested)
        {
            return;
        }
        var different = now != Moment;
        Moment = now;
        if (different)
        {
            host.Notify();
        }
        if (again)
        {
            again = false;
            Look(changed: true);
        }
    }
}
