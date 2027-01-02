# Patogramer para VS Code

*[English version](README.md)*

Un asistente de programación dentro de VS Code que trabaja con el servidor Patolink de tu empresa, sobre los
modelos de **Palantir** o uno **local**. Inicias sesión con tu correo de empresa; las credenciales de los modelos se
quedan en el servidor. En español y en inglés.

- **Pregunta** por tu código en un chat, o sin salir del editor (Ctrl+I).
- **Pide cambios** y míralos dentro del archivo, en colores: quédate con cada uno o descártalo.
- **Genera tests, corrige errores, refactoriza y documenta**, desde el panel, el clic derecho o la bombilla.
- **Revisa** tus cambios sin confirmar, y escribe mensajes de commit y descripciones de pull request.
- **Busca y lee en tu proyecto por su cuenta** antes de responder o cambiar algo, sin tocar los archivos que pueden tener
  secretos; el chat enseña lo que ha consultado.
- **Encarga una tarea al Agente**: trabaja en una copia del proyecto, lanza los tests y corrige hasta que pasan. Tú
  eliges si te pide permiso para cada cosa o trabaja sin preguntar.
- **Lee el repositorio entero** y recuerda cómo funciona; antes te dice cuánto tarda y cuántos tokens usa.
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
- **Botones encima de cada función**, y **Explícalo** o **Corrígelo** cuando falla un comando en el terminal. Los dos se pueden quitar.
- **Avisa si te necesita** cuando estás en otra ventana, y si algo falla con la conexión, dice qué es y cómo arreglarlo.
- **Pruébala sin servidor** en modo demo: pulsa **Probar el modo demo** en el panel.

**Manual de usuario:** `extensions/docs/manual.es.md`, en el repositorio.

## Empezar

1. Pulsa el **pato** de la barra de actividad.
2. Pon en `patogramer.serverUrl` la dirección de tu equipo, por ejemplo `https://patolink.lan`.
3. Pulsa **Conectar** y después **Iniciar sesión con tu cuenta de empresa**.
4. Abre un archivo, escribe qué quieres y pulsa Enter.

## En el terminal

El mismo asistente como aplicación de terminal, con dos modos: `chat` responde sobre el proyecto de la carpeta en la que estás y no cambia
nada; `code` hace una tarea en una copia, pregunta antes de cada comando y enseña los cambios antes de aplicarlos.
Necesita Node.js 20.3+ y Git. Una sola vez, desde esta carpeta:

```powershell
npm run compile
```

```powershell
npm link
```

Después, en cualquier proyecto:

```powershell
patogramer --url https://patolink.lan
```

- **Mayús+Tab** cambia entre chat y programar, **`/`** enseña los comandos y **`@`** nombra un archivo, que va con el mensaje.
- **Alt+Intro** empieza otra línea, **Arriba** recupera lo que escribiste antes, **Esc** para lo que esté en marcha y **Ctrl+C** dos veces sale.
- `patogramer chat "..."` y `patogramer code "..."` hacen una cosa y terminan. `--demo` lo prueba sin servidor.
- La dirección puede estar en `PATOLINK_URL` (si no hay, `http://127.0.0.1:8080`) y el token de la API en `PATOLINK_API_TOKEN`. Con
  cuentas de empresa abre el navegador cada vez que arranca: la sesión no se guarda.

## Desarrollar

Desde la carpeta raíz del repositorio:

```powershell
.\dev.ps1 setup vscode
```

```powershell
.\dev.ps1 test vscode
```

```powershell
.\dev.ps1 build vscode
```

Para depurar, abre `extensions/vscode` en VS Code y pulsa F5. Hay otras dos baterías de tests, desde esta
carpeta:

- `npm run test:vscode` ejecuta la extensión dentro del VS Code instalado, en una ventana temporal y en modo
  demo.
- `npm test` con `PATOLINK_TEST_SERVER` en `http://127.0.0.1:8080` prueba también contra un servidor real
  (arráncalo con `.\dev.ps1 serve`).

| Ruta | Contenido |
|---|---|
| `src/core/` | Lo que no depende de VS Code: cliente del servidor, inicio de sesión, demo, diff, propuestas, historial |
| `src/controller.ts`, `panelMessages.ts`, `panelState.ts` | Junta las piezas, qué acción es cada mensaje del panel y lo que enseña |
| `src/tabs.ts`, `messenger.ts`, `shortcuts.ts`, `preferences.ts`, `commands.ts` | Las pestañas Asistente y Agente, enviar un mensaje, los botones que envían uno, lo que se elige en el panel y los comandos de VS Code |
| `src/taskQueue.ts`, `completions.ts` | Las tareas del agente que esperan su turno, y el código sugerido al escribir |
| `src/typingHelp.ts`, `nextEdits.ts`, `src/core/snippets.ts`, `recentEdits.ts`, `suggestions.ts` | Lo que comparten las sugerencias al escribir, la siguiente edición, y lo que le cuentan al modelo y apuntan |
| `src/correctionWatch.ts`, `src/core/corrections.ts`, `risk.ts`, `estimate.ts`, `relatedTests.ts` | Lo que el desarrollador siempre corrige, el orden de los cambios, lo que suele gastar una tarea y qué tests lanzar primero |
| `src/tasks.ts`, `assistant.ts`, `proposals.ts`, `pages.ts` | Lo que se está ejecutando en cada chat, lo que se pide a los modelos, los cambios propuestos, y las páginas del equipo y del gasto |
| `src/inlinePreview.ts`, `src/inlineChat.ts` | Los cambios dentro del archivo y Ctrl+I |
| `src/connection.ts`, `contextFiles.ts`, `conversations.ts`, `rounds.ts`, `projectCheck.ts`, `projectGuide.ts`, `projectTools.ts`, `gitWriter.ts` | Una responsabilidad cada uno |
| `src/cli/` | La aplicación para el terminal, sobre `src/core/` |
| `src/agent.ts`, `src/agent/` | El modo Agente: lo que le pide el panel, y cada tarea por partes (cómo empieza, sus pasos, sus comprobaciones, sus ayudantes, su resultado) |
| `src/core/agentLoop.ts`, `agentTools.ts`, `workCopy.ts`, `permissions.ts`, `mcp.ts` | De qué está hecho el agente: el bucle, sus herramientas, la copia aparte, los permisos y los servidores MCP |
| `src/core/apps.ts`, `sharedWork.ts`, `modelParts.ts`, `encoding.ts` | Lo que arranca el agente, sus ayudantes que escriben, qué modelo hace qué y la codificación antigua de Windows |
| `src/core/secrets.ts`, `container.ts` | Las contraseñas que se ocultan al modelo, y los comandos del agente dentro de un contenedor |
| `../shared-tests` | Casos que tienen que pasar las dos extensiones: qué es un secreto, qué rutas y comandos son peligrosos |
| `src/core/effort.ts`, `conflicts.ts`, `lineHistory.ts` | Los niveles del agente, y lo que sabe Git de un conflicto y de unas líneas |
| `src/core/projectGuide.ts`, `guideReading.ts` | Las notas sobre todo el repositorio, y la lectura que las escribe |
| `media/panel/` | La página del panel: un módulo por cada parte, `pages/` y `styles/`. También la usa Visual Studio |
| `media/` | Los iconos |
| `l10n/`, `package.nls*.json` | Los textos en español. Un test comprueba que no falte ninguno |
| `src/test/`, `src/itest/` | Tests del núcleo y dentro de VS Code (sus partes van en orden, en una misma ventana) |
