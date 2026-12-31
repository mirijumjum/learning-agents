using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Threading;
using Patogramer.Core;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;

namespace Patogramer.VisualStudio;

/// <summary>A small window with Visual Studio's colors, some content and its buttons.</summary>
internal abstract class ThemedDialog : DialogWindow
{
    private readonly StackPanel buttons = new() { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 14, 0, 0) };

    protected ThemedDialog(string title)
    {
        Title = title;
        ShowInTaskbar = false;
        HasMaximizeButton = false;
        HasMinimizeButton = false;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        SetResourceReference(BackgroundProperty, ThemedDialogColors.WindowPanelBrushKey);
        SetResourceReference(ForegroundProperty, ThemedDialogColors.WindowPanelTextBrushKey);
        if (Application.Current.TryFindResource(VsResourceKeys.ThemedDialogDefaultStylesKey) is ResourceDictionary styles)
        {
            Resources.MergedDictionaries.Add(styles);
        }
    }

    protected void Fill(UIElement content)
    {
        var layout = new DockPanel { Margin = new Thickness(16) };
        DockPanel.SetDock(buttons, Dock.Bottom);
        layout.Children.Add(buttons);
        layout.Children.Add(content);
        Content = layout;
    }

    protected Button AddButton(string text, Action? press, bool isDefault = false, bool isCancel = false)
    {
        var button = new Button { Content = text, MinWidth = 88, MinHeight = 24, Padding = new Thickness(10, 2, 10, 2), Margin = new Thickness(8, 0, 0, 0), IsDefault = isDefault, IsCancel = isCancel };
        if (press is not null)
        {
            button.Click += (_, _) => press();
        }
        buttons.Children.Add(button);
        return button;
    }

    protected static TextBlock Text(string text, double top = 0) => new() { Text = text, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, top, 0, 0) };
}

internal sealed class ConfirmDialog : ThemedDialog
{
    /// <param name="actions">The buttons, the usual one first; Cancel goes after them.</param>
    public ConfirmDialog(string message, string detail, params string[] actions) : base("Patogramer")
    {
        Width = 480;
        SizeToContent = SizeToContent.Height;
        ResizeMode = ResizeMode.NoResize;
        var content = new StackPanel();
        var main = Text(message);
        main.FontWeight = FontWeights.SemiBold;
        content.Children.Add(main);
        if (detail.Length > 0)
        {
            content.Children.Add(new ScrollViewer { Content = Text(detail, 10), MaxHeight = 260, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
        }
        for (var i = 0; i < actions.Length; i++)
        {
            var mine = i;
            AddButton(actions[i], () =>
            {
                Chosen = mine;
                DialogResult = true;
            }, isDefault: i == 0);
        }
        AddButton(T("Cancel"), null, isCancel: true);
        AutomationProperties.SetHelpText(this, $"{message} {detail}");
        Fill(content);
    }

    public int Chosen { get; private set; }
}

internal sealed class InputDialog : ThemedDialog
{
    private readonly TextBox box = new() { Margin = new Thickness(0, 8, 0, 0) };
    private readonly PasswordBox secret = new() { Margin = new Thickness(0, 8, 0, 0) };
    private readonly bool password;

    public InputDialog(string title, string prompt, string value, bool password) : base(title)
    {
        this.password = password;
        Width = 480;
        SizeToContent = SizeToContent.Height;
        ResizeMode = ResizeMode.NoResize;
        var content = new StackPanel();
        if (prompt.Length > 0)
        {
            content.Children.Add(Text(prompt));
        }
        Control field = password ? secret : box;
        AutomationProperties.SetName(field, title);
        secret.SetResourceReference(BackgroundProperty, CommonControlsColors.TextBoxBackgroundBrushKey);
        secret.SetResourceReference(ForegroundProperty, CommonControlsColors.TextBoxTextBrushKey);
        secret.SetResourceReference(PasswordBox.CaretBrushProperty, CommonControlsColors.TextBoxTextBrushKey);
        content.Children.Add(field);
        box.Text = value;
        box.SelectAll();
        AddButton(T("OK"), () => DialogResult = true, isDefault: true);
        AddButton(T("Cancel"), null, isCancel: true);
        Fill(content);
        Loaded += (_, _) => field.Focus();
    }

    public string Value => password ? secret.Password : box.Text;
}

/// <summary>A list with a search box: to choose one row (with its buttons), or to tick several.</summary>
internal sealed class PickDialog : ThemedDialog
{
    private readonly Func<string, IReadOnlyList<PickItem>> search;
    private readonly bool many;
    private readonly TextBox box = new() { Margin = new Thickness(0, 8, 0, 8) };
    private readonly ListBox list = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch };

    /// <param name="ticked">Null to choose one row.</param>
    public PickDialog(string title, string hint, Func<string, IReadOnlyList<PickItem>> search, IEnumerable<string>? ticked) : base(title)
    {
        this.search = search;
        many = ticked is not null;
        Ticked = new HashSet<string>(ticked ?? []);
        (Width, Height, MinWidth, MinHeight) = (640, 520, 360, 260);
        ResizeMode = ResizeMode.CanResize;

        AutomationProperties.SetName(box, hint);
        AutomationProperties.SetName(list, title);
        ScrollViewer.SetHorizontalScrollBarVisibility(list, ScrollBarVisibility.Disabled);
        VirtualizingPanel.SetIsVirtualizingWhenGrouping(list, true);
        list.GroupStyle.Add(new GroupStyle { HeaderTemplate = HeaderTemplate() });
        list.SetResourceReference(BackgroundProperty, CommonControlsColors.TextBoxBackgroundBrushKey);
        list.SetResourceReference(ForegroundProperty, CommonControlsColors.TextBoxTextBrushKey);

        // Rebuilding thousands of rows on every key would be slow to type in.
        var typed = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(120) };
        typed.Tick += (_, _) =>
        {
            typed.Stop();
            Search();
        };
        box.TextChanged += (_, _) =>
        {
            typed.Stop();
            typed.Start();
        };
        box.PreviewKeyDown += OnBoxKey;
        list.PreviewKeyDown += OnListKey;
        list.MouseDoubleClick += (_, _) =>
        {
            if (!many)
            {
                Choose(PickAction.Open);
            }
        };

        var top = new StackPanel();
        top.Children.Add(Text(hint));
        top.Children.Add(box);
        DockPanel.SetDock(top, Dock.Top);
        var content = new DockPanel();
        content.Children.Add(top);
        content.Children.Add(list);

        if (many)
        {
            AddButton(T("OK"), () => DialogResult = true, isDefault: true);
        }
        else
        {
            var rename = AddButton(T("Rename"), () => Choose(PickAction.Rename));
            var delete = AddButton(T("Delete"), () => Choose(PickAction.Delete));
            var open = AddButton(T("Open"), () => Choose(PickAction.Open), isDefault: true);
            void Enable()
            {
                var item = Selected;
                (rename.IsEnabled, delete.IsEnabled, open.IsEnabled) = (item?.CanEdit == true, item?.CanEdit == true, item is not null);
            }
            var editable = search("").Any(i => i.CanEdit);
            rename.Visibility = delete.Visibility = editable ? Visibility.Visible : Visibility.Collapsed;
            list.SelectionChanged += (_, _) => Enable();
            Enable();
        }
        AddButton(T("Cancel"), null, isCancel: true);
        Fill(content);
        Search();
        Loaded += (_, _) => box.Focus();
    }

    public HashSet<string> Ticked { get; }

    public (PickItem Item, PickAction Action)? Chosen { get; private set; }

    private PickItem? Selected => (list.SelectedItem as Row)?.Item;

    private void Choose(PickAction action)
    {
        if (Selected is { } item && (action == PickAction.Open || item.CanEdit))
        {
            Chosen = (item, action);
            DialogResult = true;
        }
    }

    private void Search()
    {
        var rows = new ListCollectionView(search(box.Text.Trim()).Select(i => new Row(i, this)).ToList());
        if (rows.Cast<Row>().Any(r => r.Section.Length > 0))
        {
            rows.GroupDescriptions.Add(new PropertyGroupDescription(nameof(Row.Section)));
        }
        list.ItemTemplate ??= RowTemplate();
        list.ItemsSource = rows;
        list.SelectedIndex = rows.Count > 0 ? 0 : -1;
    }

    private void OnBoxKey(object sender, KeyEventArgs e)
    {
        var step = e.Key switch { Key.Down => 1, Key.Up => -1, _ => 0 };
        if (step != 0 && list.Items.Count > 0)
        {
            list.SelectedIndex = Math.Max(0, Math.Min(list.Items.Count - 1, list.SelectedIndex + step));
            list.ScrollIntoView(list.SelectedItem);
            if (many)
            {
                (list.ItemContainerGenerator.ContainerFromIndex(list.SelectedIndex) as ListBoxItem)?.Focus(); // Space ticks it there
            }
            e.Handled = true;
        }
    }

    private void OnListKey(object sender, KeyEventArgs e)
    {
        if (many && e.Key == Key.Space && list.SelectedItem is Row row)
        {
            row.IsTicked = !row.IsTicked;
            e.Handled = true;
        }
    }

    private static DataTemplate HeaderTemplate()
    {
        var text = new FrameworkElementFactory(typeof(TextBlock));
        text.SetBinding(TextBlock.TextProperty, new Binding("Name"));
        text.SetValue(TextBlock.FontWeightProperty, FontWeights.SemiBold);
        text.SetValue(MarginProperty, new Thickness(4, 8, 4, 2));
        return new DataTemplate { VisualTree = text };
    }

    private DataTemplate RowTemplate()
    {
        var row = new FrameworkElementFactory(typeof(DockPanel));
        row.SetValue(MarginProperty, new Thickness(2));
        if (many)
        {
            var tick = new FrameworkElementFactory(typeof(CheckBox));
            tick.SetBinding(System.Windows.Controls.Primitives.ToggleButton.IsCheckedProperty, new Binding(nameof(Row.IsTicked)) { Mode = BindingMode.TwoWay });
            tick.SetValue(FocusableProperty, false);
            tick.SetValue(MarginProperty, new Thickness(0, 0, 6, 0));
            tick.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            row.AppendChild(tick);
        }
        var label = new FrameworkElementFactory(typeof(TextBlock));
        label.SetBinding(TextBlock.TextProperty, new Binding(nameof(Row.Label)));
        row.AppendChild(label);
        var description = new FrameworkElementFactory(typeof(TextBlock));
        description.SetBinding(TextBlock.TextProperty, new Binding(nameof(Row.Description)));
        description.SetValue(TextBlock.TextTrimmingProperty, TextTrimming.CharacterEllipsis);
        description.SetValue(OpacityProperty, 0.75);
        description.SetValue(MarginProperty, new Thickness(10, 0, 0, 0));
        row.AppendChild(description);
        return new DataTemplate { VisualTree = row };
    }

    /// <summary>A row of the list; public members for the bindings.</summary>
    private sealed class Row(PickItem item, PickDialog dialog) : System.ComponentModel.INotifyPropertyChanged
    {
        public event System.ComponentModel.PropertyChangedEventHandler? PropertyChanged;

        public PickItem Item { get; } = item;

        public string Label => Item.Label;

        public string Description => Item.Description;

        public string Section => Item.Section;

        public bool IsTicked
        {
            get => dialog.Ticked.Contains(Item.Id);
            set
            {
                if (value ? dialog.Ticked.Add(Item.Id) : dialog.Ticked.Remove(Item.Id))
                {
                    PropertyChanged?.Invoke(this, new System.ComponentModel.PropertyChangedEventArgs(nameof(IsTicked)));
                }
            }
        }

        /// <summary>What a screen reader says.</summary>
        public override string ToString() => $"{Label} {Description}";
    }
}
