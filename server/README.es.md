# Servidor Patolink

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
| `src/patolink/server.py`, `api/`, `jobs.py` | El servidor, su API HTTP (un fichero por cada parte) y la cola de tareas |
| `src/patolink/auth.py`, `signin.py` | Quién llama: el inicio de sesión de empresa y el token de la API |
| `src/patolink/assist/` | Preguntar, proponer y revisar: qué se manda al modelo (`prompts.py`) y cómo se comprueba su respuesta (`answers.py`) |
| `src/patolink/tools/` | Las herramientas de las que se habla al modelo: `catalog.py` las describe y el IDE las ejecuta |
| `src/patolink/documents/` | Los archivos de Excel, Word, PDF y PowerPoint: lo que dicen, y un fichero por formato |
| `src/patolink/teams/` | El bot de Microsoft Teams |
| `src/patolink/backends/` | Un fichero por modo: `palantir.py`, `local.py`, `demo.py`. Un tipo de modelo nuevo es un fichero nuevo aquí |
| `src/patolink/model_link.py` | Si el modelo local está, cuánto cabe en él, y cambiarlo desde el editor |
| `src/patolink/agents.py`, `errors.py` | Agentes, topes de tokens y qué significa cada fallo de un modelo |
| `src/patolink/turns.py`, `metrics.py` | A quién le toca cuando piden muchos, y cómo va el servidor |
| `src/patolink/usage.py`, `team.py` | El gasto de cada persona, y las normas y comandos del equipo |
| `src/patolink/config/` | Todos los ajustes |
| `src/patolink/check.py` | `patolink check`: prueba los ajustes de verdad |
| `src/patolink/measure.py`, `measure_tasks/` | `patolink measure`: cuántas tareas de ejemplo resuelve el agente, y con cuánto tiempo y tokens |
| `src/patolink/workflow.py`, `files.py`, `sandbox.py` | Tareas completas |
| `src/patolink/instructions/` | Las instrucciones de cada agente. Su comportamiento se cambia aquí, sin tocar código |
| `clients/` | Cliente de PowerShell y ejemplos HTTP |
| `deploy/` | Docker, HTTPS, el runner de GitHub Actions y sus workflows |
| `tests/` | Tests automáticos |
