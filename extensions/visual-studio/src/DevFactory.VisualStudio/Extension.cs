using Microsoft.Extensions.DependencyInjection;
using Microsoft.VisualStudio.Extensibility;

namespace DevFactory.VisualStudio;

/// <summary>
/// DevFactory for Visual Studio: ask, propose code changes, generate tests, review changes and run
/// full tasks with the agents of a DevFactory server, which uses the models of Palantir Foundry.
/// Runs out of process (VisualStudio.Extensibility).
/// </summary>
[VisualStudioContribution]
internal sealed class DevFactoryExtension : Extension
{
    public override ExtensionConfiguration ExtensionConfiguration => new()
    {
        Metadata = new(
            id: "DevFactory.VisualStudio.4f7c1f0e-5d0a-4a7b-9a51-0d2b8f6c9e21",
            version: this.ExtensionAssemblyVersion,
            publisherName: "DevFactory",
            displayName: "DevFactory",
            description: "Agentes de DevFactory con los modelos de Palantir Foundry: preguntar, proponer cambios, generar pruebas y revisar."),
    };

    protected override void InitializeServices(IServiceCollection serviceCollection)
    {
        base.InitializeServices(serviceCollection);
        serviceCollection.AddSingleton<EditorBridge>();
        serviceCollection.AddSingleton<PanelViewModel>();
    }
}
