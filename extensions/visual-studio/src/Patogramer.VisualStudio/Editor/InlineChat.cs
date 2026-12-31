using System.ComponentModel.Composition;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Patogramer.Core;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.ComponentModelHost;
using Microsoft.VisualStudio.Editor;
using Microsoft.VisualStudio.OLE.Interop;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.TextManager.Interop;
using Microsoft.VisualStudio.Utilities;
using Span = Microsoft.VisualStudio.Text.Span;
using Task = System.Threading.Tasks.Task;

namespace Patogramer.VisualStudio;

/// <summary>Makes room for the box under a line of the editor.</summary>
[Export(typeof(IViewTaggerProvider))]
[ContentType("text")]
[TagType(typeof(InterLineAdornmentTag))]
[TextViewRole(PredefinedTextViewRoles.Document)]
internal sealed class InlineChatProvider : IViewTaggerProvider
{
    public ITagger<T>? CreateTagger<T>(ITextView view, ITextBuffer buffer) where T : ITag =>
        buffer == view.TextBuffer ? InlineChat.Room.Of(view) as ITagger<T> : null;
}

/// <summary>
/// Chat in the editor: a box under the selected lines to ask about them or to ask for a change, without going
/// to the panel. The answer appears in the box; a change appears in the file in colors, as from the panel.
/// </summary>
internal sealed class InlineChat : IOleCommandTarget
{
    private const double Width = 620, MaxHeight = 380;
    private readonly PatogramerPackage package;
    private readonly IWpfTextView view;
    private readonly IVsTextView adapter;
    private readonly ITrackingSpan range;
    private readonly StackPanel messages = new();
    private readonly ScrollViewer scroll;
    private readonly TextBox box;
    private readonly Border frame;
    private readonly InterLineAdornmentTag tag;
    private IOleCommandTarget? next;
    private bool closed;

    private InlineChat(PatogramerPackage package, IWpfTextView view, IVsTextView adapter)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        (this.package, this.view, this.adapter) = (package, view, adapter);
        var selection = view.Selection.StreamSelectionSpan.SnapshotSpan;
        var last = selection.End.GetContainingLine();
        if (selection.Length > 0 && selection.End == last.Start)
        {
            last = view.TextSnapshot.GetLineFromLineNumber(last.LineNumber - 1);
        }
        range = view.TextSnapshot.CreateTrackingSpan(Span.FromBounds(selection.Start.GetContainingLine().Start, last.End), SpanTrackingMode.EdgeExclusive);

        box = new TextBox { AcceptsReturn = false, TextWrapping = TextWrapping.Wrap, MinHeight = 24, MaxHeight = 110, Padding = new Thickness(4, 3, 4, 3), VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        box.SetResourceReference(Control.BackgroundProperty, CommonControlsColors.TextBoxBackgroundBrushKey);
        box.SetResourceReference(Control.ForegroundProperty, CommonControlsColors.TextBoxTextBrushKey);
        box.SetResourceReference(Control.BorderBrushProperty, CommonControlsColors.TextBoxBorderBrushKey);
        box.SetResourceReference(System.Windows.Controls.Primitives.TextBoxBase.CaretBrushProperty, CommonControlsColors.TextBoxTextBrushKey);
        var prompt = T("Ask Patogramer about these lines, or ask for a change");
        AutomationProperties.SetName(box, prompt);
        box.PreviewKeyDown += OnKey;
        var hint = new TextBlock { Text = T("For example: why can this fail? / add validation for b"), IsHitTestVisible = false, Opacity = 0.65, Margin = new Thickness(8, 4, 4, 0) };
        hint.SetResourceReference(TextBlock.ForegroundProperty, CommonControlsColors.TextBoxTextBrushKey);
        box.TextChanged += (_, _) => hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Hidden;

        var top = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
        var close = Buttons.Small("✕", T("Close"));
        close.Click += (_, _) => Close();
        DockPanel.SetDock(close, Dock.Right);
        top.Children.Add(close);
        top.Children.Add(new Image { Source = Duck(), Width = 18, Height = 18, Margin = new Thickness(0, 0, 6, 0) });
        top.Children.Add(Label(prompt));

        var change = Buttons.Small($"{T("Propose a change")} (Enter)", T("Propose a change"));
        change.Click += (_, _) => Send("edit");
        var ask = Buttons.Small($"{T("Ask")} (Ctrl+Enter)", T("Ask"));
        ask.Click += (_, _) => Send("ask");
        var actions = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 5, 0, 0) };
        actions.Children.Add(change);
        actions.Children.Add(ask);

        scroll = new ScrollViewer { Content = messages, MaxHeight = 230, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var content = new StackPanel();
        content.Children.Add(top);
        content.Children.Add(scroll);
        content.Children.Add(new Grid { Children = { box, hint } });
        content.Children.Add(actions);
        frame = new Border
        {
            Child = content, Width = Width, MaxHeight = MaxHeight, Padding = new Thickness(8), Margin = new Thickness(0, 3, 0, 3),
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4), Cursor = Cursors.Arrow, VerticalAlignment = VerticalAlignment.Top,
        };
        frame.SetResourceReference(Border.BackgroundProperty, EnvironmentColors.ToolWindowBackgroundBrushKey);
        frame.SetResourceReference(Border.BorderBrushProperty, CommonControlsColors.TextBoxBorderFocusedBrushKey);
        // The editor selects text with the mouse, also over what it holds.
        frame.MouseLeftButtonDown += (_, e) => e.Handled = true;

        tag = new InterLineAdornmentTag((_, _, _) => frame, isAboveLine: false, Measure(), HorizontalPositioningMode.ViewRelative, 24, (_, _) => { });
        frame.SizeChanged += (_, _) => Resize();
        view.Closed += OnViewClosed;
    }

    private SnapshotSpan Range => range.GetSpan(view.TextSnapshot);

    /// <summary>Opens a box under the selection (or the caret's line) of the active editor.</summary>
    public static void Open(PatogramerPackage package)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var components = (IComponentModel)Package.GetGlobalService(typeof(SComponentModel));
        if (EditorViews.Last is not { IsClosed: false } view || view.TextBuffer != view.TextDataModel.DocumentBuffer
            || components.GetService<IVsEditorAdaptersFactoryService>().GetViewAdapter(view) is not { } adapter)
        {
            package.Run(async () => await package.Ide.NoticeAsync(T("Open a file to ask Patogramer about it.")));
            return;
        }
        var room = Room.Of(view);
        room.Chat?.Close();
        var chat = new InlineChat(package, view, adapter);
        adapter.AddCommandFilter(chat, out chat.next);
        room.Chat = chat;
        room.Update();
        view.ViewScroller.EnsureSpanVisible(new SnapshotSpan(chat.Range.End, 0));
        chat.Focus();
    }

    private void Focus() => box.Dispatcher.BeginInvoke(DispatcherPriority.Input, () => Keyboard.Focus(box)).Task.Forget();

    private void OnViewClosed(object sender, EventArgs e) => Close();

    private void Close()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (closed)
        {
            return;
        }
        closed = true;
        view.Closed -= OnViewClosed;
        adapter.RemoveCommandFilter(this);
        if (!view.IsClosed)
        {
            var room = Room.Of(view);
            room.Chat = null;
            room.Update();
            view.VisualElement.Focus();
        }
    }

    // --- Talking ----------------------------------------------------------------------------------------------
    private void Send(string mode)
    {
        var text = box.Text.Trim();
        if (text.Length == 0)
        {
            return;
        }
        if (!package.Controller.Tasks.CanStart())
        {
            return;
        }
        box.Clear();
        package.Run(() => SendAsync(mode, text));
    }

    private async Task SendAsync(string mode, string text)
    {
        var controller = package.Controller;
        Say(T("You"), text);
        var waiting = Say("Patogramer", mode == "ask" ? T("Thinking about the answer…") : T("Preparing the proposal…"));
        var chat = controller.History.Current; // another one may be opened before the answer arrives
        var before = new HashSet<string>(chat.Entries.Select(e => e.Id));
        // While a streamed answer arrives, show it in the box too.
        void Follow()
        {
            if (mode == "ask" && chat.Entries.LastOrDefault() is { Kind: "answer", Text: { Length: > 0 } piece })
            {
                Markdown.Show(waiting, piece);
                scroll.ScrollToEnd();
            }
        }
        controller.Changed += Follow;
        try
        {
            var snapshot = view.TextSnapshot;
            await controller.Shortcuts.RunOnAsync(EditorViews.PathOf(view)!, snapshot.GetLineNumberFromPosition(Range.Start), snapshot.GetLineNumberFromPosition(Range.End), mode, text);
        }
        finally
        {
            controller.Changed -= Follow;
        }
        var result = chat.Entries.LastOrDefault(e => !e.IsUser && e.Kind != "check" && !before.Contains(e.Id));
        var blocks = controller.Proposals.BlocksLeft;
        var files = result?.FileChanges.Count ?? 0;
        Markdown.Show(waiting, result?.Kind switch
        {
            null => T("Nothing came back."),
            "proposal" when blocks > 0 => T("The change is in the file, in colors: keep it with Alt+Y or discard it with Alt+N ({0} change(s) in {1} file(s)). Write here to refine it.", blocks, files),
            "proposal" when files > 0 => T("Done in {0} file(s). Ctrl+Z undoes it.", files),
            "proposal" => T("No changes proposed."),
            "answer" or "error" or "note" => result.Text ?? "",
            _ => T("Done: see the Patogramer panel."),
        });
        scroll.ScrollToEnd();
        if (!closed && blocks == 0)
        {
            Focus(); // with changes in the file, Alt+Y and Alt+N are for the editor
        }
    }

    private RichTextBox Say(string who, string text)
    {
        var name = Label(who);
        name.FontWeight = FontWeights.SemiBold;
        name.Margin = new Thickness(0, 4, 0, 0);
        var body = new RichTextBox { IsReadOnly = true, BorderThickness = default, Background = Brushes.Transparent, Padding = default, IsDocumentEnabled = false };
        body.SetResourceReference(Control.ForegroundProperty, EnvironmentColors.ToolWindowTextBrushKey);
        AutomationProperties.SetName(body, who);
        AutomationProperties.SetLiveSetting(body, AutomationLiveSetting.Polite);
        Markdown.Show(body, text);
        messages.Children.Add(name);
        messages.Children.Add(body);
        scroll.ScrollToEnd();
        return body;
    }

    private static TextBlock Label(string text)
    {
        var label = new TextBlock { Text = text, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
        label.SetResourceReference(TextBlock.ForegroundProperty, EnvironmentColors.ToolWindowTextBrushKey);
        return label;
    }

    private static ImageSource Duck() => new BitmapImage(new Uri(Path.Combine(Path.GetDirectoryName(typeof(InlineChat).Assembly.Location)!, "media", "icon.png")));

    // --- Size ---------------------------------------------------------------------------------------------------
    private double Measure()
    {
        frame.Measure(new Size(Width, MaxHeight + 20));
        return Math.Max(90, frame.DesiredSize.Height);
    }

    private void Resize() => frame.Dispatcher.BeginInvoke(DispatcherPriority.Loaded, () =>
    {
        var height = Measure();
        if (!closed && Math.Abs(tag.Height - height) > 1)
        {
            tag.Height = height;
        }
    }).Task.Forget();

    // --- Keys ---------------------------------------------------------------------------------------------------
    private void OnKey(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            Close();
            e.Handled = true;
        }
        else if (e.Key == Key.Enter && Keyboard.Modifiers != ModifierKeys.Shift)
        {
            Send(Keyboard.Modifiers == ModifierKeys.Control ? "ask" : "edit");
            e.Handled = true;
        }
    }

    /// <summary>
    /// Visual Studio turns keys such as arrows, Backspace or Enter into commands for the editor. While the box
    /// has the focus they are for the box.
    /// </summary>
    int IOleCommandTarget.Exec(ref Guid set, uint id, uint options, IntPtr input, IntPtr output)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (box.IsKeyboardFocusWithin && Handle(set, id, input))
        {
            return VSConstants.S_OK;
        }
        return next?.Exec(ref set, id, options, input, output) ?? (int)Constants.OLECMDERR_E_NOTSUPPORTED;
    }

    int IOleCommandTarget.QueryStatus(ref Guid set, uint count, OLECMD[] commands, IntPtr text)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (box.IsKeyboardFocusWithin && count == 1 && Known(set, commands[0].cmdID) is not null)
        {
            commands[0].cmdf = (uint)(OLECMDF.OLECMDF_SUPPORTED | OLECMDF.OLECMDF_ENABLED);
            return VSConstants.S_OK;
        }
        return next?.QueryStatus(ref set, count, commands, text) ?? (int)Constants.OLECMDERR_E_NOTSUPPORTED;
    }

    private bool Handle(Guid set, uint id, IntPtr input)
    {
        if (set == VSConstants.VSStd2K && id == (uint)VSConstants.VSStd2KCmdID.TYPECHAR)
        {
            box.SelectedText = ((char)(ushort)System.Runtime.InteropServices.Marshal.GetObjectForNativeVariant(input)).ToString();
            box.CaretIndex += box.SelectionLength;
            return true;
        }
        if (Known(set, id) is not { } action)
        {
            return false;
        }
        action();
        return true;
    }

    private Action? Known(Guid set, uint id)
    {
        Action Edit(RoutedUICommand command) => () => command.Execute(null, box);
        if (set == VSConstants.GUID_VSStandardCommandSet97)
        {
            return (VSConstants.VSStd97CmdID)id switch
            {
                VSConstants.VSStd97CmdID.Copy => Edit(ApplicationCommands.Copy),
                VSConstants.VSStd97CmdID.Cut => Edit(ApplicationCommands.Cut),
                VSConstants.VSStd97CmdID.Paste => Edit(ApplicationCommands.Paste),
                VSConstants.VSStd97CmdID.SelectAll => Edit(ApplicationCommands.SelectAll),
                VSConstants.VSStd97CmdID.Undo => Edit(ApplicationCommands.Undo),
                VSConstants.VSStd97CmdID.Redo => Edit(ApplicationCommands.Redo),
                VSConstants.VSStd97CmdID.Delete => Edit(EditingCommands.Delete),
                _ => null,
            };
        }
        return set != VSConstants.VSStd2K ? null : (VSConstants.VSStd2KCmdID)id switch
        {
            VSConstants.VSStd2KCmdID.TYPECHAR => () => { },
            VSConstants.VSStd2KCmdID.BACKSPACE => Edit(EditingCommands.Backspace),
            VSConstants.VSStd2KCmdID.DELETE => Edit(EditingCommands.Delete),
            VSConstants.VSStd2KCmdID.DELETEWORDLEFT => Edit(EditingCommands.DeletePreviousWord),
            VSConstants.VSStd2KCmdID.DELETEWORDRIGHT => Edit(EditingCommands.DeleteNextWord),
            VSConstants.VSStd2KCmdID.LEFT => Edit(EditingCommands.MoveLeftByCharacter),
            VSConstants.VSStd2KCmdID.LEFT_EXT => Edit(EditingCommands.SelectLeftByCharacter),
            VSConstants.VSStd2KCmdID.RIGHT => Edit(EditingCommands.MoveRightByCharacter),
            VSConstants.VSStd2KCmdID.RIGHT_EXT => Edit(EditingCommands.SelectRightByCharacter),
            VSConstants.VSStd2KCmdID.WORDPREV => Edit(EditingCommands.MoveLeftByWord),
            VSConstants.VSStd2KCmdID.WORDPREV_EXT => Edit(EditingCommands.SelectLeftByWord),
            VSConstants.VSStd2KCmdID.WORDNEXT => Edit(EditingCommands.MoveRightByWord),
            VSConstants.VSStd2KCmdID.WORDNEXT_EXT => Edit(EditingCommands.SelectRightByWord),
            VSConstants.VSStd2KCmdID.UP => Edit(EditingCommands.MoveUpByLine),
            VSConstants.VSStd2KCmdID.UP_EXT => Edit(EditingCommands.SelectUpByLine),
            VSConstants.VSStd2KCmdID.DOWN => Edit(EditingCommands.MoveDownByLine),
            VSConstants.VSStd2KCmdID.DOWN_EXT => Edit(EditingCommands.SelectDownByLine),
            VSConstants.VSStd2KCmdID.BOL => Edit(EditingCommands.MoveToLineStart),
            VSConstants.VSStd2KCmdID.BOL_EXT => Edit(EditingCommands.SelectToLineStart),
            VSConstants.VSStd2KCmdID.EOL => Edit(EditingCommands.MoveToLineEnd),
            VSConstants.VSStd2KCmdID.EOL_EXT => Edit(EditingCommands.SelectToLineEnd),
            VSConstants.VSStd2KCmdID.TAB => () => box.MoveFocus(new TraversalRequest(FocusNavigationDirection.Next)),
            VSConstants.VSStd2KCmdID.BACKTAB => () => box.MoveFocus(new TraversalRequest(FocusNavigationDirection.Previous)),
            VSConstants.VSStd2KCmdID.RETURN => Return,
            VSConstants.VSStd2KCmdID.OPENLINEABOVE => () => Send("ask"), // Ctrl+Enter
            VSConstants.VSStd2KCmdID.CANCEL => () => { ThreadHelper.ThrowIfNotOnUIThread(); Close(); },
            _ => null,
        };
    }

    private void Return()
    {
        if (Keyboard.Modifiers == ModifierKeys.Shift)
        {
            box.SelectedText = "\n";
            box.CaretIndex++;
        }
        else
        {
            Send("edit");
        }
    }

    /// <summary>The space for the box in one editor.</summary>
    internal sealed class Room(ITextView view) : ITagger<InterLineAdornmentTag>
    {
        public event EventHandler<SnapshotSpanEventArgs>? TagsChanged;

        public InlineChat? Chat { get; set; }

        public static Room Of(ITextView view) => view.Properties.GetOrCreateSingletonProperty(() => new Room(view));

        public void Update() => TagsChanged?.Invoke(this, new SnapshotSpanEventArgs(new SnapshotSpan(view.TextSnapshot, 0, view.TextSnapshot.Length)));

        public IEnumerable<ITagSpan<InterLineAdornmentTag>> GetTags(NormalizedSnapshotSpanCollection spans)
        {
            if (Chat is not { } chat || spans.Count == 0)
            {
                return [];
            }
            var line = chat.range.GetEndPoint(spans[0].Snapshot).GetContainingLine();
            var span = new SnapshotSpan(line.Start, 0);
            return spans.Any(s => s.IntersectsWith(span)) ? [new TagSpan<InterLineAdornmentTag>(span, chat.tag)] : [];
        }
    }
}

/// <summary>Enough Markdown for an answer in the box: code blocks, code, bold, lists and headings. Always as text.</summary>
internal static class Markdown
{
    private static readonly FontFamily Code = new("Consolas");

    public static void Show(RichTextBox box, string text)
    {
        var document = new FlowDocument { PagePadding = default, FontFamily = box.FontFamily, FontSize = box.FontSize };
        var fence = new List<string>();
        var inFence = false;
        foreach (var line in Workspace.Normalize(text).Split('\n'))
        {
            if (line.TrimStart().StartsWith("```", StringComparison.Ordinal))
            {
                if (inFence)
                {
                    AddCode(document, fence);
                }
                inFence = !inFence;
            }
            else if (inFence)
            {
                fence.Add(line);
            }
            else if (line.Trim().Length > 0)
            {
                var heading = Regex.Match(line, @"^#{1,6}\s+");
                var item = Regex.Match(line, @"^(\s*)([-*]|\d+\.)\s+");
                var paragraph = new Paragraph { Margin = new Thickness(item.Success ? 12 + (item.Groups[1].Length * 6) : 0, 2, 0, 2) };
                if (item.Success)
                {
                    paragraph.Inlines.Add(new Run(item.Groups[2].Length == 1 ? "• " : $"{item.Groups[2].Value} "));
                }
                AddInlines(paragraph, line.Substring(heading.Length + item.Length));
                if (heading.Success)
                {
                    paragraph.FontWeight = FontWeights.Bold;
                }
                document.Blocks.Add(paragraph);
            }
        }
        if (fence.Count > 0)
        {
            AddCode(document, fence); // still arriving
        }
        box.Document = document;
    }

    private static void AddCode(FlowDocument document, List<string> lines)
    {
        document.Blocks.Add(new Paragraph(new Run(string.Join("\n", lines))) { FontFamily = Code, Margin = new Thickness(0, 3, 0, 3), Padding = new Thickness(6), Background = new SolidColorBrush(Color.FromArgb(0x20, 0x80, 0x80, 0x80)) });
        lines.Clear();
    }

    private static void AddInlines(Paragraph paragraph, string text)
    {
        foreach (var piece in Regex.Split(text, @"(`[^`]+`|\*\*[^*]+\*\*)"))
        {
            if (piece.Length > 2 && piece[0] == '`')
            {
                paragraph.Inlines.Add(new Run(piece.Trim('`')) { FontFamily = Code });
            }
            else if (piece.Length > 4 && piece.StartsWith("**", StringComparison.Ordinal))
            {
                paragraph.Inlines.Add(new Run(piece.Substring(2, piece.Length - 4)) { FontWeight = FontWeights.Bold });
            }
            else
            {
                paragraph.Inlines.Add(new Run(piece));
            }
        }
    }
}
