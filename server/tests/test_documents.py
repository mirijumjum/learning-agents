"""Documents on request: reading the data, working out the tables, and the three kinds of file."""

import asyncio
import base64
import datetime as dt
import io
import json

import docx
import pypdfium2
import pytest
from aiohttp.test_utils import TestClient, TestServer
from openpyxl import Workbook, load_workbook
from PIL import Image
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

from devfactory import cli, documents
from devfactory.config import ConfigError, Settings
from devfactory.documents import style
from devfactory.documents.content import Question
from devfactory.documents.data import MAX_ROWS, describe, read_csv
from devfactory.documents.figures import figures_to_check
from devfactory.documents.parsing import parse_document
from devfactory.documents.reading import parse_files
from devfactory.documents.text import Text, describe_texts
from devfactory.documents.writing import write_column, write_number
from devfactory.files import AssistError, FileProtocolError
from devfactory.server import create_app

SALES = """Fecha;Región;Importe;CP
01/01/2026;Norte;1.200,50;08001
15/01/2026;Sur;300;41001
03/02/2026;Norte;99,5;08001
20/02/2026;Este;=1+1;03001
"""
CLEAN = SALES.replace("=1+1", "400")
BY_REGION = {"source": "ventas.csv", "group_by": ["Región"], "values": [{"column": "Importe", "how": "sum", "name": "Total"}]}


def call(settings, method, path, body=None):
    async def run():
        async with TestClient(TestServer(create_app(settings))) as client:
            response = await client.request(method, path, json=body)
            return response.status, await response.json()

    return asyncio.run(run())


def answer(section=None, **more):
    section = {"heading": "Uno", **(section or {"text": ["Hola."]})}
    return json.dumps({"title": "Ventas", "language": "es", "format": "xlsx", "sections": [section], **more})


def table_of(table, tables=None, **section):
    return parse_document(answer({"table": table, **section}), None, tables or [read_csv("ventas.csv", CLEAN)]).sections[0]


# --- The data
def test_a_spanish_csv_has_numbers_dates_and_codes():
    table = read_csv("ventas.csv", CLEAN)
    assert table.columns == ["Fecha", "Región", "Importe", "CP"]
    assert table.rows[0] == [dt.date(2026, 1, 1), "Norte", 1200.5, "08001"]


@pytest.mark.parametrize(
    ("text", "values"),
    [
        ("a,b\n1.234,x\n", [1.234]),
        ("a;b\n1.234;x\n", [1234]),
        ('a,b\n"1,234.50",x\n', [1234.5]),
        ("a,b\n03/04/2026,x\n", ["03/04/2026"]),  # April or March: nobody knows
        ("a,b\n12345678901234567890,x\n", ["12345678901234567890"]),
        ("a,b\n1,x\n,y\nn/a,z\n", ["1", None, "n/a"]),
        ("a,b\n31/02/2026,x\n", ["31/02/2026"]),
    ],
)
def test_only_what_is_surely_a_number_or_a_date_is_one(text, values):
    assert read_csv("a.csv", text).column(0) == values


def test_an_excel_file_is_read_with_a_title_above_and_several_sheets():
    book = Workbook()
    book.active.title = "Uno"
    for row in (["Informe"], [], ["Mes", "Ventas", "Ventas"], [dt.datetime(2026, 1, 1), 5, "#N/A"]):
        book.active.append(row)
    book.create_sheet("Dos").append(["x", "y"])
    book["Dos"].append([1, 2])
    data = io.BytesIO()
    book.save(data)
    tables = parse_files({"data": [{"name": "a.xlsx", "content_base64": base64.b64encode(data.getvalue()).decode()}]}).tables
    assert [t.name for t in tables] == ["a.xlsx / Uno", "a.xlsx / Dos"]
    assert tables[0].columns == ["Mes", "Ventas", "Ventas (2)"]
    assert tables[0].rows == [[dt.date(2026, 1, 1), 5, None]]


@pytest.mark.parametrize(
    "data",
    [
        "x",
        [{"name": "a.csv"}],
        [{"content": "a\n1"}],
        [{"name": "a.csv", "content": "only one line"}],
        [{"name": "a.xlsx", "content_base64": "%%%"}],
        [{"name": "a.xlsx", "content_base64": "aG9sYQ=="}],
        [{"name": "a.exe", "content_base64": "aG9sYQ=="}],
        [{"name": "a.csv", "content": "a\n1\n"}, {"name": "A.csv", "content": "a\n1\n"}],
        [{"name": "a.csv", "content": "a\n" + "1\n" * (MAX_ROWS + 1)}],
    ],
)
def test_bad_data_is_the_fault_of_who_sends_it(data):
    with pytest.raises(AssistError):
        parse_files({"data": data})


def test_the_model_does_not_see_a_long_table_whole():
    text = describe(read_csv("a.csv", "n;t\n" + "".join(f"{i};secreto{i}\n" for i in range(1000))))
    assert "1000 rows" in text and "sum 499500" in text and "secreto500" not in text


# --- The tables
def test_the_program_does_the_sums():
    section = table_of({**BY_REGION, "sort": "total", "descending": True, "total": "Total"}, chart={"labels": "Región", "values": "Total"})
    assert section.table.rows == [["Norte", 1300], ["Este", 400], ["Sur", 300]]
    assert section.totals == {1: 2000}
    assert section.chart.series == [("Total", [1300, 400, 300])]


def test_it_groups_by_month_filters_and_chooses():
    by_month = table_of({"source": "ventas.csv", "group_by": "Fecha", "period": "month", "values": [{"how": "count", "name": "n"}]})
    assert by_month.table.rows == [["2026-01", 2], ["2026-02", 2]]
    where = [{"column": "Importe", "is": ">=", "value": "300"}, {"column": "fecha", "is": "<", "value": "2026-02-01"}]
    assert table_of({"source": "ventas.csv", "where": where, "columns": ["Región"], "sort": "Importe"}).table.rows == [["Sur"], ["Norte"]]


@pytest.mark.parametrize(
    ("table", "more", "why"),
    [
        ({"source": "otra.csv"}, {}, "ventas.csv"),
        ({"source": "ventas.csv", "columns": ["Precio"]}, {}, "Región"),
        ({"source": "ventas.csv", "group_by": ["Región"], "values": [{"column": "CP"}]}, {}, "not a column of numbers"),
        ({**BY_REGION, "values": [{"column": "Importe", "how": "average"}], "total": ["Importe"]}, {}, "means nothing"),
        ({"source": "ventas.csv", "where": {"column": "Región", "value": "Oeste"}}, {}, "where"),
        ({"columns": ["a", "b"], "rows": [[1]]}, {}, "row 1"),
        ({"columns": ["a"], "rows": [[{"x": 1}]]}, {}, "row 1"),
        (BY_REGION, {"chart": {"labels": "Total", "values": ["Región"]}}, "not a column of numbers"),
        ({"columns": ["a", "b"], "rows": [[i, i] for i in range(31)]}, {"chart": {"labels": "a", "values": ["b"]}}, "at most 30"),
    ],
)
def test_what_cannot_be_done_is_explained_to_the_model(table, more, why):
    with pytest.raises(FileProtocolError, match=why):
        table_of(table, **more)


@pytest.mark.parametrize("text", ["no", "{", "[]", '{"title": "x"}', '{"title": "x", "sections": [1]}', answer(format="doc"), answer({"table": {"columns": ["a"], "rows": [["x"]]}, "chart": 3})])
def test_an_answer_that_is_not_a_document(text):
    with pytest.raises(FileProtocolError):
        parse_document(text, None, [])


def test_the_model_may_ask():
    with pytest.raises(Question, match="¿Qué año?"):
        parse_document('{"question": "¿Qué año?"}', None, [])


def test_the_figures_nobody_gave_are_told():
    table = read_csv("ventas.csv", CLEAN)
    made = parse_document(answer({"text": ["Norte vendió 1.300 y subió un 37 % desde 1.200,50."], "table": BY_REGION}), None, [table])
    assert figures_to_check(made, "Las ventas", [table]) == ["37"]


def test_numbers_are_written_as_in_the_language():
    assert write_number(1234.5, 2, "es") == "1.234,50"
    assert write_number(1234.5, 2, "en") == "1,234.50"
    assert write_column("Año", [2026], "es") == ["2026"]


# --- The files
EVERYTHING = {
    "title": "Año 2026: <ventas> & más", "subtitle": "Prueba", "language": "es",
    "sections": [
        {"heading": "Resumen", "text": ["Uno < dos & tres. " * 30] * 4, "bullets": ["Punto"] * 5},
        {"heading": "Barras", "text": ["Texto"], "table": {**BY_REGION, "total": ["Total"]}, "chart": {"type": "bar", "labels": "Región", "values": ["Total"]}},
        {"heading": "Barras", "table": BY_REGION, "chart": {"type": "pie", "labels": "Región", "values": ["Total"]}},
        {"heading": "Líneas: [con] signos?", "table": {"columns": ["Mes", "A", "B"], "rows": [["Ene", 1, -2], ["Feb", None, 3.5]]}, "chart": {"type": "line", "labels": "Mes", "values": ["A", "B"]}},
        {"heading": "Todo", "table": {"source": "ventas.csv"}},
    ],
}  # fmt: skip


def make(kind, spec=EVERYTHING, settings=None):
    document = parse_document(json.dumps(spec), kind, [read_csv("ventas.csv", SALES if spec is DANGER else CLEAN)])
    return documents.render(document, settings or Settings())


DANGER = {"title": "x", "sections": [{"heading": "Todo", "table": {"source": "ventas.csv"}}]}


def test_an_excel_has_a_sheet_for_each_table_with_real_numbers():
    book = load_workbook(io.BytesIO(make("xlsx")))
    assert len(book.sheetnames) == 5 and "Barras (2)" in book.sheetnames
    cells = [cell.value for row in book["Barras"].iter_rows() for cell in row]
    assert 1300 in cells and any(str(value).startswith("=SUM(B") for value in cells)
    assert 2000 in [cell.value for row in load_workbook(io.BytesIO(make("xlsx")), data_only=True)["Barras"].iter_rows() for cell in row]


def test_the_data_cannot_put_a_formula_in_the_excel():
    book = load_workbook(io.BytesIO(make("xlsx", DANGER)))
    found = [cell for row in book["Todo"].iter_rows() for cell in row if cell.value == "=1+1"]
    assert found and found[0].data_type == "s"


@pytest.mark.parametrize("language", ["es", "ja", "zh", "pl"])
def test_a_pdf(language):
    heading = {"ja": "売上レポート", "zh": "销售报告", "pl": "Sprzedaż źródło"}.get(language, "Año 😀")
    data = make("pdf", {**EVERYTHING, "title": heading, "language": language})
    assert data.startswith(b"%PDF") and data.rstrip().endswith(b"%%EOF")


def test_a_presentation_and_its_template(tmp_path):
    deck = Presentation(io.BytesIO(make("pptx")))
    titles = [slide.shapes.title.text for slide in deck.slides]
    assert titles[0] == EVERYTHING["title"] and {"Resumen", "Barras", "Todo"} <= set(titles)
    assert sum(shape.has_chart for slide in deck.slides for shape in slide.shapes) == 3
    template = tmp_path / "company.pptx"
    deck.save(template)
    again = Presentation(io.BytesIO(make("pptx", settings=Settings(pptx_template=str(template)))))
    assert [slide.shapes.title.text for slide in again.slides] == titles, "the slides of the template are not in it"


def test_the_bars_start_at_zero_and_the_points_have_their_mark():
    deck = Presentation(io.BytesIO(make("pptx")))
    shapes = [shape for slide in deck.slides for shape in slide.shapes]
    bars = [s.chart for s in shapes if s.has_chart and s.chart.plots[0].categories[0] == "Este"]
    assert bars[0].value_axis.minimum_scale == 0
    points = [p for s in shapes if s.has_text_frame for p in s.text_frame.paragraphs if p.text == "Punto"]
    # The order matters: PowerPoint ignores the mark, or asks to repair the file, after the font.
    assert len(points) == 5 and points[0]._p.pPr[-1].tag.endswith("buChar")


def test_the_template_has_to_be_there(tmp_path):
    with pytest.raises(ConfigError, match="PPTX_TEMPLATE"):
        Settings(data_dir=tmp_path, pptx_template=str(tmp_path / "no.pptx")).check_server()


def test_a_word_document_with_styles_a_picture_and_a_template(tmp_path):
    word = docx.Document(io.BytesIO(make("docx")))
    styles = [p.style.name for p in word.paragraphs]
    assert word.paragraphs[0].text == EVERYTHING["title"] and styles[0] == "Title" and {"Heading 1", "List Bullet"} <= set(styles)
    assert len(word.inline_shapes) == 3 and word.tables[0].rows[0].cells[0].text
    empty = docx.Document()
    empty.add_paragraph("Of the template")
    empty.sections[0].header.paragraphs[0].text = "COMPANY"
    empty.save(tmp_path / "company.docx")
    again = docx.Document(io.BytesIO(make("docx", settings=Settings(docx_template=str(tmp_path / "company.docx")))))
    assert again.paragraphs[0].text == EVERYTHING["title"] and again.sections[0].header.paragraphs[0].text == "COMPANY"


@pytest.mark.parametrize("colors", [("#FFDD00", "#112233"), ("#7A0019",)])
def test_the_colors_and_the_logo_of_the_company(tmp_path, colors):
    Image.new("RGB", (300, 100), "#7A0019").save(tmp_path / "logo.png")
    settings = Settings(documents_logo=str(tmp_path / "logo.png"), documents_colors=colors)
    settings.check_server()
    brand = style.brand_of(settings)
    assert brand.series[: len(colors) - 1] == colors[1:] and len(set(brand.series)) == len(style.SERIES)
    assert min(style.contrast(brand.head, brand.on_head), style.contrast("#FFFFFF", brand.title)) >= 3
    assert brand.logo_size(100, 100) == (100, pytest.approx(100 / 3)) and brand.logo_size(100, 10) == (pytest.approx(30), 10)
    book = load_workbook(io.BytesIO(make("xlsx", settings=settings)))
    assert colors[0].strip("#") in {cell.fill.fgColor.rgb[2:] for row in book["Barras"].iter_rows() for cell in row}
    assert len(docx.Document(io.BytesIO(make("docx", settings=settings))).inline_shapes) == 4
    cover = Presentation(io.BytesIO(make("pptx", settings=settings))).slides[0]
    assert sum(shape.shape_type == MSO_SHAPE_TYPE.PICTURE for shape in cover.shapes) == 1
    assert b"/Subtype /Image" in make("pdf", settings=settings)


@pytest.mark.parametrize("bad", [{"documents_colors": ("red",)}, {"documents_logo": __file__}, {"docx_template": __file__}, {"pptx_template": __file__}])
def test_a_bad_look_stops_the_server_from_starting(tmp_path, bad):
    with pytest.raises(ConfigError):
        create_app(Settings(data_dir=tmp_path, **bad))


# --- Texts
def sent(name, data):
    return {"data": [{"name": name, "content_base64": base64.b64encode(data).decode()}]}


def test_it_reads_the_pdf_and_the_word_files_it_makes():
    for kind in ("pdf", "docx"):
        text = parse_files(sent(f"a.{kind}", make(kind))).texts[0]
        assert "Punto" in text.content and EVERYTHING["title"] in text.content
    assert text.content.startswith("# ") and " | " in text.content
    assert "[page 1]" in parse_files(sent("a.pdf", make("pdf"))).texts[0].content


def test_a_text_file_is_a_table_only_if_it_has_columns():
    files = parse_files({"data": [{"name": "a.txt", "content": "Hola, mundo.\nEsto es texto."}, {"name": "b.txt", "content": "a;b\n1;2\n"}, {"name": "c.md", "content": "# a,b\n1,2"}]})
    assert [t.name for t in files.texts] == ["a.txt", "c.md"] and files.tables[0].rows == [[1, 2]]


@pytest.mark.parametrize(("name", "data"), [("a.pdf", b"%PDF-1.4 broken"), ("a.docx", b"PK broken"), ("a.doc", b"x"), ("a.txt", b"  "), ("a.pdf", None)])
def test_a_text_that_cannot_be_read(name, data):
    if data is None:  # with pages, and nothing written in them
        empty = pypdfium2.PdfDocument.new()
        empty.new_page(200, 200)
        output = io.BytesIO()
        empty.save(output)
        data = output.getvalue()
    with pytest.raises(AssistError):
        parse_files(sent(name, data))


def test_of_a_long_text_it_sees_the_beginning_and_what_is_about_the_question():
    filler = "\n".join(f"Línea {i} sobre asuntos varios de la empresa." for i in range(4_000))
    long = Text("contrato.pdf", f"INICIO\n{filler[:90_000]}\nLa penalización por retraso es de 400 euros.\n{filler[90_000:]}")
    shown = describe_texts([long, Text("nota.txt", "Corta")], "¿Qué PENALIZACIONES hay?", 8_000)
    assert len(shown) < 8_600 and "INICIO" in shown and "400 euros" in shown and "[...]" in shown
    assert 'TEXT "contrato.pdf", ONLY SOME PARTS' in shown and 'TEXT "nota.txt", WHOLE:\nCorta' in shown


def test_the_figures_of_a_text_are_not_to_be_checked(monkeypatch):
    async def model(agent, prompt, meter):
        assert "penalización es de 437" in prompt
        return answer({"text": ["Son 437 euros, y no 951."]})

    monkeypatch.setattr(documents, "ask_agent", model)
    body = {"request": "Un resumen", "format": "docx", "data": [{"name": "a.txt", "content": "La penalización es de 437 euros."}]}
    assert asyncio.run(documents.make(Settings(), lambda *args: None, body)).check == ["951"]


# --- The request
@pytest.mark.parametrize(("kind", "start"), [("xlsx", b"PK"), ("pptx", b"PK"), ("pdf", b"%PDF"), ("docx", b"PK")])
def test_the_server_answers_with_the_file(tmp_path, kind, start):
    body = {"request": "Un informe", "format": kind, "data": [{"name": "ventas.csv", "content": CLEAN}]}
    status, made = call(Settings(data_dir=tmp_path), "POST", "/v1/documents", body)
    assert status == 200 and made["question"] == "" and made["tokens"] > 0
    assert made["name"] == f"Demo-document.{kind}"
    assert base64.b64decode(made["content_base64"]).startswith(start)


def test_it_is_announced_and_can_be_switched_off(tmp_path):
    assert "documents" in call(Settings(data_dir=tmp_path), "GET", "/v1/info")[1]["features"]
    off = Settings(data_dir=tmp_path, documents=False)
    assert "documents" not in call(off, "GET", "/v1/info")[1]["features"]
    assert call(off, "POST", "/v1/documents", {"request": "x"})[0] == 403


@pytest.mark.parametrize("body", [{}, {"request": "x", "format": "doc"}, {"request": "x", "data": [{}]}, {"request": "x", "model": "other"}])
def test_bad_requests(tmp_path, body):
    assert call(Settings(data_dir=tmp_path), "POST", "/v1/documents", body)[0] == 400


def test_a_bad_answer_is_asked_again_saying_why(monkeypatch):
    prompts, answers = [], ["nonsense", answer({"table": {"source": "x"}}), '{"question": "¿Cuál?"}']

    async def model(agent, prompt, meter):
        prompts.append(prompt)
        return answers[len(prompts) - 1]

    monkeypatch.setattr(documents, "ask_agent", model)
    made = asyncio.run(documents.make(Settings(), lambda *args: None, {"request": "Ventas"}))
    assert made.question == "¿Cuál?" and not made.content_base64
    assert "not a JSON object" in prompts[1] and "no data called 'x'" in prompts[2] and "nonsense" not in prompts[2]


def test_the_command_saves_it_without_writing_over_another(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "a.csv").write_text(CLEAN, encoding="utf-8")
    sent = []

    def request(url, path, body, timeout):
        sent.append(body)
        return json.dumps({"question": "", "name": "../a.pdf", "content_base64": "aG9sYQ==", "tokens": 5, "check": ["37"]}).encode()

    monkeypatch.setattr(cli, "_request", request)
    for _ in range(2):
        assert cli.main(["document", "Ventas", "--data", "a.csv", "--format", "pdf"]) == 0
    assert sent[0]["format"] == "pdf" and sent[0]["data"][0]["name"] == "a.csv"
    assert (tmp_path / "a.pdf").read_bytes() == (tmp_path / "a-2.pdf").read_bytes() == b"hola"
    assert "37" in capsys.readouterr().out
