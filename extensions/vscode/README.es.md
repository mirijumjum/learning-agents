# Patogramer para VS Code

*[English version](README.md)*

Un asistente de programación dentro de VS Code que trabaja con el servidor DevFactory de tu empresa, sobre los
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
- **Comparte con el equipo** normas y comandos (`/nuevo-endpoint`), y mira cuántos tokens gastas.
- **Elige el modelo**, potente o rápido, y valora las respuestas con 👍 y 👎.
- **Fíate de sus arreglos**: los demuestra con un test que falla sin el arreglo y pasa con él, y arranca tu aplicación para probarla.
- **Háblale mientras trabaja** y dale tareas largas: resume lo que lleva hecho y reparte los cambios grandes entre ayudantes.
- **Git**: resuelve conflictos diciendo qué quería cada lado, y explica por qué unas líneas están así con sus commits.
- **Tareas ya preparadas** para el agente, que también puede leer páginas web si se lo permites.
- **Botones encima de cada función**, y **Explícalo** o **Corrígelo** cuando falla un comando en el terminal. Los dos se pueden quitar.
- **Pruébala sin servidor** en modo demo: pulsa **Probar el modo demo** en el panel.

**Manual de usuario:** `docs/manual.es.md`.

## Empezar

1. Pulsa el **pato** de la barra de actividad.
2. Pon en `devfactory.serverUrl` la dirección de tu equipo, por ejemplo `https://devfactory.lan`.
3. Pulsa **Conectar** y después **Iniciar sesión con tu cuenta de empresa**.
4. Abre un archivo, escribe qué quieres y pulsa Enter.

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
- `npm test` con `DEVFACTORY_TEST_SERVER` en `http://127.0.0.1:8080` prueba también contra un servidor real
  (arráncalo con `.\dev.ps1 serve`).

| Ruta | Contenido |
|---|---|
| `src/core/` | Lo que no depende de VS Code: cliente del servidor, inicio de sesión, demo, diff, propuestas, historial |
| `src/controller.ts`, `panelMessages.ts` | Lo que enseña el panel y sus acciones, y qué acción es cada mensaje suyo |
| `src/taskQueue.ts`, `completions.ts` | Las tareas del agente que esperan su turno, y el código sugerido al escribir |
| `src/tasks.ts`, `assistant.ts`, `proposals.ts`, `pages.ts` | Lo que se está ejecutando en cada chat, lo que se pide a los modelos, los cambios propuestos, y las páginas del equipo y del gasto |
| `src/inlinePreview.ts`, `src/inlineChat.ts` | Los cambios dentro del archivo y Ctrl+I |
| `src/connection.ts`, `contextFiles.ts`, `conversations.ts`, `rounds.ts`, `projectCheck.ts`, `projectGuide.ts`, `projectTools.ts`, `gitWriter.ts`, `jobs.ts` | Una responsabilidad cada uno |
| `src/agent.ts`, `src/core/agentLoop.ts`, `agentTools.ts`, `workCopy.ts`, `permissions.ts`, `mcp.ts` | El modo Agente: el bucle, sus herramientas, la copia aparte, los permisos y los servidores MCP |
| `src/core/apps.ts`, `sharedWork.ts`, `modelParts.ts`, `encoding.ts` | Lo que arranca el agente, sus ayudantes que escriben, qué modelo hace qué y la codificación antigua de Windows |
| `src/core/effort.ts`, `conflicts.ts`, `lineHistory.ts` | Los niveles del agente, y lo que sabe Git de un conflicto y de unas líneas |
| `media/` | La página del panel, sus estilos e iconos |
| `l10n/`, `package.nls*.json` | Los textos en español. Un test comprueba que no falte ninguno |
| `src/test/`, `src/itest/` | Tests del núcleo y dentro de VS Code |
