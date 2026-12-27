# Servidor DevFactory

*[English version](README.md)*

Los agentes que usan las extensiones de Visual Studio y VS Code, sobre modelos propios (vLLM) o de Palantir Foundry. Python,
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

Los tests no necesitan Foundry ni red: usan un modelo, un vLLM, un Foundry y un GitHub simulados.

| Ruta | Contenido |
|---|---|
| `src/devfactory/server.py` | API HTTP, autenticación y cola de tareas |
| `src/devfactory/assist.py` | Preguntar, proponer y revisar: qué se manda al modelo y cómo se comprueba su respuesta |
| `src/devfactory/foundry.py` | Tokens de Foundry, proxy de modelos y comprobación del usuario |
| `src/devfactory/llm.py` | Clientes de los modelos y topes de tokens |
| `src/devfactory/config.py` | Todos los ajustes |
| `src/devfactory/workflow.py`, `files.py`, `sandbox.py` | Tareas completas |
| `src/devfactory/instructions/` | Las instrucciones de cada agente. Su comportamiento se cambia aquí, sin tocar código |
| `src/devfactory/mock.py` | El modelo simulado |
| `clients/` | Cliente de PowerShell y ejemplos HTTP |
| `deploy/` | Docker, HTTPS, el runner de GitHub Actions y sus workflows |
| `tests/` | Tests automáticos |
