# DevFactory para VS Code

Los agentes de DevFactory dentro de VS Code. La extensión habla con el **servidor local de DevFactory** y
este usa los modelos de **Palantir Foundry** con el usuario de cada desarrollador. En el PC no hay ningún
secreto de Foundry: solo la sesión de cada persona, guardada cifrada en el almacén seguro del sistema.

Hace lo mismo que la extensión de Visual Studio (`clients/visualstudio`) y usa la misma API. Además
tiene un **modo demo** que funciona sin servidor ni Palantir, y está en **inglés y español**.

## Modo demo (sin servidor ni Palantir)

Para probar la extensión sin nada más: ajuste **DevFactory: Demo Mode**, el botón **Probar el modo demo**
del panel cuando no hay conexión, o el comando **DevFactory: Activar o desactivar el modo demo** (también en
el icono del matraz de la cabecera del panel). Nada sale del PC.

| Modo | En la demo |
|---|---|
| Preguntar | Responde siempre lo mismo: explica que es una demo y qué se puede probar |
| Editar, Tests, Corregir, Refactorizar, Documentar | Propone un comentario `DevFactory demo: …` en el archivo abierto, encima de la selección si la hay, con la sintaxis de comentario del lenguaje (`//`, `#`, `--`, `<!-- -->`, `/* */`…). Se ve en el diff y se aplica o descarta como un cambio real. Al refinar, el comentario se sustituye, no se duplica. Los JSON no admiten comentarios: no se propone nada |
| Revisar cambios | Un hallazgo de ejemplo en tu primer cambio sin confirmar (necesita un repositorio de Git) |
| Tarea completa | Progreso simulado en unos segundos y un zip con un `README.txt` de ejemplo |

## Idiomas

Inglés y español. El panel y los mensajes siguen el idioma de VS Code, o el que fijes en **DevFactory:
Language** (`auto`, `en`, `es`). Los menús, los comandos y los ajustes siguen siempre el idioma de VS Code
(`package.nls.json` y `package.nls.es.json`). Los textos están en inglés en el código y su traducción en
`l10n/bundle.l10n.es.json`; un test comprueba que todos están traducidos. Los mensajes de error que manda
el servidor llegan en inglés.

## Qué hace

Un panel **DevFactory** en la barra lateral (icono de la fábrica) con ocho modos:

| Modo | Qué hace |
|---|---|
| **Preguntar** | Responde sobre tu código sin tocar nada |
| **Editar** | Propone los cambios que pidas |
| **Tests** | Genera pruebas para el código seleccionado |
| **Corregir** | Busca y corrige un error que describas |
| **Refactorizar** | Reorganiza el código sin cambiar lo que hace |
| **Documentar** | Añade comentarios y documentación |
| **Revisar cambios** | Revisa lo que llevas sin confirmar en Git (también archivos nuevos); un clic lleva a la línea |
| **Tarea completa** | Manda un trabajo largo al servidor: ves el progreso, puedes cancelarlo y descargas el resultado (zip) |

**Clic derecho en el editor → DevFactory**: Preguntar, Explicar, Proponer un cambio, Generar tests, Corregir,
Refactorizar, Documentar, Revisar mis cambios, Tarea completa y Añadir al contexto. «Explicar», «Generar
tests», «Documentar» y «Revisar mis cambios» se lanzan directamente. En el explorador de archivos:
**Añadir al contexto**.

**Contexto**: el archivo activo (con la selección, si hay) más los archivos que añadas. Los archivos que
pueden tener secretos (`.env*`, `*secret*`, claves, certificados, `appsettings.<entorno>.json`) no se
envían sin confirmarlo. Límites: 60 archivos y 380.000 caracteres.

### Propuestas de cambios

1. El agente devuelve los archivos que crear, modificar o borrar, con las líneas añadidas y quitadas.
2. **Diff** abre el editor de diferencias de VS Code: el archivo tal como está ahora frente a la propuesta.
3. **Aplicar** escribe el cambio en el editor (Ctrl+Z lo deshace; queda sin guardar salvo que actives
   `devfactory.saveAfterApply`). Los borrados usan las operaciones de archivo de VS Code.
4. Si el archivo cambió desde la propuesta, avisa antes de sustituirlo. Los archivos sensibles (CI,
   `.vscode/`, configuración, dependencias, secretos) piden confirmación.
5. **Refinar**: escribe otra instrucción y la propuesta se rehace sobre la anterior (hasta 10 rondas),
   siempre comparada con el archivo original.
6. **Revisar la propuesta** pide al agente una revisión del diff antes de aplicarlo.
7. Se respetan los saltos de línea de cada archivo. Nunca se escribe fuera del repositorio, en `.git` ni a
   través de enlaces.

## Instalar

```powershell
cd clients/vscode
npm install
npm run package          # crea devfactory.vsix
code --install-extension devfactory.vsix --force
```

## Conectar

1. Ajustes → **DevFactory: Server Url** → `https://devfactory.lan` (o `http://localhost:8080` para un
   servidor en el mismo PC; `http://` no se acepta para otras máquinas).
2. Panel de DevFactory → **Conectar**.
3. Si el servidor usa el login de Foundry (modo `user` o `mixed`): **Iniciar sesión en Foundry**. Se abre
   el navegador, entras con tu cuenta y vuelves a VS Code. La sesión se renueva sola.
4. Servidor en modo `service` (pruebas): **DevFactory: Guardar el token de la API** en la paleta de comandos
   (se guarda cifrado), o la variable de entorno `DEVFACTORY_API_TOKEN`.

Ajustes: `devfactory.serverUrl`, `devfactory.demoMode`, `devfactory.language` (idioma del panel),
`devfactory.rememberSignIn`, `devfactory.languages` (traducciones de la documentación de las tareas
completas) y `devfactory.saveAfterApply`.

## Desarrollo

```powershell
npm install
npm test                                  # compila y ejecuta los tests del núcleo
# Contra un servidor real (basta el modelo simulado):
$env:DEVFACTORY_TEST_SERVER = "http://127.0.0.1:8766"; $env:DEVFACTORY_TEST_TOKEN = "<token>"; npm test
```

Para depurar: abre `clients/vscode` en VS Code y pulsa F5 (Extension Development Host).

| Carpeta | Contenido |
|---|---|
| `src/core/` | Sin dependencias de VS Code: cliente del servidor, cliente de demo, idiomas, login de Foundry (PKCE), sesión, reglas de rutas, diff, propuestas |
| `l10n/`, `package.nls*.json` | Traducciones al español del panel y de los menús |
| `src/` | Extensión: controlador del panel, comandos, operaciones sobre el editor |
| `media/` | El panel (HTML sin recursos externos, con política de seguridad de contenido) |
| `src/test/` | Tests del núcleo, del modo demo, de las traducciones y prueba de punta a punta contra un servidor |

## Limitaciones

- En VS Code remoto (SSH, WSL, contenedores) el inicio de sesión de Foundry no funciona: la dirección de
  vuelta (`127.0.0.1`) estaría en la máquina remota.
- No se ha probado contra un Foundry real: el inicio de sesión depende de que la aplicación de Foundry
  acepte la dirección de vuelta `http://127.0.0.1:51789/callback` y el alcance `offline_access`.
