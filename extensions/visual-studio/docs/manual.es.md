# Manual de usuario de DevFactory para Visual Studio

*Versión 2.1 · [English version](manual.en.md)*

DevFactory es un asistente de programación dentro de Visual Studio. Le preguntas por tu código o le pides un
cambio, y él te propone las modificaciones **dentro del propio archivo**, en colores, para que te quedes con
lo que quieras y descartes el resto. Por detrás usa el **servidor local de DevFactory** de tu equipo, que a
su vez usa modelos propios, servidos con **vLLM**, o los de **Palantir Foundry** con tu propio usuario. En tu PC no se
guarda ninguna clave de los modelos.

## Índice

1. [Instalar](#1-instalar)
2. [Primeros pasos](#2-primeros-pasos)
3. [El panel](#3-el-panel)
4. [Los modos](#4-los-modos)
5. [Qué se envía con tu mensaje](#5-qué-se-envía-con-tu-mensaje)
6. [Revisar los cambios propuestos](#6-revisar-los-cambios-propuestos)
7. [Aceptarlo todo o solo ver el diff](#7-aceptarlo-todo-o-solo-ver-el-diff)
8. [Refinar una propuesta y deshacer una ronda](#8-refinar-una-propuesta-y-deshacer-una-ronda)
9. [Corregir errores con la bombilla](#9-corregir-errores-con-la-bombilla)
10. [Preguntar desde el editor (Alt+I)](#10-preguntar-desde-el-editor-alti)
11. [Comprobar el proyecto (tests o compilación)](#11-comprobar-el-proyecto-tests-o-compilación)
12. [Conversaciones: historial, búsqueda y exportación](#12-conversaciones-historial-búsqueda-y-exportación)
13. [Mensajes de commit y descripciones de pull request](#13-mensajes-de-commit-y-descripciones-de-pull-request)
14. [Tareas completas en el servidor](#14-tareas-completas-en-el-servidor)
15. [Modo demo](#15-modo-demo)
16. [Atajos de teclado](#16-atajos-de-teclado)
17. [Ajustes](#17-ajustes)
18. [Accesibilidad y temas](#18-accesibilidad-y-temas)
19. [Seguridad y privacidad](#19-seguridad-y-privacidad)
20. [Problemas frecuentes](#20-problemas-frecuentes)

---

## 1. Instalar

Necesitas Visual Studio 2022 **17.9 o posterior** en Windows (cualquier edición), y Git para los mensajes de
commit y las revisiones.

1. Consigue el archivo `devfactory-visual-studio.vsix`. Te lo pasa tu equipo, o lo generas (más abajo).
2. Cierra Visual Studio.
3. Haz doble clic en el archivo y sigue el instalador.
4. Abre Visual Studio. En el menú **Extensiones** aparece **DevFactory**, y ahí **Abrir el panel**. También en
   **Ver → Otras ventanas**. Acopla el panel donde quieras, como cualquier otra ventana.

**Actualizar:** los mismos pasos con el archivo nuevo. **Desinstalar:** **Extensiones → Administrar
extensiones → DevFactory → Desinstalar**.

### Generar el instalador

Necesitas Visual Studio y el SDK de .NET 8. Desde la carpeta raíz del repositorio, en PowerShell:

```powershell
.\dev.ps1 build visual-studio
```

El archivo queda en `dist\devfactory-visual-studio.vsix`.

## 2. Primeros pasos

### Conectar con el servidor

1. En **Extensiones → DevFactory → Opciones…**, pon en **Dirección del servidor** la que te haya dado tu
   equipo, por ejemplo `https://devfactory.lan`. Para un servidor en tu mismo PC vale
   `http://localhost:8080`; para otras máquinas solo se acepta `https://`.
2. En el panel, pulsa **Conectar**.
3. Si el servidor usa el inicio de sesión de Foundry, pulsa **Iniciar sesión en Foundry**. Se abre el
   navegador; entras con tu cuenta y vuelves a Visual Studio. La sesión se renueva sola y se guarda cifrada
   para tu usuario de Windows (puedes desactivarlo en las opciones).
4. Si el servidor usa modelos propios (vLLM), pulsa **Guardar el token de la API…** y pega el token que te dé tu
   equipo. Solo se hace una vez. También está en **Extensiones → DevFactory → Guardar el token de la API**.

Arriba del panel verás un punto verde con tu nombre, o con el del modelo si es propio, cuando todo esté listo.

### Sin servidor: el modo demo

Si todavía no tienes servidor, pulsa **Probar el modo demo**. Todo funciona igual, pero las respuestas y
los cambios son ejemplos (ver [Modo demo](#15-modo-demo)).

### Tu primer cambio

1. Abre un archivo de código.
2. Escribe abajo, en la caja de mensaje, por ejemplo: *«Añade validación de que b no sea cero»*.
3. Elige el modo **Editar** en el desplegable y pulsa Enter.
4. El cambio aparece en el archivo en colores. Pulsa **Quedármelo** o **Descartar** junto a cada cambio.

## 3. El panel

El panel es un chat:

- **Arriba**: el estado de la conexión (o «Modo demo») y la barra de la conversación: su nombre (clic para
  ver las demás), ⌕ buscar, ⇩ exportar y **+** nueva conversación.
- **En medio**: el historial. Tus mensajes van a la derecha, en azul y con «Tú»; las respuestas, a la
  izquierda, en un recuadro con el patito y «DevFactory». Las
  respuestas aparecen **a medida que se escriben** (con un servidor que lo admite) y puedes pararlas con
  **Parar**.
- **Abajo**: la caja de mensaje.
  - **Enter** envía; **Mayús+Enter** hace un salto de línea.
  - Encima del texto, los **chips de contexto**: los archivos que van con tu mensaje (ver
    [sección 5](#5-qué-se-envía-con-tu-mensaje)).
  - Debajo, el desplegable de **modo** y el botón de enviar (■ para cancelar mientras trabaja).
  - En los modos que cambian código, el interruptor **Cambios: Revisar uno a uno / Aceptar todo**.

El menú **Extensiones → DevFactory** tiene además: Conectar con el servidor, Ejecutar la comprobación del
proyecto, Escribir el mensaje de commit, Escribir la descripción de la pull request, Opciones… y Borrar todas
las conversaciones.

## 4. Los modos

| Modo | Para qué sirve | ¿Cambia archivos? |
|---|---|---|
| **Preguntar** | Preguntar sobre tu código: qué hace, por qué falla, cómo usar algo | No |
| **Editar** | Pedir cualquier cambio descrito con tus palabras | Propone |
| **Tests** | Generar pruebas del código seleccionado (la descripción es opcional) | Propone |
| **Corregir** | Describir un error o pegar el mensaje de error para que lo arregle | Propone |
| **Refactorizar** | Reorganizar el código sin cambiar lo que hace | Propone |
| **Documentar** | Añadir comentarios y documentación | Propone |
| **Revisar cambios** | Revisar lo que llevas sin confirmar en Git; cada hallazgo lleva a su línea | No |
| **Tarea completa** | Un trabajo largo que se ejecuta en el servidor (ver [sección 14](#14-tareas-completas-en-el-servidor)) | En el servidor |

También desde el editor: **clic derecho → DevFactory** tiene Preguntar sobre este código, Explicar este
código, Proponer un cambio, Generar tests, Corregir un error, Refactorizar, Documentar, Revisar mis
cambios, Tarea completa y las opciones de contexto. *Explicar*, *Generar tests*, *Documentar* y *Revisar
mis cambios* se lanzan directamente, sin escribir nada.

**Consejo:** selecciona las líneas que te interesan antes de enviar. La selección se envía marcada y el
asistente se centra en ella.

## 5. Qué se envía con tu mensaje

Con cada mensaje (salvo en *Revisar cambios* y *Tarea completa*) se envía:

- **El archivo abierto**, con la selección si la hay. Su chip (◉) se puede pulsar para dejarlo fuera (○).
  Si cambias de archivo, el siguiente mensaje trata del nuevo. Lo que dejaste sin decidir en el anterior
  sigue ahí. Un archivo añadido de otro repositorio sale tachado y no se envía.
- **Los archivos que añadas**:
  - el botón **+** abre un buscador con los archivos abiertos y los del proyecto (Espacio marca varios);
  - clic derecho en una pestaña o en el **Explorador de soluciones** → **DevFactory: añadir al contexto**
    (admite varios);
  - **Extensiones → DevFactory → Añadir los archivos abiertos al contexto** añade todas las pestañas;
  - la ✕ de cada chip lo quita.
- **Archivos relacionados** (chip «archivos relacionados»): hasta 4 archivos que usa el código cerca del
  cursor, encontrados por las definiciones (C# y Visual Basic) y por los `import` (Python, JavaScript y
  TypeScript). Pulsa el chip para no enviarlos, o desactívalo siempre en las opciones.
- **Los errores y avisos** de esos archivos que hay en la **Lista de errores**. Se desactiva en las opciones.
- **La última compilación que falló**: si compilas en Visual Studio y falla, aparece un chip rojo «falló:
  Compilación». Su salida va con tu siguiente mensaje (una sola vez). Pulsa el chip para no enviarla. Una
  compilación correcta lo quita.

Tu mensaje en el chat muestra qué archivos se enviaron. Límites: 60 archivos y 380.000 caracteres.

### Añadir archivos escribiendo @ o arrastrándolos

- Escribe **@** en la caja de mensaje seguido de parte del nombre (`@Calc`): aparece una lista con los
  archivos del proyecto y, a partir de dos letras, también clases y funciones. Muévete con ↑ ↓ y elige
  con **Enter** o **Tab** (Esc la cierra). El archivo se añade al contexto y en el texto queda `@Calc.cs`.
- **Arrastra** archivos desde el Explorador de Windows y suéltalos sobre el panel. Las carpetas y lo que no
  es un archivo de texto se ignoran. Desde el Explorador de soluciones, usa el clic derecho.

### Cuánto se envía

Bajo la caja de mensaje hay un medidor con el tamaño de lo que se enviará: caracteres, unos **tokens**
aproximados (un token son unos 4 caracteres) y el límite de 380.000 caracteres.

- **Gris/azul**: sin problema.
- **Amarillo** (más del 60 %): te acercas al límite; las respuestas pueden tardar más.
- **Rojo** (más del 100 %): no cabe. Quita algún archivo con su ✕ antes de enviar.

Los archivos relacionados se buscan al enviar y solo se añaden si caben, por eso no cuentan en el medidor.

## 6. Revisar los cambios propuestos

Con el interruptor en **Revisar uno a uno** (lo normal), la propuesta se escribe en el editor, **sin
guardar**, y cada cambio se marca:

| Color | Marca en el margen | Significa |
|---|---|---|
| Fondo **verde** | **+** | Líneas que se añaden |
| Fondo **rojo**, texto tachado | **−** | Líneas que se quitan (siguen ahí hasta que decidas) |
| Fondo **amarillo** | **~** | Líneas que cambian. Al final de la primera se ve «antes: …» |

En la barra de desplazamiento de la derecha también hay marcas de color, para ver de un vistazo dónde hay
cambios en archivos largos.

### Quedarte con un cambio o no

Tienes varias formas; usa la que te resulte más cómoda:

- **Encima de cada cambio**: **✓ Quedármelo** o **✕ Descartar**, junto a lo que es (p. ej. «+2 línea(s)
  añadida(s)»). Si el cambio está en la primera línea del archivo, los botones salen debajo.
- **Con el teclado**, con el cursor en el cambio: **Alt+Y** para quedártelo y **Alt+N** para descartarlo.
  **Alt+]** y **Alt+[** saltan al cambio siguiente o anterior.
- **Todo el archivo a la vez**: junto al primer cambio, **Quedarme con todo**, **Descartar todo** y las
  flechas ↑ ↓ para ir de un cambio a otro.
- **Al pasar el ratón** por unas líneas cambiadas se ve cómo eran antes.
- **Desde el panel**: en cada archivo de la propuesta, **Ir**, **✓** (todo el archivo) y **✕**; y para
  toda la propuesta, **Quedarme con todo (N)** y **Descartar todo**.

Qué pasa al decidir:

- **Quedármelo** deja el cambio en el archivo. En un cambio rojo, quita esas líneas.
- **Descartar** deja esas líneas como estaban.
- Un **archivo nuevo** que descartas se borra (va a la Papelera de reciclaje). En proyectos con el formato
  antiguo (no SDK), añade tú al proyecto los archivos nuevos: **Agregar → Elemento existente**.
- Si escribes en el archivo mientras tanto, los cambios siguen a sus líneas; un cambio que editas a mano se
  da por decidido.
- Cuando ya no quedan cambios, lo que haya en el archivo es el punto de partida de la siguiente ronda.

Los archivos quedan **sin guardar**: guárdalos con Ctrl+S (o activa **Guardar después de aplicar**). Ctrl+Z
deshace como cualquier otra edición.

> **Importante:** si guardas un archivo con cambios sin decidir, se guarda tal cual, incluidas las líneas
> rojas. Decide antes de guardar.

### Archivos sensibles

Los archivos de CI, configuración, dependencias o los que pueden tener secretos no se abren
solos: el panel muestra **Ver en el archivo** y pide confirmación.

## 7. Aceptarlo todo o solo ver el diff

El interruptor **Cambios** encima de la caja de mensaje (o el ajuste **Cambios propuestos**) decide qué
pasa con cada propuesta:

- **Revisar uno a uno** (`review`): lo descrito en la sección anterior.
- **Aceptar todo** (`auto`): los cambios se escriben directamente en los archivos al llegar, sin colores.
  Ctrl+Z los deshace en cada archivo. Los archivos sensibles siguen preguntando y los borrados de archivos
  se quedan en el panel para que decidas tú.
- **Solo el diff** (`diff`, solo desde los ajustes): la propuesta se lista en el panel; **Diff** abre el
  comparador de Visual Studio y **Aplicar** escribe el archivo entero.

**Extensiones → DevFactory → Cambiar entre revisar cada cambio y aceptarlo todo** cambia entre los dos primeros.

## 8. Refinar una propuesta y deshacer una ronda

- **Refinar**: mientras haya cambios sin decidir, escribe otra instrucción (*«usa una excepción en vez de
  devolver -1»*) y la propuesta se rehace sobre la anterior. Hasta 10 rondas.
- **Revisar la propuesta**: pide al asistente que revise el diff antes de quedarte con él.
- **Deshacer esta ronda**: en el historial, bajo una propuesta de la que te quedaste con algo, el enlace
  **Deshacer esta ronda** devuelve **todos** los archivos que tocó a como estaban antes de ella (los
  archivos que creó se borran). Pide confirmación. Solo está disponible mientras Visual Studio siga abierto.

## 9. Corregir errores con la bombilla

Cuando Visual Studio subraya un error o un aviso, la **bombilla** (Ctrl+.) ofrece:

- **DevFactory: corregir «…»**: selecciona las líneas del error y pide la corrección en modo *Corregir*.
- **DevFactory: explicar «…»**: pregunta qué significa el error y cómo arreglarlo, sin cambiar nada.

## 10. Preguntar desde el editor (Alt+I)

Sin ir al panel: selecciona unas líneas (o deja el cursor en una) y pulsa **Alt+I**, o clic derecho →
**DevFactory → Preguntar aquí, en el editor**. Se abre un cuadro bajo esas líneas:

- Escribe y pulsa **Preguntar** (Ctrl+Enter): la respuesta aparece en el propio cuadro, mientras se escribe.
- Escribe y pulsa **Proponer un cambio** (Enter): el cambio aparece en el archivo en colores, como desde el
  panel. Quédatelo con **Alt+Y** o descártalo con **Alt+N**; escribe otra vez en el cuadro para afinarlo.
- **Esc** o la **✕** cierran el cuadro. Al abrir otro en el mismo archivo se cierra el anterior.

Todo queda también en la conversación del panel.

## 11. Comprobar el proyecto (tests o compilación)

**Extensiones → DevFactory → Ejecutar la comprobación del proyecto**, o el botón **Comprobar
(…)** que aparece bajo una propuesta ya decidida:

1. Guarda los archivos que cambió la conversación.
2. Ejecuta el comando de comprobación del proyecto. Se deduce del repositorio: `npm test` (o `npm run
   build`), `dotnet test` / `dotnet build`, `python -m pytest`, `go test ./...`, `cargo test`, Maven o
   Gradle. Puedes fijarlo con el ajuste **Comando de comprobación**.
3. Muestra el resultado en el chat: **pasa** o **falla**, con la salida.
4. Si falla, **Corrígelo** manda la salida al asistente y te propone la corrección. **Volver a lanzar**
   repite la comprobación.

Con **Comprobar después de aplicar** activado, la comprobación se lanza sola cuando has decidido todos los
cambios de una ronda y te quedaste con alguno.

## 12. Conversaciones: historial, búsqueda y exportación

- Todo lo que hablas queda en el historial, guardado **por solución**, y sigue ahí al reiniciar.
- Puedes tener **varias conversaciones**. Cada una se llama como su primer mensaje.
  - **+** (o *Nueva conversación*) empieza otra; los cambios sin decidir de la actual vuelven a como
    estaban.
  - Clic en el nombre (o *Conversaciones…*) las lista: ábrelas, **renómbralas** o **bórralas** con sus
    botones.
- **⌕ Buscar** (o *Buscar en las conversaciones…*) busca en todas, sin importar mayúsculas ni acentos.
  Al elegir un resultado se abre esa conversación en ese mensaje.
- **⇩ Exportar** abre la conversación como un documento Markdown, para guardarla o pegarla donde quieras.
- **Borrar este chat**: el botón de la **papelera**, arriba en el panel. Retira también sus cambios sin decidir.
  El aviso que sale permite **Deshacer** el borrado, pero no vuelve a poner esos cambios.
- **Borrar todas las conversaciones** (menú **Extensiones → DevFactory** o al final de la lista) las elimina tras confirmar.

Solo la última ronda de la conversación actual tiene botones activos; las anteriores quedan como registro.

## 13. Mensajes de commit y descripciones de pull request

- **Mensaje de commit**: **Extensiones → DevFactory → Escribir el mensaje de commit**. Usa los cambios
  preparados (*staged*); si no hay, todos los cambios sin confirmar. El mensaje **se copia al portapapeles** y
  se abre **Cambios de GIT**: pégalo ahí, revísalo y confirma tú.
- **Descripción de la pull request**: *Escribir la descripción de la pull request* compara tu rama con su
  base (la rama por defecto de `origin`, o `main`/`master`) y abre la descripción en un documento nuevo:
  título, resumen, cambios y cómo probarlo.

Ninguno de los dos añade menciones a herramientas ni líneas `Co-Authored-By`. Revisa siempre el texto antes
de usarlo.

## 14. Tareas completas en el servidor

El modo **Tarea completa** manda un trabajo largo al servidor (por ejemplo *«añade un endpoint de
exportación con sus tests y documentación»*). En el chat ves el progreso; puedes **Cancelar la tarea** y,
al terminar, **Descargar el resultado** (un zip). **Mis tareas** lista las tuyas. El ajuste
**Idiomas de la documentación** indica a qué idiomas se traduce la documentación que genera.

## 15. Modo demo

Sirve para probar la extensión sin servidor ni modelo. Se activa con **Probar el modo demo** en el panel,
con **Extensiones → DevFactory → Activar o desactivar el modo demo** o en las opciones.

En modo demo:

- *Preguntar* responde siempre lo mismo (una explicación del modo demo), escrita poco a poco.
- Los modos que cambian código añaden un comentario en el archivo abierto, encima de la selección.
- *Revisar cambios* da un hallazgo de ejemplo; *Tarea completa* simula el progreso y da un zip pequeño.
- El mensaje de commit y la descripción de PR se escriben a partir del diff, sin modelo.

Para salir: **Salir del modo demo** arriba del panel.

## 16. Atajos de teclado

| Atajo | Acción | Cuándo |
|---|---|---|
| Enter | Enviar el mensaje | En la caja de mensaje |
| Mayús+Enter | Salto de línea | En la caja de mensaje |
| Alt+Y | Quedarme con el cambio del cursor | Con cambios propuestos en el archivo |
| Alt+N | Descartar el cambio del cursor | Con cambios propuestos en el archivo |
| Alt+] | Ir al siguiente cambio | Con cambios propuestos en el archivo |
| Alt+[ | Ir al cambio anterior | Con cambios propuestos en el archivo |
| Alt+I | Preguntar o pedir un cambio aquí, en el editor | En un archivo |
| @ | Añadir un archivo o símbolo al contexto | En la caja de mensaje |
| Ctrl+. | Bombilla: DevFactory corregir / explicar | Sobre un error o aviso |

En los teclados donde los corchetes necesitan AltGr, asigna otro atajo a los comandos de ir al cambio
siguiente o anterior. Todos los comandos se pueden asignar en **Herramientas → Opciones → Entorno →
Teclado**, buscando «DevFactory».

## 17. Ajustes

En **Herramientas → Opciones → DevFactory**, o **Extensiones → DevFactory → Opciones…**

| Ajuste | Por defecto | Qué hace |
|---|---|---|
| **Dirección del servidor** | `http://localhost:8080` | Dirección del servidor de DevFactory |
| **Modo demo** | No | Modo demo, sin servidor ni modelo |
| **Recordar el inicio de sesión** | Sí | Recordar la sesión de Foundry entre reinicios (cifrada) |
| **Idiomas de la documentación** | `en` | Idiomas de la documentación de las tareas completas |
| **Cambios propuestos** | `review` | `review` (revisar en el archivo), `auto` (aceptar todo) o `diff` (solo listar) |
| **Guardar después de aplicar** | No | Guardar los archivos al quedarte con un cambio |
| **Enviar la lista de errores** | Sí | Enviar los errores y avisos de los archivos |
| **Incluir archivos relacionados** | Sí | Enviar los archivos relacionados (hasta 4) |
| **Comando de comprobación** | *(vacío)* | Comando de comprobación; vacío = se deduce |
| **Comprobar después de aplicar** | No | Comprobar solo al terminar una ronda |
| **Idioma** | `auto` | Idioma del panel y los menús: `auto`, `en` o `es` |

Dónde se guarda cada cosa:

| Qué | Dónde |
|---|---|
| Los ajustes | `%APPDATA%\DevFactory\settings.json` |
| Las conversaciones, por solución | `%LOCALAPPDATA%\DevFactory\history` |
| Tu sesión de Foundry, cifrada para tu usuario de Windows | `%LOCALAPPDATA%\DevFactory` |

**Colores:** en **Herramientas → Opciones → Entorno → Fuentes y colores**, los elementos **DevFactory: added
lines** (añadidas), **DevFactory: removed lines** (quitadas) y **DevFactory: changed lines** (cambiadas). El
primer plano es el de la barra y las marcas; el fondo, el de las líneas.

## 18. Accesibilidad y temas

El panel, los diálogos y el cuadro del editor usan los colores del tema de Visual Studio y cambian con él. En
los cambios propuestos el color **nunca es la única pista**: cada uno lleva su marca en el margen (**+**, **−**,
**~**), las líneas que se quitan van **tachadas** y junto a cada cambio se dice qué es («~1 línea(s)
cambiada(s)»). Si en tu tema los colores se ven demasiado fuertes o flojos, cámbialos (ver
[Ajustes](#17-ajustes)).

**Lector de pantalla.** Los colores y el texto «antes: …» no se leen en voz alta. **Alt+]** y **Alt+[**
escriben en la barra de estado a qué cambio vas y qué es, y **Alt+Y** y **Alt+N** lo que se ha hecho y cuántos
quedan. En el panel, los interruptores dicen si están activados, la lista de @ se maneja con el teclado y los
mensajes de estado se anuncian.

**Alto contraste y menos movimiento.** En alto contraste el panel usa bordes en vez de fondos suaves. Si en
Windows están desactivadas las animaciones, el panel no anima nada.

**Probado hasta ahora** en Visual Studio 2022 17.13 con el tema oscuro.

## 19. Seguridad y privacidad

- En tu PC **no hay ninguna clave de los modelos**: solo tu sesión de Foundry o el token de la API, cifrados para tu usuario de Windows.
- Lo que envías va a **tu servidor de DevFactory** y de ahí al modelo: el vuestro en vLLM o el de Foundry. No se envía nada a otros
  servicios.
- Los archivos que pueden tener secretos (`.env*`, `*secret*`, claves, certificados,
  `appsettings.<entorno>.json`) **no se envían sin tu confirmación**.
- Los cambios en archivos sensibles (CI, configuración, dependencias) piden confirmación antes
  de escribirse, también en *Aceptar todo*.
- Nunca se escribe fuera del repositorio, dentro de `.git` ni a través de enlaces simbólicos.
- Con un servidor que no sea de este mismo PC, solo se acepta `https://`.

## 20. Problemas frecuentes

**«No conectado» o «No se puede llegar al servidor».** Revisa la **Dirección del servidor**, que el servidor esté
en marcha y que uses `https://` si no está en tu PC. Pulsa **Conectar** de nuevo.

**«El token de la API falta o no es correcto».** Pulsa **Guardar el token de la API…** y pega el que te dé tu
equipo. Si ya lo habías puesto, lo habrán cambiado en el servidor.

**«The request does not fit in the model's context».** Quita archivos del contexto o selecciona solo el fragmento
que importa: los modelos propios suelen admitir menos texto.

**Me pide iniciar sesión otra vez.** La sesión de Foundry caducó o se revocó. Pulsa **Iniciar sesión en
Foundry**.

**No veo los colores.** Comprueba que el interruptor está en **Revisar uno a uno** y que el archivo no es
sensible (entonces pulsa **Ver en el archivo** en el panel). Si los colores son flojos para tu tema,
cámbialos (ver [Accesibilidad y temas](#18-accesibilidad-y-temas)).

**Las respuestas no aparecen poco a poco.** Tu servidor es anterior y no lo admite; la respuesta llega
entera al final. Pide que lo actualicen.

**El panel dice que necesita WebView2.** Es el componente de Microsoft Edge que dibuja el panel; Windows 11 lo
trae. Instálalo desde [la página de WebView2](https://developer.microsoft.com/microsoft-edge/webview2) y vuelve a abrir el panel.

**«No hay tests ni compilación que lanzar».** Pon el comando en **Comando de comprobación**.

**Alt+I o Alt+Y no hacen nada.** Otra extensión puede usar esos atajos. Usa los botones o el clic derecho, o
asígnales otra combinación en **Opciones → Entorno → Teclado**.

**Guardé con cambios sin decidir.** Se guardaron también las líneas rojas. Usa Ctrl+Z o **Deshacer esta
ronda** desde el historial.

---

*El icono del patito es «duck» de [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). Ver `ThirdPartyNotices.md`.*
