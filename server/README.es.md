# Servidor DevFactory

*[English version](README.md)*

Los agentes que usan las extensiones de Visual Studio y VS Code, sobre Palantir, un modelo local o un modo demo. Python,
aiohttp y Microsoft Agent Framework.

**Manual:** `docs/manual.es.md` explica la instalación, la configuración, la API, la operación y la seguridad.

## Desarrollar

Desde la carpeta raíz del repositorio:

```powershell
.\dev.ps1 setup server
```

```powershell
.\dev.ps1 test server
```

```powershell
.\dev.ps1 serve
```

Los tests no necesitan un modelo ni red: simulan Palantir, un servidor de modelos local, el inicio de sesión de
empresa y GitHub.

| Ruta | Contenido |
|---|---|
| `src/devfactory/server.py`, `api/`, `jobs.py` | El servidor, su API HTTP (un fichero por cada parte) y la cola de tareas |
| `src/devfactory/auth.py`, `signin.py` | Quién llama: el inicio de sesión de empresa y el token de la API |
| `src/devfactory/assist/` | Preguntar, proponer y revisar: qué se manda al modelo (`prompts.py`) y cómo se comprueba su respuesta (`answers.py`) |
| `src/devfactory/tools/` | Las herramientas de las que se habla al modelo: `catalog.py` las describe y el IDE las ejecuta |
| `src/devfactory/documents/` | Los archivos de Excel, Word, PDF y PowerPoint: lo que dicen, y un fichero por formato |
| `src/devfactory/teams/` | El bot de Microsoft Teams |
| `src/devfactory/backends/` | Un fichero por modo: `palantir.py`, `local.py`, `demo.py`. Un tipo de modelo nuevo es un fichero nuevo aquí |
| `src/devfactory/model_link.py` | Si el modelo local está, cuánto cabe en él, y cambiarlo desde el editor |
| `src/devfactory/agents.py`, `errors.py` | Agentes, topes de tokens y qué significa cada fallo de un modelo |
| `src/devfactory/turns.py`, `metrics.py` | A quién le toca cuando piden muchos, y cómo va el servidor |
| `src/devfactory/usage.py`, `team.py` | El gasto de cada persona, y las normas y comandos del equipo |
| `src/devfactory/config/` | Todos los ajustes |
| `src/devfactory/check.py` | `devfactory check`: prueba los ajustes de verdad |
| `src/devfactory/measure.py`, `measure_tasks/` | `devfactory measure`: cuántas tareas de ejemplo resuelve el agente, y con cuánto tiempo y tokens |
| `src/devfactory/workflow.py`, `files.py`, `sandbox.py` | Tareas completas |
| `src/devfactory/instructions/` | Las instrucciones de cada agente. Su comportamiento se cambia aquí, sin tocar código |
| `clients/` | Cliente de PowerShell y ejemplos HTTP |
| `deploy/` | Docker, HTTPS, el runner de GitHub Actions y sus workflows |
| `tests/` | Tests automáticos |
