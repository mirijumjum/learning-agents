# Manual de usuario de Patogramer para VS Code

*Versión 0.10.0 · [English version](manual.en.md)*

Patogramer es un asistente de programación dentro de VS Code. Le preguntas por tu código o le pides un
cambio, y él te propone las modificaciones **dentro del propio archivo**, en colores, para que te quedes con
lo que quieras y descartes el resto. Por detrás usa el **servidor DevFactory** de tu empresa, que a su vez
usa los modelos de **Palantir** o uno propio. Inicias sesión con tu correo de empresa; las credenciales de los
modelos se quedan en el servidor.

## Índice

1. [Instalar](#1-instalar)
2. [Primeros pasos](#2-primeros-pasos)
3. [El panel](#3-el-panel)
4. [Los modos](#4-los-modos)
5. [Qué se envía con tu mensaje](#5-qué-se-envía-con-tu-mensaje)
6. [Revisar los cambios propuestos](#6-revisar-los-cambios-propuestos)
7. [Human in the loop, Auto o solo el diff](#7-human-in-the-loop-auto-o-solo-el-diff)
8. [Refinar una propuesta y deshacer una ronda](#8-refinar-una-propuesta-y-deshacer-una-ronda)
9. [Corregir errores con la bombilla](#9-corregir-errores-con-la-bombilla)
10. [Preguntar desde el editor (Ctrl+I)](#10-preguntar-desde-el-editor-ctrli)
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

Necesitas VS Code 1.90 o posterior.

1. Consigue el archivo `devfactory-vscode.vsix`. Te lo pasa tu equipo, o lo generas (más abajo).
2. En VS Code: vista **Extensiones** → menú **…** → **Instalar desde VSIX…** y elige el archivo.
   También desde un terminal:

   ```powershell
   code --install-extension devfactory-vscode.vsix --force
   ```

3. Recarga la ventana (**Developer: Reload Window**) si VS Code lo pide.

En la barra de actividad (a la izquierda) aparece el **patito** de Patogramer. Al pulsarlo se abre el panel
**Asistente**.

### Generar el instalador

Necesitas Node.js 20 o posterior. Desde la carpeta raíz del repositorio, en PowerShell:

```powershell
.\dev.ps1 setup vscode
```

```powershell
.\dev.ps1 build vscode
```

```powershell
.\dev.ps1 install
```

El fichero queda en `dist\devfactory-vscode.vsix`, y la última orden lo instala.

## 2. Primeros pasos

### Conectar con el servidor

1. Abre los ajustes (Ctrl+,) y busca `devfactory.serverUrl`. Pon la dirección que te haya dado tu
   equipo, por ejemplo `https://devfactory.lan`. Para un servidor en tu mismo PC vale
   `http://localhost:8080`; para otras máquinas solo se acepta `https://`.
2. En el panel, pulsa **Conectar**.
3. Pulsa **Iniciar sesión con tu cuenta de empresa**. Se abre el navegador; entras con tu correo de empresa y vuelves a VS Code. La sesión se renueva sola y se guarda cifrada en el
   almacén seguro del sistema (puedes desactivarlo con `devfactory.rememberSignIn`).
4. Si el servidor no tiene inicio de sesión de empresa (pruebas), usa el comando **Patogramer: Guardar el token de la API**.

Arriba del panel verás un punto verde con tu nombre cuando todo esté listo.

### Sin servidor: el modo demo

Si todavía no tienes servidor, pulsa **Probar el modo demo**. Todo funciona igual, pero las respuestas y
los cambios son ejemplos (ver [Modo demo](#15-modo-demo)).

### Tu primer cambio

En un chat nuevo, los botones **Explícame este archivo**, **Genera tests** y **Revisa mis cambios** empiezan
con un clic. Para pedir tu propio cambio:

1. Abre un archivo de código.
2. Escribe abajo, en la caja de mensaje, por ejemplo: *«Añade validación de que b no sea cero»*.
3. Elige el modo **Editar** en el desplegable y pulsa Enter.
4. El cambio aparece en el archivo en colores. Pulsa **Quedármelo** o **Descartar** encima de cada cambio.

## 3. El panel

El panel es un chat:

- **Arriba**: el estado de la conexión (o «Modo demo») y la barra de la conversación: su nombre (clic para
  ver las demás), ⌕ buscar, ⇩ exportar y **+** nueva conversación.
- **En medio**: el historial. Tus mensajes van a la derecha, con «Tú» y **un color por modo** (azul para
  Preguntar, verde para Editar, rojo para Corregir…); el **clip** de debajo enseña los archivos enviados. Las respuestas, a la
  izquierda, en un recuadro con el patito y «Patogramer». Las
  respuestas aparecen **a medida que se escriben** (con un servidor que lo admite) y puedes pararlas con
  **Parar**.
- **Abajo**: la caja de mensaje.
  - **Enter** envía; **Mayús+Enter** hace un salto de línea.
  - Encima del texto, los **chips de contexto**: los archivos que van con tu mensaje (ver
    [sección 5](#5-qué-se-envía-con-tu-mensaje)).
  - Debajo, el desplegable de **modo** y el botón de enviar (■ para cancelar mientras trabaja).
  - En los modos que cambian código, al lado del modo: **HITL · Human in the loop** o **Auto** (ver
    [sección 7](#7-human-in-the-loop-auto-o-solo-el-diff)).

El menú **…** de la cabecera del panel tiene además: Exportar la conversación, Conectar con el servidor,
Comprobar el proyecto, Escribir el mensaje de commit, Escribir la descripción de la pull request y Borrar
todas las conversaciones.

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

También desde el editor: **clic derecho → Patogramer** tiene Preguntar sobre este código, Explicar este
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
  - clic derecho en una pestaña o en el explorador → **Añadir al contexto** (admite varios);
  - **Patogramer: Añadir los archivos abiertos al contexto** añade todas las pestañas;
  - la ✕ de cada chip lo quita.
- **Archivos relacionados** (chip «archivos relacionados»): hasta 4 archivos que usa el código cerca del
  cursor, encontrados con *Ir a la definición* y con los `import`. Pulsa el chip para no enviarlos, o
  desactívalo siempre con `devfactory.includeRelatedFiles`.
- **Los errores y avisos** que VS Code marca en esos archivos (panel Problemas). Se desactiva con
  `devfactory.sendProblems`.
- **El último comando que falló en el terminal**: si ejecutas por ejemplo `npm test` y falla, aparece un
  chip rojo «falló: npm test». Su salida va con tu siguiente mensaje (una sola vez). Pulsa el chip para no
  enviarla. Necesita la integración del terminal con la shell (activa por defecto en VS Code 1.93+).
- **Lo hablado antes en el mismo chat**, para que puedas seguir con «¿y por qué?»: los últimos mensajes, hasta
  unos 10.000 caracteres. Para otro tema, empieza una **conversación nueva** (**+**).

Bajo cada respuesta a una pregunta, **Hazlo en el archivo** la convierte en un cambio propuesto, en el
archivo por el que preguntaste. Si un mensaje falla o lo cancelas, **Reintentar** lo vuelve a enviar sin
reescribirlo; el **lápiz** bajo cualquier mensaje tuyo lo devuelve a la caja para editarlo.

El **clip** bajo tu mensaje en el chat muestra qué archivos se enviaron: pulsa uno para abrirlo. Los archivos
que nombran las respuestas (`src/Calc.cs:12`) también son enlaces y se abren en esa línea. Límites: 60 archivos y 380.000 caracteres.

### Añadir archivos escribiendo @ o arrastrándolos

- Escribe **@** en la caja de mensaje seguido de parte del nombre (`@Calc`): aparece una lista con los
  archivos del proyecto y, a partir de dos letras, también clases y funciones. Muévete con ↑ ↓ y elige
  con **Enter** o **Tab** (Esc la cierra). El archivo se añade al contexto y en el texto queda `@Calc.cs`.
- **Arrastra** archivos desde el explorador, desde una pestaña o desde el Explorador de Windows y
  suéltalos sobre la caja de mensaje. VS Code pide mantener pulsada **Mayús** al soltar en un panel; si no
  ocurre nada, vuelve a intentarlo con Mayús. Las carpetas y lo que no es un archivo de texto se ignoran.

### Cuánto se envía

Bajo la caja de mensaje hay un medidor con el tamaño de lo que se enviará: caracteres, unos **tokens**
aproximados (un token son unos 4 caracteres) y el límite de 380.000 caracteres.

- **Gris/azul**: sin problema.
- **Amarillo** (más del 60 %): te acercas al límite; las respuestas pueden tardar más.
- **Rojo** (más del 100 %): no cabe. Quita algún archivo con su ✕ antes de enviar.

Los archivos relacionados se buscan al enviar y solo se añaden si caben, por eso no cuentan en el medidor.

## 6. Revisar los cambios propuestos

Con **HITL · Human in the loop** (lo normal), la propuesta se escribe en el editor, **sin
guardar**, y cada cambio se marca:

| Color | Marca en el margen | Significa |
|---|---|---|
| Fondo **verde** | **+** | Líneas que se añaden |
| Fondo **rojo**, texto tachado | **−** | Líneas que se quitan (siguen ahí hasta que decidas) |
| Fondo **amarillo** | **~** | Líneas que cambian. Las palabras exactas que cambian salen resaltadas y subrayadas, y al final de cada línea se ve «antes: …» |

En la barra de desplazamiento de la derecha también hay marcas de color, para ver de un vistazo dónde hay
cambios en archivos largos.

### Quedarte con un cambio o no

Tienes varias formas; usa la que te resulte más cómoda:

- **Encima de cada cambio**: **✓ Quedármelo** o **Descartar**, junto a lo que es (p. ej. «+2 línea(s)
  añadida(s)»).
- **Al pasar el ratón** por las líneas de color: los mismos dos botones y, si las líneas cambian, cómo eran
  antes.
- **Con el teclado**, con el cursor en el cambio: **Alt+Y** para quedártelo y **Alt+N** para descartarlo.
  **Alt+]** y **Alt+[** saltan al cambio siguiente o anterior.
- **Todo el archivo a la vez**: en la barra de arriba del editor, **✓** (Quedarme con todo) y **Descartar
  todo**, y las flechas ↑ ↓ para ir de un cambio a otro. También en la primera línea del archivo.
- **Desde el panel**: en cada archivo de la propuesta, **Ir**, **✓** (todo el archivo) y **✕**; y para
  toda la propuesta, **Quedarme con todo (N)** y **Descartar todo**.

Qué pasa al decidir:

- **Quedármelo** deja el cambio en el archivo. En un cambio rojo, quita esas líneas.
- **Descartar** deja esas líneas como estaban.
- Un **archivo nuevo** que descartas se borra.
- Si escribes en el archivo mientras tanto, los cambios siguen a sus líneas; un cambio que editas a mano se
  da por decidido.
- Cuando ya no quedan cambios, lo que haya en el archivo es el punto de partida de la siguiente ronda.

Los archivos quedan **sin guardar**: guárdalos con Ctrl+S (o activa `devfactory.saveAfterApply`). Ctrl+Z
deshace como cualquier otra edición.

> **Guardar a medias:** con cambios sin decidir, Ctrl+S pregunta antes de escribir nada: **Quedármelo todo y
> guardar**, **Descartar todo y guardar**, o Cancelar para seguir revisando. Si guardas de otra forma (menú
> Archivo, Guardar todo), el archivo se escribe con líneas viejas y nuevas mezcladas; un aviso lo dice y
> ofrece las mismas dos salidas.

### Varios archivos

Al decidir el último cambio de un archivo se abre solo el siguiente archivo con cambios. En la primera línea
del archivo, **Siguiente archivo** te lleva en cualquier momento y dice cuántos llevas («1 de 3 archivos
decididos»).

### Archivos sensibles

Los archivos de CI (como `.github/workflows/tests.yml`), `.vscode/`, configuración, dependencias o los que
pueden tener secretos muestran sus cambios en el archivo como cualquier otro, con un **aviso** en la primera
línea y la etiqueta **sensible** en el panel. **Quedarme con todo**, en el panel, pide confirmar cada uno.

Si tienes activado el autoguardado de VS Code (`files.autoSave`), mostrar el cambio lo escribiría en el disco
antes de que decidas. En ese caso se abre el **diff**, y el panel dice por qué.

## 7. Human in the loop, Auto o solo el diff

En los modos que cambian código, la lista a la derecha del modo (o el ajuste `devfactory.proposalMode`)
decide qué pasa con cada propuesta:

- **HITL · Human in the loop** (`review`): tú decides cada cambio, como se describe en la sección anterior.
- **Auto** (`auto`): los cambios se escriben directamente en los archivos al llegar, sin colores. Ctrl+Z los
  deshace en cada archivo. Los archivos sensibles nunca se aceptan por ti: te esperan en el archivo, en
  colores. Los borrados de archivos se quedan en el panel para que decidas tú.
- **Solo el diff** (`diff`, solo desde los ajustes): la propuesta se lista en el panel; **Diff** abre el
  comparador de VS Code y **Aplicar** escribe el archivo entero.

El comando **Patogramer: Cambiar entre Human in the loop (HITL) y Auto** cambia entre los dos primeros.

## 8. Refinar una propuesta y deshacer una ronda

- **Refinar**: mientras haya cambios sin decidir, escribe otra instrucción (*«usa una excepción en vez de
  devolver -1»*) y la propuesta se rehace sobre la anterior. Hasta 10 rondas.
- **Revisar la propuesta**: pide al asistente que revise el diff antes de quedarte con él.
- **Deshacer esta ronda**: en el historial, bajo una propuesta de la que te quedaste con algo, el enlace
  **Deshacer esta ronda** devuelve **todos** los archivos que tocó a como estaban antes de ella (los
  archivos que creó se borran). Pide confirmación. Solo está disponible mientras VS Code siga abierto.

## 9. Corregir errores con la bombilla

Cuando VS Code subraya un error o un aviso, la **bombilla** (Ctrl+.) ofrece:

- **Patogramer: corregir «…»**: selecciona las líneas del error y pide la corrección en modo *Corregir*.
- **Patogramer: explicar «…»**: pregunta qué significa el error y cómo arreglarlo, sin cambiar nada.

## 10. Preguntar desde el editor (Ctrl+I)

Sin ir al panel: selecciona unas líneas (o deja el cursor en una) y pulsa **Ctrl+I**, o clic derecho →
**Patogramer → Preguntar aquí, en el editor**. Se abre un cuadro bajo esas líneas:

- Escribe y pulsa **Preguntar**: la respuesta aparece en el propio cuadro, mientras se escribe.
- Escribe y pulsa **Proponer un cambio**: el cambio aparece en el archivo en colores, como desde el panel.
  Quédatelo con **Alt+Y** o descártalo con **Alt+N**; escribe otra vez en el cuadro para afinarlo.
- La **✕** de la cabecera cierra el cuadro. Al abrir otro en el mismo archivo se cierra el anterior.

Todo queda también en la conversación del panel. Si tienes GitHub Copilot instalado, Ctrl+I es suyo:
usa el clic derecho o asigna otro atajo a **Patogramer: Preguntar aquí, en el editor**.

## 11. Comprobar el proyecto (tests o compilación)

**Patogramer: Comprobar el proyecto** (menú … del panel o paleta de comandos), o el botón **Comprobar
(…)** que aparece bajo una propuesta ya decidida:

1. Guarda los archivos que cambió la conversación.
2. Ejecuta el comando de comprobación del proyecto. Se deduce del repositorio: `npm test` (o `npm run
   build`), `dotnet test` / `dotnet build`, `python -m pytest`, `go test ./...`, `cargo test`, Maven o
   Gradle. Puedes fijarlo con el ajuste `devfactory.checkCommand`.
3. Muestra el resultado en el chat: **pasa** o **falla**, con la salida.
4. Si falla, **Corrígelo** manda la salida al asistente y te propone la corrección. **Volver a lanzar**
   repite la comprobación.

Con `devfactory.checkAfterApply` activado, la comprobación se lanza sola cuando has decidido todos los
cambios de una ronda y te quedaste con alguno.

## 12. Conversaciones: historial, búsqueda y exportación

- Todo lo que hablas queda en el historial, guardado **por espacio de trabajo**, y sigue ahí al reiniciar.
- Puedes tener **varias conversaciones**. Cada una se llama como su primer mensaje.
  - **+** (o *Nueva conversación*) empieza otra; los cambios sin decidir de la actual vuelven a como
    estaban.
  - Clic en el nombre (o *Conversaciones…*) las lista: ábrelas, **renómbralas** (lápiz) o **bórralas**
    (papelera).
- **⌕ Buscar** (o *Buscar en las conversaciones…*) busca en todas, sin importar mayúsculas ni acentos.
  Al elegir un resultado se abre esa conversación en ese mensaje.
- **⇩ Exportar** abre la conversación como un documento Markdown, para guardarla o pegarla donde quieras.
- **Borrar este chat**: el botón de la **papelera**, arriba en el panel. Retira también sus cambios sin decidir.
  El aviso que sale permite **Deshacer** el borrado, pero no vuelve a poner esos cambios.
- **Borrar todas las conversaciones** (menú … o al final de la lista) las elimina tras confirmar.

Solo la última ronda de la conversación actual tiene botones activos; las anteriores quedan como registro.

## 13. Mensajes de commit y descripciones de pull request

- **Mensaje de commit**: en la vista **Control de código fuente**, el botón ✨ (o *Escribir el mensaje de
  commit*). Usa los cambios preparados (*staged*); si no hay, todos los cambios sin confirmar. El mensaje
  se escribe en la caja de commit para que lo revises y confirmes tú. Si no se encuentra el repositorio,
  se copia al portapapeles.
- **Descripción de la pull request**: *Escribir la descripción de la pull request* compara tu rama con su
  base (la rama por defecto de `origin`, o `main`/`master`) y abre la descripción en un documento nuevo:
  título, resumen, cambios y cómo probarlo.

Ninguno de los dos añade menciones a herramientas ni líneas `Co-Authored-By`. Revisa siempre el texto antes
de usarlo.

## 14. Tareas completas en el servidor

El modo **Tarea completa** manda un trabajo largo al servidor (por ejemplo *«añade un endpoint de
exportación con sus tests y documentación»*). En el chat ves el progreso; puedes **Cancelar la tarea** y,
al terminar, **Descargar el resultado** (un zip). **Mis tareas** lista las tuyas. El ajuste
`devfactory.languages` indica a qué idiomas se traduce la documentación que genera.

## 15. Modo demo

Sirve para probar la extensión sin servidor ni modelo. Se activa con **Probar el modo demo** en el panel,
con el comando **Patogramer: Activar o desactivar el modo demo** o con `devfactory.demoMode`.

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
| Ctrl+S | Decidir los cambios y guardar | Con cambios propuestos en el archivo |
| Alt+] | Ir al siguiente cambio | Con cambios propuestos en el archivo |
| Alt+[ | Ir al cambio anterior | Con cambios propuestos en el archivo |
| Ctrl+I | Preguntar o pedir un cambio aquí, en el editor | En un archivo (si Copilot no lo usa) |
| @ | Añadir un archivo o símbolo al contexto | En la caja de mensaje |
| Ctrl+. | Bombilla: Patogramer corregir / explicar | Sobre un error o aviso |

Puedes cambiarlos en **Archivo → Preferencias → Métodos abreviados de teclado** buscando «Patogramer».

## 17. Ajustes

| Ajuste | Por defecto | Qué hace |
|---|---|---|
| `devfactory.serverUrl` | `http://localhost:8080` | Dirección del servidor de DevFactory |
| `devfactory.demoMode` | `false` | Modo demo, sin servidor ni modelo |
| `devfactory.proposalMode` | `review` | `review` (revisar en el archivo), `auto` (escribir al momento) o `diff` (solo listar) |
| `devfactory.language` | `auto` | Idioma del panel: `auto`, `en` o `es` |
| `devfactory.rememberSignIn` | `true` | Recordar la sesión entre reinicios (cifrada) |
| `devfactory.saveAfterApply` | `false` | Guardar los archivos al quedarte con un cambio |
| `devfactory.sendProblems` | `true` | Enviar los errores y avisos de los archivos |
| `devfactory.includeRelatedFiles` | `true` | Enviar los archivos relacionados (hasta 4) |
| `devfactory.checkCommand` | *(vacío)* | Comando de comprobación; vacío = se deduce |
| `devfactory.checkAfterApply` | `false` | Comprobar solo al terminar una ronda |
| `devfactory.languages` | `en` | Idiomas de la documentación de las tareas completas |

**Colores:** se cambian en `workbench.colorCustomizations` con `devfactory.addedLineBackground`,
`devfactory.deletedLineBackground` y `devfactory.modifiedLineBackground` (fondos),
`devfactory.modifiedTextBackground` (las palabras que cambian dentro de una línea), y
`devfactory.addedLineMarker`, `devfactory.deletedLineMarker` y `devfactory.modifiedLineMarker` (barra
izquierda y marcas). Por ejemplo:

```json
"workbench.colorCustomizations": {
  "devfactory.addedLineBackground": "#2ea04370"
}
```

## 18. Accesibilidad y temas

**Temas.** Los colores se han medido en los 19 temas que trae VS Code (Dark Modern, Light Modern, Alto
contraste oscuro y claro, Monokai, Solarized, Abyss, Kimbie, Quiet Light, Red, Tomorrow Night Blue…) y se
han comprobado con capturas reales:

- el color de cada línea se distingue siempre del fondo del editor;
- el texto sobre el color mantiene un contraste de 4,5:1 o más en todos los temas salvo Abyss y Solarized
  Dark, cuyo propio texto ya tiene poco contraste (5,6:1 y 4,7:1 sin colores); ahí baja a unos 3,5:1;
- el color **nunca es la única pista**: cada cambio lleva su marca en el margen (**+**, **−**, **~**), las
  líneas que se quitan van **tachadas** y encima de cada cambio se dice qué es («~1 línea(s) cambiada(s)»).

Si en tu tema se ven demasiado fuertes o flojos, cámbialos solo para ese tema:

```json
"workbench.colorCustomizations": {
  "[Abyss]": { "devfactory.modifiedLineBackground": "#d2992228" }
}
```

**Lector de pantalla.** Los colores y el texto «antes: …» no se leen en voz alta, así que:

- **Alt+]** y **Alt+[** dicen a qué cambio vas y qué es: «Cambio 2 de 4. ~1 línea(s) cambiada(s): ahora
  `int Sides = 4;`; antes `int Sides = 3;`. Alt+Y te lo quedas, Alt+N lo descartas».
- **Alt+Y** y **Alt+N** confirman lo hecho y cuántos cambios quedan.
- Estos avisos salen en la barra de estado, y además como notificación (que el lector lee) cuando VS Code
  está en modo lector de pantalla (`editor.accessibilitySupport` en `on`; VS Code lo propone al detectar
  uno).
- En el panel, los interruptores dicen si están activados, la lista de @ se maneja con el teclado y el
  medidor de tamaño y los mensajes de estado se anuncian.

**Alto contraste y menos movimiento.** En los temas de alto contraste el panel usa bordes en vez de
fondos suaves, y marca con un contorno lo que está activado. Si en Windows tienes activado *Mostrar
animaciones* en desactivado (o *reducir movimiento* en tu sistema), el panel no anima nada.

## 19. Seguridad y privacidad

- En tu PC **no hay credenciales de los modelos**: solo tu sesión, cifrada en el almacén seguro del sistema.
- Lo que envías va a **tu servidor de DevFactory** y de ahí a su modelo (el de Palantir o uno local). No se envía nada a otros
  servicios.
- Los archivos que pueden tener secretos (`.env*`, `*secret*`, claves, certificados,
  `appsettings.<entorno>.json`) **no se envían sin tu confirmación**.
- Los cambios en archivos sensibles (CI, configuración, dependencias, `.vscode/`) nunca se aceptan por ti,
  tampoco en *Auto*.
- Nunca se escribe fuera del repositorio, dentro de `.git` ni a través de enlaces simbólicos.
- Con un servidor que no sea de este mismo PC, solo se acepta `https://`.

## 20. Problemas frecuentes

**«No conectado» o «No se puede llegar al servidor».** Revisa `devfactory.serverUrl`, que el servidor esté
en marcha y que uses `https://` si no está en tu PC. Pulsa **Conectar** de nuevo.

**Me pide iniciar sesión otra vez.** La sesión caducó o se revocó. Pulsa **Iniciar sesión con tu cuenta de
empresa**. En VS Code remoto (SSH, WSL, contenedores) el inicio de sesión no funciona, porque la dirección
de vuelta estaría en la máquina remota.

**No veo los colores.** Comprueba que al lado del modo está elegido **HITL · Human in the loop**. Con el
autoguardado activado, los archivos sensibles se abren como diff (el panel lo dice). Si los colores son flojos para tu tema,
cámbialos (ver [Accesibilidad y temas](#18-accesibilidad-y-temas)).

**Las respuestas no aparecen poco a poco.** Tu servidor es anterior y no lo admite; la respuesta llega
entera al final. Pide que lo actualicen.

**No aparece el chip del terminal.** Necesita la integración del terminal con la shell (VS Code 1.93+,
activa por defecto en PowerShell, bash y zsh). Abre un terminal nuevo tras instalar la extensión.

**«No hay tests ni compilación que lanzar».** Pon el comando en `devfactory.checkCommand`.

**Ctrl+I abre Copilot y no Patogramer.** Copilot lo usa cuando está instalado. Usa clic derecho →
Patogramer → Preguntar aquí, o asígnale otro atajo.

**Al arrastrar un archivo no pasa nada.** Mantén pulsada Mayús al soltarlo sobre la caja de mensaje.

**Guardé con cambios sin decidir.** En el aviso que sale, elige **Quedármelo todo y guardar** o **Descartar
todo y guardar**. Si ya lo cerraste, decide los cambios y vuelve a guardar.

---

*El icono del patito es «duck» de [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). Ver `ThirdPartyNotices.md`.*
