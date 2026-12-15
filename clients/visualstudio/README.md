# DevFactory para Visual Studio

Extensión de Visual Studio 2022 (17.9+) que usa los agentes de un servidor DevFactory con los modelos
de Palantir Foundry: preguntar sobre el código, proponer cambios con diff, aplicarlos y refinarlos,
generar pruebas, corregir errores, revisar los cambios sin confirmar y lanzar tareas completas.

Cada desarrollador inicia sesión en Foundry desde la extensión (OAuth con PKCE, sin secreto de
aplicación) y el servidor usa su token sin guardarlo.

Guía completa: [docs/servidor-local/09-extension-visual-studio.md](../../docs/servidor-local/09-extension-visual-studio.md).

| Carpeta | Contenido |
|---|---|
| `src/DevFactory.Core` | Cliente de la API, login de Foundry, sesión cifrada (DPAPI), reglas de rutas, diff y estado de las propuestas. No depende de Visual Studio |
| `src/DevFactory.VisualStudio` | La extensión (VisualStudio.Extensibility, fuera de proceso): comandos, panel y aplicación de cambios en el editor |
| `tests/DevFactory.Core.Tests` | Tests de `DevFactory.Core` |

```powershell
dotnet test DevFactory.VisualStudio.sln -c Release
dotnet build DevFactory.VisualStudio.sln -c Release
```

Para el test de extremo a extremo, arrancar antes un servidor con el modelo simulado y definir
`DEVFACTORY_TEST_SERVER`:

```powershell
$env:DEVFACTORY_PROVIDER = "mock"; $env:DEVFACTORY_SANDBOX = "local"; $env:DEVFACTORY_PORT = "8765"
devfactory serve
```

```powershell
$env:DEVFACTORY_TEST_SERVER = "http://127.0.0.1:8765"; dotnet test DevFactory.VisualStudio.sln
```

El instalador queda en `src/DevFactory.VisualStudio/bin/Release/net8.0-windows8.0/DevFactory.VisualStudio.vsix`.
