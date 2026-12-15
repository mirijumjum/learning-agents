# Palantir Foundry y extensiones para el IDE

Arquitectura: GitHub y GitHub Actions (con un runner autoalojado) ejecutan el orquestador de agentes en
un servidor local; el modelo es el LLM de Palantir Foundry; el resultado se publica en GitHub como
comentarios o pull requests.

| Documento | Contenido |
|---|---|
| [01-Palantir-Foundry.md](01-Palantir-Foundry.md) ([PDF](01-Palantir-Foundry.pdf)) | Qué es Palantir Foundry, sus piezas, cómo se usan sus modelos desde fuera y un ejemplo aplicado: revisión de pull requests desde GitHub Actions |
| [02-Extensiones-VS-y-VSCode.md](02-Extensiones-VS-y-VSCode.md) ([PDF](02-Extensiones-VS-y-VSCode.pdf)) | Análisis de viabilidad de la arquitectura con alternativas, el workflow y, paso a paso, las extensiones de VS Code y Visual Studio; alternativa con un servidor MCP |

## Regenerar los PDF

Los `.md` son la fuente; los diagramas se generan con `diagramas.py`. Necesita `pip install reportlab pymupdf`
y las fuentes Calibri y Consolas de Windows.

```powershell
python diagramas.py
python build_pdf.py 01-Palantir-Foundry.md --footer "Palantir Foundry: qué es, cómo se usa y un ejemplo aplicado"
python build_pdf.py 02-Extensiones-VS-y-VSCode.md --footer "Extensiones para Visual Studio y VS Code con los agentes"
```

## Qué está comprobado

| Pieza | Estado |
|---|---|
| Código de la extensión de VS Code | Pasa la comprobación de tipos de TypeScript; no probado dentro de VS Code |
| Workflow, script bash, servidor MCP y ejemplos de Python | Sintaxis comprobada; no ejecutados contra GitHub ni Foundry |
| Código de la extensión de Visual Studio | Sin compilar (necesita .NET 8 y el SDK de VisualStudio.Extensibility) |
| API `/v2/jobs` del orquestador | Es un contrato a construir: el orquestador actual no la tiene |
