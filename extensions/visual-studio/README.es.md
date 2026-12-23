# DevFactory para Visual Studio

*[English version](README.md)*

Extensión de Visual Studio 2022 (17.9+): preguntar por el código, proponer cambios en un diff, aplicarlos y
refinarlos, generar pruebas, revisar los cambios sin confirmar y lanzar tareas completas, con un servidor
DevFactory y los modelos de Palantir Foundry.

**Manual:** `docs/manual.es.md`.

## Desarrollar

Desde la carpeta raíz del repositorio:

```powershell
.\dev.ps1 test visual-studio
```

```powershell
.\dev.ps1 build visual-studio
```

Para depurarla con F5, instala la carga de trabajo **Desarrollo de extensiones de Visual Studio** en el
instalador de Visual Studio y abre `DevFactory.VisualStudio.sln`.

| Carpeta | Contenido |
|---|---|
| `src/DevFactory.Core` | Cliente de la API, inicio de sesión de Foundry, sesión cifrada, reglas de rutas, diff y propuestas. No depende de Visual Studio |
| `src/DevFactory.VisualStudio` | La extensión: órdenes, panel y aplicación de cambios en el editor |
| `tests/DevFactory.Core.Tests` | Tests del núcleo |

Un test se ejecuta contra un servidor real. Arráncalo con `.\dev.ps1 serve` y, en otra ventana:

```powershell
$env:DEVFACTORY_TEST_SERVER = "http://127.0.0.1:8080"; .\dev.ps1 test visual-studio
```
