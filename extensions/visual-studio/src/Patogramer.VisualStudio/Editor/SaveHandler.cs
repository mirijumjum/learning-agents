using System.ComponentModel.Composition;
using Microsoft.VisualStudio.Commanding;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Editor.Commanding.Commands;
using Microsoft.VisualStudio.Utilities;

namespace Patogramer.VisualStudio;

/// <summary>Ctrl+S in a file with changes to decide asks first: saving would write a mix of the old and the new lines.</summary>
[Export(typeof(ICommandHandler))]
[Name("Patogramer.Save")]
[ContentType("text")]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class SaveHandler : ICommandHandler<SaveCommandArgs>
{
    public string DisplayName => "Patogramer";

    public CommandState GetCommandState(SaveCommandArgs args) => CommandState.Unspecified;

    public bool ExecuteCommand(SaveCommandArgs args, CommandExecutionContext executionContext)
    {
        if (EditorViews.PathOf(args.TextView) is not { } path || Proposals.Of(path).Count == 0)
        {
            return false;
        }
        Proposals.Run(p => p.SaveReviewedAsync(path));
        return true;
    }
}
