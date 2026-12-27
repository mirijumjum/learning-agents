# DevFactory para VS Code

*[English version](README.md)*

Un asistente de programación dentro de VS Code que usa modelos propios en **vLLM** o los de **Palantir Foundry** a
través del servidor DevFactory de tu equipo. En tu PC no se guarda ninguna clave de los modelos. En español y en inglés.

- **Pregunta** por tu código en un chat, o sin salir del editor (Ctrl+I).
- **Pide cambios** y míralos dentro del archivo, en colores: quédate con cada uno o descártalo.
- **Genera tests, corrige errores, refactoriza y documenta**, desde el panel, el clic derecho o la bombilla.
- **Revisa** tus cambios sin confirmar, y escribe mensajes de commit y descripciones de pull request.
- **Pruébala sin servidor** en modo demo: pulsa **Probar el modo demo** en el panel.

**Manual de usuario:** `docs/manual.es.md`.

## Empezar

1. Pulsa el **pato** de la barra de actividad.
2. Pon en **DevFactory: Server Url** la dirección de tu equipo, por ejemplo `https://devfactory.lan`.
3. Pulsa **Conectar** y después **Iniciar sesión en Foundry** o, con modelos propios, **Guardar el token de la API…**.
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
| `src/controller.ts` | El panel y sus acciones |
| `src/inlinePreview.ts`, `src/inlineChat.ts` | Los cambios dentro del archivo y Ctrl+I |
| `src/connection.ts`, `contextFiles.ts`, `conversations.ts`, `rounds.ts`, `projectCheck.ts`, `gitWriter.ts`, `jobs.ts` | Una responsabilidad cada uno |
| `media/` | La página del panel, sus estilos e iconos |
| `l10n/`, `package.nls*.json` | Los textos en español. Un test comprueba que no falte ninguno |
| `src/test/`, `src/itest/` | Tests del núcleo y dentro de VS Code |
