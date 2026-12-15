using Microsoft.VisualStudio.Extensibility;
using Microsoft.VisualStudio.Extensibility.ToolWindows;
using Microsoft.VisualStudio.RpcContracts.RemoteUI;

namespace DevFactory.VisualStudio;

[VisualStudioContribution]
internal sealed class DevFactoryToolWindow : ToolWindow
{
    private static readonly Guid SolutionExplorer = new("3ae79031-e1bc-11d0-8f78-00a0c9110057");
    private readonly PanelViewModel viewModel;

    public DevFactoryToolWindow(PanelViewModel viewModel)
    {
        this.viewModel = viewModel;
        Title = "DevFactory";
    }

    public override ToolWindowConfiguration ToolWindowConfiguration => new()
    {
        Placement = ToolWindowPlacement.DockedTo(SolutionExplorer),
        AllowAutoCreation = true,
    };

    public override Task<IRemoteUserControl> GetContentAsync(CancellationToken cancellationToken) =>
        Task.FromResult<IRemoteUserControl>(new DevFactoryControl(viewModel));
}
