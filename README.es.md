# DevFactory

*[English version](README.md)*

Un asistente de programación para **Visual Studio** y **VS Code** que usa modelos de lenguaje propios, servidos
con **vLLM**, o los de **Palantir Foundry**. Le preguntas por tu código o le pides un cambio; él propone las modificaciones y tú
decides con qué te quedas.

![Arquitectura](docs/img/architecture-es.png)

- Las **extensiones** hablan con el **servidor DevFactory** de tu equipo, en la red local.
- El servidor ejecuta los agentes y llama al modelo: a **vuestro vLLM**, o a Foundry con **el inicio de sesión de
  cada desarrollador**.
- **Ningún secreto del modelo** (la clave de vLLM o los de Foundry) se guarda en los PC, en GitHub ni en este repositorio.

## Qué hay en este repositorio

| Carpeta | Qué es | Manual |
|---|---|---|
| [`extensions/vscode`](extensions/vscode) | La extensión de VS Code | [Leer](extensions/vscode/docs/manual.es.md) · [PDF](docs/pdf/DevFactory-VSCode.es.pdf) |
| [`extensions/visual-studio`](extensions/visual-studio) | La extensión de Visual Studio | [Leer](extensions/visual-studio/docs/manual.es.md) · [PDF](docs/pdf/DevFactory-VisualStudio.es.pdf) |
| [`server`](server) | El servidor con los agentes y su despliegue con Docker y GitHub Actions | [Leer](server/docs/manual.es.md) · [PDF](docs/pdf/DevFactory-Server.es.pdf) |
| [`docs/palantir-foundry`](docs/palantir-foundry) | Qué es Palantir Foundry y cómo prepararlo | [Leer](docs/palantir-foundry/manual.es.md) · [PDF](docs/pdf/Palantir-Foundry.es.pdf) |

`dev.ps1`, en la carpeta raíz, prepara, prueba y genera todo.

## Empezar en un PC nuevo

Necesitas Windows, [Git](https://git-scm.com) y las herramientas de las piezas que vayas a usar:

| Para usar | Instala |
|---|---|
| La extensión de VS Code | [VS Code](https://code.visualstudio.com) 1.90+ y [Node.js](https://nodejs.org) 20+ |
| La extensión de Visual Studio | Visual Studio 2022 17.9+ y el [SDK de .NET](https://dotnet.microsoft.com/download) 8+ |
| El servidor | [Python](https://www.python.org/downloads/) 3.10+ |

**1. Clona** esta rama:

```powershell
git clone --branch feature/vscode-extension https://github.com/mirijumjum/learning-agents.git devfactory
```

```powershell
cd devfactory
```

**2. Mira qué tienes.** No instala nada; solo dice qué herramientas faltan y para qué es cada una:

```powershell
.\dev.ps1 check
```

> Si PowerShell dice que la ejecución de scripts está deshabilitada, permítela en esta ventana con
> `Set-ExecutionPolicy -Scope Process Bypass`.

**3. Instala las dependencias**, todas dentro de esta carpeta:

```powershell
.\dev.ps1 setup
```

**4. Genera e instala la extensión.** Los instaladores quedan en `dist\`:

```powershell
.\dev.ps1 build
```

```powershell
.\dev.ps1 install
```

Esto instala la de VS Code. Para Visual Studio, ciérralo y haz doble clic en
`dist\devfactory-visual-studio.vsix`.

**5. Pruébala, sin modelo ni servidor.** En VS Code, pulsa el pato de la barra izquierda; en Visual
Studio, **Extensiones → DevFactory → Abrir el panel**. Después, **Probar el modo demo**. Para probar también el servidor, ejecuta `.\dev.ps1 serve` y conéctate a
`http://localhost:8080`: usa un modelo simulado y nada sale de tu PC.

Para usar un modelo propio con vLLM, sigue el [manual del servidor](server/docs/manual.es.md), secciones 2 y 3.5.
Para usar los de Foundry, sigue la [guía de Palantir Foundry](docs/palantir-foundry/manual.es.md) y después
el [manual del servidor](server/docs/manual.es.md).

## Por dónde seguir

| Quiero… | Lee |
|---|---|
| Usar el asistente | El manual de tu extensión |
| Instalar el servidor para el equipo | [Manual del servidor](server/docs/manual.es.md), sección 3 |
| Saber qué pedir al administrador de Foundry | [Guía de Palantir Foundry](docs/palantir-foundry/manual.es.md), sección 5 |
| Tener revisiones automáticas de pull requests | [Manual del servidor](server/docs/manual.es.md), sección 5 |
| Cambiar el código | El README de cada carpeta |

## Las órdenes de `dev.ps1`

| Orden | Qué hace |
|---|---|
| `check` | Muestra qué herramientas hay instaladas |
| `setup` | Instala las dependencias |
| `test` | Ejecuta los tests automáticos |
| `build` | Genera las dos extensiones en `dist\` |
| `install` | Instala la extensión de VS Code |
| `serve` | Arranca el servidor en este PC |
| `pdf` | Regenera los PDF de los manuales |

`setup`, `test` y `build` admiten una sola pieza: `.\dev.ps1 test server` (o `vscode`, `visual-studio`).

## Estado

Las tres piezas tienen tests automáticos y funcionan juntas con el modelo simulado. **Aún sin probar:** un
vLLM o un Foundry reales y el despliegue con Docker en un servidor de verdad. Cada
manual dice qué está comprobado.
