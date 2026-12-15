using Microsoft.VisualStudio.Extensibility.UI;

namespace DevFactory.VisualStudio;

/// <summary>The panel's UI: DevFactoryControl.xaml, bound to <see cref="PanelViewModel"/>.</summary>
internal sealed class DevFactoryControl(PanelViewModel viewModel) : RemoteUserControl(viewModel);
