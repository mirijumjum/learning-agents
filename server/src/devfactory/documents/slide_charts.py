"""The charts of a presentation. They are real ones: whoever gets it can change their data in PowerPoint."""

from __future__ import annotations

from dataclasses import dataclass

from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION, XL_LEGEND_POSITION, XL_TICK_LABEL_POSITION
from pptx.util import Inches, Pt

from devfactory.documents import style
from devfactory.documents.content import Chart
from devfactory.documents.style import Brand
from devfactory.documents.writing import decimals_of, shorten

CHART_TYPES = {"bar": XL_CHART_TYPE.COLUMN_CLUSTERED, "line": XL_CHART_TYPE.LINE, "pie": XL_CHART_TYPE.PIE}
MAX_LABELLED = 12  # bars with their figure on top: with more, they step on each other


@dataclass
class Area:
    left: int
    top: int
    width: int
    height: int

    def halves(self) -> tuple[Area, Area]:
        gap = Inches(0.3)
        left = int((self.width - gap) * 0.42)
        return Area(self.left, self.top, left, self.height), Area(self.left + left + gap, self.top, self.width - gap - left, self.height)


def rgb(value: str) -> RGBColor:
    return RGBColor.from_string(value.lstrip("#"))


def add_chart(slide, area: Area, chart: Chart, title: str, brand: Brand) -> None:
    data = CategoryChartData()
    data.categories = [shorten(label, 40) for label in chart.labels]
    for name, values in chart.series:
        data.add_series(name, values)
    frame = slide.shapes.add_chart(CHART_TYPES[chart.kind], area.left, area.top, area.width, area.height, data)
    frame._element.nvGraphicFramePr.cNvPr.set("descr", title)  # for screen readers
    drawing = frame.chart
    drawing.font.size = Pt(12)
    drawing.has_title = False
    drawing.has_legend = len(chart.series) > 1
    if drawing.has_legend:
        drawing.legend.position, drawing.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
    if chart.kind == "pie":
        _draw_slices(drawing.plots[0], chart, brand)
        return
    values = [v for _, column in chart.series for v in column if v is not None]
    largest = max(map(abs, values), default=0)
    _draw_axes(drawing, largest)
    if chart.kind == "bar":
        _start_at_zero(drawing, values)
    _color_series(drawing.plots[0], chart, brand)
    if chart.kind == "bar" and len(chart.series) == 1 and len(chart.labels) <= MAX_LABELLED:
        _label_bars(drawing.plots[0], chart.series[0][1], largest)


def _draw_slices(plot, chart: Chart, brand: Brand) -> None:
    for number in range(len(chart.labels)):
        fill = plot.series[0].points[number].format.fill
        fill.solid()
        fill.fore_color.rgb = rgb(brand.series[number])
    plot.has_data_labels = True
    labels = plot.data_labels
    labels.show_category_name = labels.show_percentage = True
    labels.show_value = False
    labels.position = XL_LABEL_POSITION.OUTSIDE_END


def _draw_axes(drawing, largest: float) -> None:
    drawing.value_axis.major_gridlines.format.line.color.rgb = rgb(style.LINE)
    drawing.value_axis.format.line.fill.background()
    drawing.value_axis.tick_labels.number_format_is_linked = False
    drawing.value_axis.tick_labels.number_format = "#,##0" if largest >= 10 else "General"
    drawing.category_axis.format.line.color.rgb = rgb(style.LINE)
    drawing.category_axis.tick_label_position = XL_TICK_LABEL_POSITION.LOW


def _start_at_zero(drawing, values: list[int | float]) -> None:
    """Otherwise PowerPoint cuts the bars and a small difference looks large."""
    drawing.plots[0].gap_width, drawing.plots[0].overlap = 60, -5
    if min(values, default=0) >= 0:
        drawing.value_axis.minimum_scale = 0
    elif max(values) <= 0:
        drawing.value_axis.maximum_scale = 0


def _color_series(plot, chart: Chart, brand: Brand) -> None:
    for number, series in enumerate(plot.series):
        if chart.kind == "line":
            series.smooth = False
            series.format.line.width, series.format.line.color.rgb = Pt(2.25), rgb(brand.series[number])
        else:
            series.invert_if_negative = False
            series.format.fill.solid()
            series.format.fill.fore_color.rgb = rgb(brand.series[number])


def _label_bars(plot, values: list[int | float | None], largest: float) -> None:
    plot.has_data_labels = True
    plot.data_labels.number_format_is_linked = False
    decimals = decimals_of(values) if largest < 1_000 else 0
    plot.data_labels.number_format = "#,##0" + ("." + "0" * decimals if decimals else "")
    plot.data_labels.position = XL_LABEL_POSITION.OUTSIDE_END
