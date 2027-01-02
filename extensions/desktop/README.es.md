# Patogramer de escritorio

*[English version](README.md)*

El mismo asistente en su propia ventana, sin editor. Abres la carpeta de un proyecto y eliges cómo hablar con él:

- **Chat** responde sobre el proyecto y no cambia nada.
- **Programar** hace una tarea en una copia del proyecto. Pregunta antes de ejecutar un comando, enseña los cambios y solo los aplica si dices que sí.

Las conversaciones de cada carpeta quedan a la izquierda. **`@`** nombra un archivo, que va con el mensaje.

## Pruébalo

Necesitas [Node.js](https://nodejs.org) 22.12+. En esta carpeta:

```powershell
npm ci
```

```powershell
npm start
```

**Probar sin servidor** da respuestas de ejemplo. Para usar un modelo, escribe la dirección de tu servidor Patolink. Está abajo a la izquierda.

## Crear el programa

```powershell
npm run package
```

Queda en `dist\Patogramer-win32-x64`, y se abre con `Patogramer.exe`. Ocupa unos 360 MB, porque lleva su propio navegador (Electron).
No está firmado, así que Windows puede avisar la primera vez en otro PC.

## Lo que guarda en tu PC

En `%APPDATA%\Patogramer`: la dirección, las últimas carpetas y las conversaciones, que pueden tener trozos de tu código. Windows cifra
para tu usuario el token y el inicio de sesión.

## Cómo está hecho

| Archivo | Qué es |
|---|---|
| `src/main.ts`, `src/preload.ts` | La ventana, y el único camino de la página al programa |
| `src/desk.ts` | Lo que la página puede pedir, y lo que se le cuenta |
| `src/conversation.ts`, `src/chats.ts`, `src/settings.ts` | Lo que se dice, y lo que se guarda |
| `page/` | Lo que se ve |

Los dos modos, la conexión y las herramientas son los de [la extensión](../vscode) (`src/cli/` y `src/core/`), y las respuestas se
dibujan con los archivos de su panel. `npm test` lo prueba sin abrir ninguna ventana.
