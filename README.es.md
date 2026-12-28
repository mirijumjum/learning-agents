# DevFactory

*[English version](README.md)*

Un asistente de programación para **Visual Studio** y **VS Code** que usa los modelos de lenguaje de
**Palantir Foundry** o **uno que corra en vuestras propias máquinas**. Le preguntas por tu código o le pides un cambio; él propone las modificaciones y tú
decides con qué te quedas.

![Arquitectura](docs/img/architecture-es.png)

- Las **extensiones** hablan con el **servidor DevFactory** de tu equipo, en la red local.
- Los desarrolladores **inician sesión con su correo de empresa**. Nadie necesita una cuenta de Palantir.
- El servidor ejecuta los agentes y guarda las **únicas credenciales de los modelos**. Nunca llegan a los PC, a GitHub
  ni a este repositorio.
- Tiene tres modos, que se eligen con un solo ajuste: `palantir`, `local` (vLLM, LM Studio, Ollama…) y `demo`.

## Qué hay en este repositorio

| Carpeta | Qué es | Manual |
|---|---|---|
| [`extensions/vscode`](extensions/vscode) | Patogramer, la extensión de VS Code | [Leer](extensions/vscode/docs/manual.es.md) · [PDF](docs/pdf/DevFactory-VSCode.es.pdf) |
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

**5. Pruébala, sin servidor ni modelo.** En VS Code, pulsa el pato de la barra izquierda y después **Probar el
modo demo**. Para probar también el servidor, ejecuta `.\dev.ps1 serve` y conéctate a
`http://localhost:8080`: arranca en modo demo y nada sale de tu PC.

Para usar modelos reales, sigue el [manual del servidor](server/docs/manual.es.md) y, si son los de Palantir, antes
la [guía de Palantir Foundry](docs/palantir-foundry/manual.es.md).

## Por dónde seguir

| Quiero… | Lee |
|---|---|
| Usar el asistente | El manual de tu extensión |
| Instalar el servidor para el equipo | [Manual del servidor](server/docs/manual.es.md), sección 3 |
| Preparar el inicio de sesión con cuentas de empresa | [Manual del servidor](server/docs/manual.es.md), sección 4 |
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
GitHub ejecuta los mismos tests en cada push ([`tests.yml`](.github/workflows/tests.yml)).

## Estado

Las tres piezas tienen tests automáticos y funcionan juntas en modo demo. **Aún sin probar:** un Palantir
real, un modelo local real, un inicio de sesión de empresa real, el despliegue con Docker en un servidor de verdad y la extensión dentro de Visual Studio. Cada
manual dice qué está comprobado.
