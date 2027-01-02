# Patogramer para Visual Studio

*[English version](README.md)*

Un asistente de programación dentro de Visual Studio 2022 (17.9+) que usa los modelos de **Palantir** o uno propio
servido con **vLLM**, a través del servidor Patolink de tu empresa. Es la misma extensión que la de VS Code: el
mismo panel, los mismos modos y los cambios dentro del archivo, en colores. En español y en inglés.

- **Pregunta** por tu código en un chat, o sin salir del editor (Alt+I).
- **Pide cambios** y míralos dentro del archivo: quédate con cada uno o descártalo.
- **Encarga una tarea entera al agente**: trabaja en una copia del proyecto, lanza los tests y corrige lo que falle.
- **Que conozca tu proyecto**: busca en él por su cuenta, o lee el repositorio entero y escribe una guía.
- **Genera tests, corrige errores, refactoriza y documenta**, desde el panel, el clic derecho o la bombilla.
- **Revisa** tus cambios sin confirmar, y escribe mensajes de commit y descripciones de pull request.
- **Déjale varias tareas** en la pestaña Agente: las hace en orden mientras tú sigues. Enseña antes su plan, se revisa a sí
  mismo, continúa donde se quedó y puede volver a un paso anterior.
- **Código sugerido** en gris mientras escribes, si lo enciendes.
- **La siguiente edición**: cambias un nombre y te enseña en qué otro sitio del archivo debería cambiar; Tab te lleva y lo acepta.
- **Lo delicado, primero**: seguridad, precios y datos arriba en cada propuesta. Y si siempre corriges lo mismo, te ofrece aprenderlo.
- **Comparte con el equipo** normas y comandos (`/nuevo-endpoint`), y mira cuántos tokens gastas.
- **Elige el modelo**, potente o rápido, y valora las respuestas con 👍 y 👎.
- **Fíate de sus arreglos**: los demuestra con un test que falla sin el arreglo y pasa con él, y arranca tu aplicación para probarla.
- **Háblale mientras trabaja** y dale tareas largas: resume lo que lleva hecho y reparte los cambios grandes entre ayudantes.
- **Git**: resuelve conflictos diciendo qué quería cada lado, y explica por qué unas líneas están así con sus commits.
- **Tareas ya preparadas** para el agente, que también puede leer páginas web si se lo permites.
- **Tus contraseñas se quedan aquí**: las que hay escritas en el código se ocultan al modelo. Y el agente puede ejecutar sus comandos dentro de un contenedor, si tienes Docker.
- **Botones encima de cada función**, y **Explícalo** o **Corrígelo** cuando falla la compilación. Los dos se pueden quitar.
- **Avisa si te necesita** cuando estás en otra ventana, y si algo falla con la conexión, dice qué es y cómo arreglarlo.
- **Pruébala sin servidor** en modo demo: pulsa **Probar el modo demo** en el panel.

**Manual de usuario:** `extensions/docs/manual.es.md`, en el repositorio.

## Desarrollar

Desde la carpeta raíz del repositorio:

```powershell
.\dev.ps1 test visual-studio
```

```powershell
.\dev.ps1 build visual-studio
```

`dotnet build` no puede generar el instalador: `dev.ps1` usa el MSBuild de Visual Studio, sin necesitar ninguna
carga de trabajo. Para depurar con F5, instala la carga **Desarrollo de extensiones de Visual Studio** y abre
`Patogramer.VisualStudio.sln`.

| Ruta | Contenido |
|---|---|
| `src/Patogramer.Core` | Lo que no depende de Visual Studio: cliente del servidor, inicio de sesión, demo, diff, historial |
| `src/Patogramer.Core/Panel` | El panel y sus acciones; habla con Visual Studio solo a través de `IIde`. `Controller.cs` junta las piezas |
| `src/Patogramer.Core/Panel/Agent` | Cada tarea del agente, por partes: cómo empieza, sus pasos, sus comprobaciones, sus ayudantes, su resultado |
| `src/Patogramer.Core/l10n` | Los textos propios en español; el resto son los de `extensions/vscode/l10n`. Un test comprueba que no falte ninguno |
| `src/Patogramer.VisualStudio/Shell` | Ventana, menús, opciones, diálogos y la implementación de `IIde` |
| `src/Patogramer.VisualStudio/Editor` | Los cambios dentro del archivo, la bombilla, Alt+I y el código sugerido al escribir |
| `../shared-tests` | Casos que tienen que pasar las dos extensiones: qué es un secreto, qué rutas y comandos son peligrosos |
| `tests/Patogramer.Core.Tests` | Tests del núcleo y del panel, con un Visual Studio simulado |

La página del panel es la de `extensions/vscode/media/panel`: un cambio allí llega a las dos
extensiones.

Dos tests se ejecutan contra un servidor real en modo demo. Arráncalo con `.\dev.ps1 serve` y, en otra ventana:

```powershell
$env:PATOLINK_TEST_SERVER = "http://127.0.0.1:8080"; .\dev.ps1 test visual-studio
```
