using System.Windows;
using System.Windows.Media;
using Microsoft.VisualStudio.ComponentModelHost;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text.Classification;
using Color = System.Drawing.Color;

namespace DevFactory.VisualStudio;

/// <summary>The colors and fonts of Visual Studio under the names the panel's styles use (those of VS Code).</summary>
internal static class Theme
{
    private static Color Of(ThemeResourceKey key) => VSColorTheme.GetThemedColor(key);

    public static bool Dark => Of(EnvironmentColors.ToolWindowBackgroundColorKey).GetBrightness() < 0.5;

    public static object Message()
    {
        var dark = Dark;
        var contrast = SystemParameters.HighContrast;
        string Pick(string onDark, string onLight) => contrast ? Css(Of(EnvironmentColors.ToolWindowTextColorKey)) : dark ? onDark : onLight;
        var text = Css(Of(EnvironmentColors.ToolWindowTextColorKey));
        var background = Css(Of(EnvironmentColors.ToolWindowBackgroundColorKey));
        var editor = EditorFont();
        var variables = new Dictionary<string, string>
        {
            ["foreground"] = text,
            ["sideBar-background"] = background,
            ["editor-background"] = background,
            ["editorWidget-background"] = Css(Of(CommonControlsColors.TextBoxBackgroundColorKey)),
            ["descriptionForeground"] = contrast ? text : $"color-mix(in srgb, {text} 72%, {background})",
            ["input-placeholderForeground"] = contrast ? text : $"color-mix(in srgb, {text} 65%, {background})",
            ["errorForeground"] = Pick("#f48771", "#a1260d"),
            ["editorWarning-foreground"] = Pick("#cca700", "#8a6100"),
            ["gitDecoration-addedResourceForeground"] = Pick("#81b88b", "#1a7f37"),
            ["gitDecoration-deletedResourceForeground"] = Pick("#f1897f", "#b3261e"),
            ["testing-iconPassed"] = "#388a34",
            ["testing-iconFailed"] = "#c72e0f",
            ["button-background"] = Css(Of(CommonControlsColors.ButtonDefaultColorKey)),
            ["button-foreground"] = Css(Of(CommonControlsColors.ButtonDefaultTextColorKey)),
            ["button-border"] = Css(Of(CommonControlsColors.ButtonBorderDefaultColorKey)),
            ["button-hoverBackground"] = Css(Of(CommonControlsColors.ButtonHoverColorKey)),
            ["button-secondaryBackground"] = Css(Of(CommonControlsColors.ButtonColorKey)),
            ["button-secondaryForeground"] = Css(Of(CommonControlsColors.ButtonTextColorKey)),
            ["button-secondaryHoverBackground"] = Css(Of(CommonControlsColors.ButtonHoverColorKey)),
            ["input-background"] = Css(Of(CommonControlsColors.TextBoxBackgroundColorKey)),
            ["input-foreground"] = Css(Of(CommonControlsColors.TextBoxTextColorKey)),
            ["input-border"] = Css(Of(CommonControlsColors.TextBoxBorderColorKey)),
            ["dropdown-background"] = Css(Of(CommonControlsColors.ComboBoxBackgroundColorKey)),
            ["dropdown-foreground"] = Css(Of(CommonControlsColors.ComboBoxTextColorKey)),
            ["dropdown-border"] = Css(Of(CommonControlsColors.ComboBoxBorderColorKey)),
            ["focusBorder"] = Css(Of(CommonControlsColors.FocusVisualColorKey)),
            ["textLink-foreground"] = Css(Of(EnvironmentColors.PanelHyperlinkColorKey)),
            ["textCodeBlock-background"] = contrast ? background : $"color-mix(in srgb, {text} 10%, transparent)",
            ["badge-background"] = contrast ? background : $"color-mix(in srgb, {text} 18%, {background})",
            ["badge-foreground"] = text,
            ["panel-border"] = Css(Of(EnvironmentColors.ToolWindowBorderColorKey)),
            ["widget-border"] = Css(Of(EnvironmentColors.ToolWindowBorderColorKey)),
            ["toolbar-hoverBackground"] = contrast ? Css(Of(EnvironmentColors.SystemHighlightColorKey)) : $"color-mix(in srgb, {text} 14%, transparent)",
            ["editorSuggestWidget-background"] = Css(Of(CommonControlsColors.TextBoxBackgroundColorKey)),
            ["editorSuggestWidget-foreground"] = Css(Of(CommonControlsColors.TextBoxTextColorKey)),
            ["editorSuggestWidget-border"] = Css(Of(EnvironmentColors.ToolWindowBorderColorKey)),
            ["editorSuggestWidget-selectedBackground"] = Css(Of(TreeViewColors.SelectedItemActiveColorKey)),
            ["editorSuggestWidget-selectedForeground"] = Css(Of(TreeViewColors.SelectedItemActiveTextColorKey)),
            ["list-activeSelectionBackground"] = Css(Of(TreeViewColors.SelectedItemActiveColorKey)),
            ["list-activeSelectionForeground"] = Css(Of(TreeViewColors.SelectedItemActiveTextColorKey)),
            ["editor-findMatchHighlightBackground"] = "#ea5c0055",
            ["progressBar-background"] = Css(Of(CommonControlsColors.ButtonDefaultColorKey)),
            ["scrollbarSlider-background"] = $"color-mix(in srgb, {text} 28%, transparent)",
            ["scrollbarSlider-hoverBackground"] = $"color-mix(in srgb, {text} 45%, transparent)",
            ["charts-blue"] = Pick("#3794ff", "#1a85ff"),
            ["charts-green"] = Pick("#89d185", "#388a34"),
            ["charts-purple"] = Pick("#b180d7", "#652d90"),
            ["charts-red"] = Pick("#f14c4c", "#e51400"),
            ["charts-yellow"] = Pick("#cca700", "#bf8803"),
            ["diffEditor-insertedLineBackground"] = contrast ? background : "rgba(46, 160, 67, 0.2)",
            ["diffEditor-removedLineBackground"] = contrast ? background : "rgba(248, 81, 73, 0.2)",
            ["font-family"] = Family(Application.Current.TryFindResource(VsFonts.EnvironmentFontFamilyKey) as FontFamily, "Segoe UI"),
            ["font-size"] = Pixels(Application.Current.TryFindResource(VsFonts.EnvironmentFontSizeKey) as double? ?? 12),
            ["editor-font-family"] = editor.Family,
            ["editor-font-size"] = editor.Size,
        };
        if (contrast)
        {
            variables["contrastBorder"] = text;
            variables["contrastActiveBorder"] = Css(Of(EnvironmentColors.SystemHighlightColorKey));
        }
        return new { type = "theme", dark, highContrast = contrast, variables };
    }

    private static (string Family, string Size) EditorFont()
    {
        var components = (IComponentModel)Package.GetGlobalService(typeof(SComponentModel));
        var text = components.GetService<IClassificationFormatMapService>().GetClassificationFormatMap("text").DefaultTextProperties;
        return (Family(text.Typeface.FontFamily, "Consolas"), Pixels(text.FontRenderingEmSize));
    }

    private static string Css(Color color) => $"rgba({color.R}, {color.G}, {color.B}, {(color.A / 255.0).ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)})";

    private static string Family(FontFamily? family, string fallback) => $"\"{(family?.Source ?? fallback).Replace("\"", "")}\", \"{fallback}\"";

    private static string Pixels(double size) => $"{size.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)}px";
}
