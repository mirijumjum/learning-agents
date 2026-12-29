using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DevFactory.Core;

/// <summary>
/// What the panel draws is sent to it once; then, only the parts that change. An answer that is being written does not
/// carry the whole conversation with each word.
/// </summary>
public sealed class StateSender
{
    private JObject sent = [];

    /// <summary>The panel starts again, and has nothing.</summary>
    public void Reset() => sent = [];

    /// <summary>The message for the panel: the parts that are not as they were, those that are gone, and from which message the history goes.</summary>
    public JObject Changes(object state)
    {
        var now = JObject.FromObject(state, JsonSerializer.Create(Json.Panel));
        var changed = new JObject(now.Properties().Where(p => p.Name != "history" && !JToken.DeepEquals(sent[p.Name], p.Value)));
        var gone = sent.Properties().Select(p => p.Name).Where(name => now[name] is null);
        var (before, history) = (sent["history"] as JArray ?? [], now["history"] as JArray ?? []);
        var from = before.Zip(history, JToken.DeepEquals).TakeWhile(same => same).Count();
        if (from < history.Count || from < before.Count || sent.Count == 0)
        {
            changed["history"] = new JArray(history.Skip(from));
        }
        var message = new JObject { ["type"] = "state", ["state"] = changed, ["gone"] = new JArray(gone), ["from"] = from };
        sent = now;
        return message;
    }
}
