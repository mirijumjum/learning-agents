using Microsoft.VisualStudio.Extensibility;
using Microsoft.VisualStudio.Extensibility.Commands;

namespace DevFactory.VisualStudio;

/// <summary>Where the commands appear: Extensions > DevFactory, and the editor's right-click menu.</summary>
internal static class Menus
{
    // guidSHLMainMenu / IDG_VS_CODEWIN_TEXTEDIT (vsshlids.h): the editing group of the code window context menu.
    private static readonly Guid ShellMainMenu = new("d309f791-903f-11d0-9efc-00a0c911004f");
    private const uint CodeWindowEditGroup = 0x01C0;

    [VisualStudioContribution]
    public static MenuConfiguration MainMenu => new("%DevFactory.Menu%")
    {
        Placements = [CommandPlacement.KnownPlacements.ExtensionsMenu],
        Children =
        [
            MenuChild.Command<OpenPanelCommand>(),
            MenuChild.Separator,
            MenuChild.Command<AskCommand>(),
            MenuChild.Command<ExplainCommand>(),
            MenuChild.Command<ProposeCommand>(),
            MenuChild.Command<TestsCommand>(),
            MenuChild.Command<FixCommand>(),
            MenuChild.Command<DocumentCommand>(),
            MenuChild.Separator,
            MenuChild.Command<AddFileCommand>(),
            MenuChild.Command<ReviewChangesCommand>(),
            MenuChild.Command<FullTaskCommand>(),
        ],
    };

    [VisualStudioContribution]
    public static MenuConfiguration EditorMenu => new("%DevFactory.Menu%")
    {
        Placements = [CommandPlacement.VsctParent(ShellMainMenu, CodeWindowEditGroup, 0x0F00)],
        Children =
        [
            MenuChild.Command<AskCommand>(),
            MenuChild.Command<ExplainCommand>(),
            MenuChild.Command<ProposeCommand>(),
            MenuChild.Command<TestsCommand>(),
            MenuChild.Command<FixCommand>(),
            MenuChild.Command<DocumentCommand>(),
            MenuChild.Separator,
            MenuChild.Command<AddFileCommand>(),
        ],
    };

    /// <summary>Only when a text editor is active.</summary>
    public static ActivationConstraint InEditor => ActivationConstraint.ClientContext(ClientContextKey.Shell.ActiveEditorContentType, ".+");
}

/// <summary>Shared behaviour: take the editor's file and selection, fill the panel, show it, maybe run it.</summary>
internal abstract class PanelCommand(PanelViewModel panel, EditorBridge editor) : Command
{
    protected abstract int Mode { get; }

    /// <summary>A default instruction; when set, the command runs at once.</summary>
    protected virtual string? RunWith => null;

    protected virtual bool UsesEditor => true;

    public override async Task ExecuteCommandAsync(IClientContext context, CancellationToken cancellationToken)
    {
        var active = UsesEditor ? await editor.ActiveAsync(context, cancellationToken) : null;
        panel.Prepare(active, Mode, RunWith);
        await editor.ShowPanelAsync(cancellationToken);
        if (RunWith is not null)
        {
            await panel.RunNowAsync(cancellationToken);
        }
    }
}

[VisualStudioContribution]
internal sealed class OpenPanelCommand(EditorBridge editor) : Command
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.OpenPanel%")
    {
        Placements = [CommandPlacement.KnownPlacements.ViewOtherWindowsMenu],
        Icon = new(ImageMoniker.KnownValues.ToolWindow, IconSettings.IconAndText),
    };

    public override Task ExecuteCommandAsync(IClientContext context, CancellationToken cancellationToken) => editor.ShowPanelAsync(cancellationToken);
}

[VisualStudioContribution]
internal sealed class AskCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Ask%")
    {
        Icon = new(ImageMoniker.KnownValues.QuestionMark, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    protected override int Mode => PanelViewModel.Ask;
}

[VisualStudioContribution]
internal sealed class ExplainCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Explain%")
    {
        Icon = new(ImageMoniker.KnownValues.CodeInformation, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    protected override int Mode => PanelViewModel.Ask;

    protected override string? RunWith => "Explica qué hace este código, paso a paso, y señala posibles problemas.";
}

[VisualStudioContribution]
internal sealed class ProposeCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Propose%")
    {
        Icon = new(ImageMoniker.KnownValues.Edit, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    protected override int Mode => PanelViewModel.Edit;
}

[VisualStudioContribution]
internal sealed class TestsCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Tests%")
    {
        Icon = new(ImageMoniker.KnownValues.AddTest, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    protected override int Mode => PanelViewModel.Tests;

    protected override string? RunWith => "";
}

[VisualStudioContribution]
internal sealed class FixCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Fix%")
    {
        Icon = new(ImageMoniker.KnownValues.Bug, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    protected override int Mode => PanelViewModel.Fix;
}

[VisualStudioContribution]
internal sealed class DocumentCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Document%")
    {
        Icon = new(ImageMoniker.KnownValues.Document, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    protected override int Mode => PanelViewModel.Document;

    protected override string? RunWith => "";
}

[VisualStudioContribution]
internal sealed class ReviewChangesCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.Review%")
    {
        Icon = new(ImageMoniker.KnownValues.CodeReview, IconSettings.IconAndText),
    };

    protected override int Mode => PanelViewModel.ReviewChanges;

    protected override string? RunWith => "";
}

[VisualStudioContribution]
internal sealed class FullTaskCommand(PanelViewModel panel, EditorBridge editor) : PanelCommand(panel, editor)
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.FullTask%")
    {
        Icon = new(ImageMoniker.KnownValues.Run, IconSettings.IconAndText),
    };

    protected override int Mode => PanelViewModel.FullTask;

    protected override bool UsesEditor => false;
}

[VisualStudioContribution]
internal sealed class AddFileCommand(PanelViewModel panel, EditorBridge editor) : Command
{
    public override CommandConfiguration CommandConfiguration => new("%DevFactory.AddFile%")
    {
        Icon = new(ImageMoniker.KnownValues.AddDocument, IconSettings.IconAndText),
        EnabledWhen = Menus.InEditor,
    };

    public override async Task ExecuteCommandAsync(IClientContext context, CancellationToken cancellationToken)
    {
        if (await editor.ActiveAsync(context, cancellationToken) is { } active)
        {
            panel.AddFile(active.FullPath);
        }
        await editor.ShowPanelAsync(cancellationToken);
    }
}
