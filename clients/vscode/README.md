# DevFactory para VS Code

Los agentes de DevFactory dentro de VS Code. La extensión habla con el **servidor local de DevFactory** y
este usa los modelos de **Palantir Foundry** con el usuario de cada desarrollador. En el PC no hay ningún
secreto de Foundry: solo la sesión de cada persona, guardada cifrada en el almacén seguro del sistema.

**Manual de usuario:** `docs/manual.es.md` (español) y `docs/manual.en.md` (English).

Hace lo mismo que la extensión de Visual Studio (`clients/visualstudio`) y usa la misma API. Además:

- El panel es un **chat**: el historial arriba y la caja de mensaje abajo. Enter envía; Mayús+Enter, salto
  de línea. Las respuestas aparecen **a medida que se escriben** (si el servidor lo admite).
- **Varias conversaciones** con nombre (el primer mensaje, o el que le pongas), guardadas por espacio de
  trabajo: la barra de arriba del panel las lista (abrir, renombrar, borrar), ⌕ **busca** en todas y ⇩ las
  **exporta a Markdown**.
- **Tú eliges**: revisar cada cambio o **aceptarlo todo** automáticamente (interruptor «Cambios: Revisar uno
  a uno / Aceptar todo» encima de la caja de mensaje, el comando **DevFactory: Cambiar entre revisar cada
  cambio y aceptarlo todo** o el ajuste `devfactory.proposalMode`).
- Al revisar, los **cambios propuestos se ven dentro del archivo**, con el fondo de toda la línea en su color
  y una marca en el margen: verde **+** las líneas añadidas, rojo **−** las que se quitan (siguen ahí,
  tachadas, hasta que te quedes con el cambio) y amarillo **~** las que cambian. Para quedarte con un cambio
  o no:
  - encima de cada uno, **Quedármelo** y **Descartar** (o Alt+Y y Alt+N con el cursor en él);
  - al pasar el ratón por las líneas de color, los mismos dos botones (y, si cambian, cómo eran antes);
  - en la barra de arriba del editor, **✓ Quedarme con todo**, **Descartar todo** y las flechas para ir de
    un cambio a otro.
- **Varios archivos a la vez**: el botón **+** abre un buscador con los archivos abiertos y los del
  espacio de trabajo (Espacio marca varios); también clic derecho en una pestaña o en el explorador, y
  **DevFactory: Añadir los archivos abiertos al contexto**.
- **Bombilla en los errores**: sobre un error o aviso, **DevFactory: corregir «…»** selecciona sus líneas y
  pide la corrección; **DevFactory: explicar «…»** pregunta qué pasa.
- **Más contexto sin pedirlo**: con cada mensaje van los errores y avisos que VS Code marca en esos archivos,
  la salida del **último comando que falló en el terminal** (una vez; se ve como un chip que puedes quitar) y
  los **archivos relacionados** (los que usa el código cerca del cursor: Ir a la definición e imports, hasta 4).
- **Atajos en el archivo**: Alt+Y acepta el bloque del cursor, Alt+N lo rechaza, Alt+] y Alt+[ pasan al
  siguiente o al anterior.
- **Comprobar tras aplicar**: lanza los tests o la compilación del proyecto (se deducen: `npm test`,
  `dotnet test`, `pytest`, `go test`, `cargo test`, Maven, Gradle; o el ajuste `devfactory.checkCommand`).
  Si falla, **Corrígelo** manda la salida al asistente. Con `devfactory.checkAfterApply` se lanza sola.
- **Deshacer una ronda** entera desde el historial: los archivos vuelven a como estaban antes de ella.
- **Mensaje de commit y descripción de PR**: el botón ✨ de Control de código fuente escribe el mensaje de
  los cambios preparados (o de todos) en la caja de commit; **Escribir la descripción de la pull request**
  la redacta para la rama actual frente a su base, en un documento nuevo. Sin menciones a herramientas ni
  líneas Co-Authored-By.
- Un pato como icono (sin color, del color del tema; «duck» de Material Design Icons, Apache 2.0, ver
  `ThirdPartyNotices.md`), un **modo demo** que funciona sin servidor ni
  Palantir, e **inglés y español**.

## Modo demo (sin servidor ni Palantir)

Para probar la extensión sin nada más: ajuste **DevFactory: Demo Mode**, el botón **Probar el modo demo**
del panel cuando no hay conexión, o el comando **DevFactory: Activar o desactivar el modo demo** (también en
el icono del matraz de la cabecera del panel). Nada sale del PC.

| Modo | En la demo |
|---|---|
| Preguntar | Responde siempre lo mismo: explica que es una demo y qué se puede probar |
| Editar, Tests, Corregir, Refactorizar, Documentar | Propone un comentario `DevFactory demo: …` en el archivo abierto, encima de la selección si la hay, con la sintaxis de comentario del lenguaje (`//`, `#`, `--`, `<!-- -->`, `/* */`…). Aparece en el archivo como una línea verde y se acepta o rechaza como un cambio real. Al refinar, el comentario se sustituye, no se duplica. Los JSON no admiten comentarios: no se propone nada |
| Revisar cambios | Un hallazgo de ejemplo en tu primer cambio sin confirmar (necesita un repositorio de Git) |
| Tarea completa | Progreso simulado en unos segundos y un zip con un `README.txt` de ejemplo |

## Idiomas

Inglés y español. El panel y los mensajes siguen el idioma de VS Code, o el que fijes en **DevFactory:
Language** (`auto`, `en`, `es`). Los menús, los comandos y los ajustes siguen siempre el idioma de VS Code
(`package.nls.json` y `package.nls.es.json`). Los textos están en inglés en el código y su traducción en
`l10n/bundle.l10n.es.json`; un test comprueba que todos están traducidos. Los mensajes de error que manda
el servidor llegan en inglés.

## Qué hace

Un panel **DevFactory** en la barra lateral (icono del pato) con ocho modos:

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
**Añadir al contexto** (admite varios seleccionados). En la pestaña de un archivo: **Añadir al contexto**.

**Contexto**: el archivo activo (con la selección, si hay) más los archivos que añadas. Los archivos que
pueden tener secretos (`.env*`, `*secret*`, claves, certificados, `appsettings.<entorno>.json`) no se
envían sin confirmarlo. Límites: 60 archivos y 380.000 caracteres.
Se añaden escribiendo **@** en la caja (archivos y símbolos), arrastrándolos a la caja (con Mayús) o con
el botón **+**. Un medidor bajo la caja dice cuánto se enviará (caracteres y tokens aproximados) y se
pone amarillo y rojo al acercarse al límite.

**En el editor (Ctrl+I)**: abre un cuadro bajo las líneas seleccionadas para preguntar (la respuesta sale
ahí) o pedir un cambio (sale en el archivo, en colores). Si Copilot usa Ctrl+I, está en clic derecho →
DevFactory → Preguntar aquí.

**Accesibilidad**: los colores están medidos en los 19 temas de VS Code y nunca son la única pista (+/−/~
en el margen, tachado); con lector de pantalla se anuncia cada cambio al moverte (Alt+] / Alt+[) y al
decidir (Alt+Y / Alt+N); el panel funciona con teclado, en alto contraste y sin animaciones si se pide.

### Propuestas de cambios

1. El agente devuelve los archivos que crear, modificar o borrar, con las líneas añadidas y quitadas.
2. **Revisar uno a uno** (por defecto, `devfactory.proposalMode` = `review`): la propuesta se escribe en el
   editor, sin guardar, marcada por bloques en verde, rojo y amarillo, con Quedármelo y Descartar encima de cada
   uno. Descartar deja esas líneas como estaban; quedarte con un borrado quita las líneas rojas. Si escribes en
   el archivo mientras tanto, los bloques siguen a sus líneas (un bloque que editas se da por decidido).
   Cuando no quedan bloques, el archivo es el punto de partida de la siguiente ronda. Un archivo nuevo que
   rechazas se borra. Los archivos sensibles no se muestran solos: **Ver en el archivo** pide confirmación.
3. **Aceptar todo** (`auto`): los cambios se escriben en los archivos en cuanto llegan, sin bloques (Ctrl+Z
   los deshace en cada archivo; quedan sin guardar salvo `devfactory.saveAfterApply`). Los archivos
   sensibles siguen pidiendo confirmación y los borrados de archivos se quedan en el panel para que decidas.
   Con `diff` solo se listan, para revisar el diff y aplicar a mano.
4. **Diff** abre el editor de diferencias de VS Code: el archivo tal como está ahora frente a la propuesta.
5. **Aplicar** (cuando no se muestra en el archivo) escribe el cambio entero en el editor (Ctrl+Z lo
   deshace; queda sin guardar salvo que actives `devfactory.saveAfterApply`). Los borrados de archivos usan
   las operaciones de archivo de VS Code. Si el archivo cambió desde la propuesta, avisa antes. Los archivos
   sensibles (CI, `.vscode/`, configuración, dependencias, secretos) piden confirmación.
   Los colores se pueden cambiar en `workbench.colorCustomizations` (`devfactory.addedLineBackground`…).
6. **Refinar**: escribe otra instrucción y la propuesta se rehace sobre la anterior (hasta 10 rondas),
   siempre comparada con el archivo original.
7. **Revisar la propuesta** pide al agente una revisión del diff antes de aplicarlo.
8. Se respetan los saltos de línea de cada archivo. Nunca se escribe fuera del repositorio, en `.git` ni a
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

Ajustes: `devfactory.serverUrl`, `devfactory.demoMode`, `devfactory.proposalMode`, `devfactory.language` (idioma del panel),
`devfactory.rememberSignIn`, `devfactory.languages` (traducciones de la documentación de las tareas
completas), `devfactory.saveAfterApply`, `devfactory.sendProblems`, `devfactory.includeRelatedFiles`,
`devfactory.checkCommand` y `devfactory.checkAfterApply`.

Las respuestas en directo necesitan un servidor que anuncie `ask_stream` en `/v1/info` (ruta
`POST /v1/assist/ask/stream`); con uno anterior, la respuesta llega entera como antes.

## Desarrollo

```powershell
npm install
npm test                                  # compila y ejecuta los tests del núcleo
# Contra un servidor real (basta el modelo simulado):
$env:DEVFACTORY_TEST_SERVER = "http://127.0.0.1:8766"; $env:DEVFACTORY_TEST_TOKEN = "<token>"; npm test
npm run test:vscode                       # dentro del VS Code instalado (abre una ventana unos segundos)
```

`test:vscode` usa un perfil y un espacio de trabajo temporales y el modo demo: comprueba los bloques en el
archivo, Quedármelo y Descartar, Aceptar todo, el historial y los archivos abiertos, la bombilla, los atajos,
deshacer una ronda, las conversaciones, la respuesta en directo, la comprobación y el mensaje de commit. No arranca mientras VS Code instala una
actualización.

Para depurar: abre `clients/vscode` en VS Code y pulsa F5 (Extension Development Host).

| Carpeta | Contenido |
|---|---|
| `src/core/` | Sin dependencias de VS Code: cliente del servidor, cliente de demo, idiomas, login de Foundry (PKCE), sesión, reglas de rutas, diff, propuestas, conversaciones, comprobación, contexto extra, textos de commit y PR |
| `l10n/`, `package.nls*.json` | Traducciones al español del panel y de los menús |
| `src/` | Extensión: `controller.ts` (el panel y sus acciones) apoyado en `connection.ts` (servidor e inicio de sesión), `contextFiles.ts` (qué se envía, @ y tamaño), `conversations.ts`, `rounds.ts` (deshacer rondas), `projectCheck.ts`, `gitWriter.ts` (commit y PR), `jobs.ts` (tareas completas), `inlinePreview.ts` (cambios en el archivo), `inlineChat.ts` (Ctrl+I) y `host.ts` (lo común) |
| `media/` | El panel (HTML sin recursos externos, con política de seguridad de contenido) |
| `src/test/` | Tests del núcleo, del modo demo, de las traducciones, de los bloques y del historial, y prueba de punta a punta contra un servidor |
| `src/itest/` | Prueba dentro de VS Code (`npm run test:vscode`) |

## Limitaciones

- En VS Code remoto (SSH, WSL, contenedores) el inicio de sesión de Foundry no funciona: la dirección de
  vuelta (`127.0.0.1`) estaría en la máquina remota.
- La salida del terminal necesita su integración con la shell (VS Code 1.93 o posterior, activa por defecto);
  sin ella, ese chip no aparece.
- Deshacer una ronda solo es posible mientras VS Code sigue abierto (las copias se guardan en memoria).
- Si guardas el archivo con bloques sin decidir, se guardan tal cual (también las líneas rojas): decide
  antes de guardar.
- No se ha probado contra un Foundry real: el inicio de sesión depende de que la aplicación de Foundry
  acepte la dirección de vuelta `http://127.0.0.1:51789/callback` y el alcance `offline_access`.
