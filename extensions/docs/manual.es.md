# Manual de usuario de Patogramer

*VS Code 0.21.0 · Visual Studio 3.8.0 · [English version](manual.en.md)*

Patogramer es un asistente de programación dentro de VS Code y de Visual Studio. Le preguntas por tu código o le pides un
cambio, y él te propone las modificaciones **dentro del propio archivo**, en colores, para que te quedes con
lo que quieras y descartes el resto. Por detrás usa el **servidor Patolink** de tu empresa, que a su vez
usa los modelos de **Palantir** o uno propio. Inicias sesión con tu correo de empresa; las credenciales de los
modelos se quedan en el servidor.

## Índice

1. [Instalar](#1-instalar)
2. [Primeros pasos](#2-primeros-pasos)
3. [El panel](#3-el-panel)
4. [Los modos](#4-los-modos)
5. [Qué se envía con tu mensaje](#5-qué-se-envía-con-tu-mensaje)
6. [Revisar los cambios propuestos](#6-revisar-los-cambios-propuestos)
7. [Decidir tú o aplicar al momento](#7-decidir-tú-o-aplicar-al-momento)
8. [Refinar una propuesta y deshacer una ronda](#8-refinar-una-propuesta-y-deshacer-una-ronda)
9. [Corregir errores con la bombilla](#9-corregir-errores-con-la-bombilla)
10. [Preguntar desde el editor (Ctrl+I o Alt+I)](#10-preguntar-desde-el-editor-ctrli-o-alti)
11. [Comprobar el proyecto (tests o compilación)](#11-comprobar-el-proyecto-tests-o-compilación)
12. [Conversaciones: historial, búsqueda y exportación](#12-conversaciones-historial-búsqueda-y-exportación)
13. [Mensajes de commit y descripciones de pull request](#13-mensajes-de-commit-y-descripciones-de-pull-request)
14. [Modo demo](#14-modo-demo)
15. [Atajos de teclado](#15-atajos-de-teclado)
16. [Ajustes](#16-ajustes)
17. [Accesibilidad y temas](#17-accesibilidad-y-temas)
18. [Seguridad y privacidad](#18-seguridad-y-privacidad)
19. [Problemas frecuentes](#19-problemas-frecuentes)

---

## 1. Instalar

### En VS Code

Necesitas VS Code 1.90 o posterior.

1. Consigue el archivo `patogramer-vscode.vsix`. Te lo pasa tu equipo, o lo generas (más abajo).
2. En VS Code: vista **Extensiones** → menú **…** → **Instalar desde VSIX…** y elige el archivo.
   También desde un terminal:

   ```powershell
   code --install-extension patogramer-vscode.vsix --force
   ```

3. Recarga la ventana (**Developer: Reload Window**) si VS Code lo pide.

En la barra de actividad (a la izquierda) aparece el **patito** de Patogramer. Al pulsarlo se abre el panel
**Asistente**.

### En Visual Studio

Necesitas Visual Studio 2022 **17.9 o posterior** en Windows (cualquier edición), y Git para los mensajes de
commit y las revisiones.

1. Consigue el archivo `patogramer-visual-studio.vsix`. Te lo pasa tu equipo, o lo generas (más abajo).
2. Cierra Visual Studio.
3. Haz doble clic en el archivo y sigue el instalador.
4. Abre Visual Studio. En el menú **Extensiones** aparece **Patogramer**, y ahí **Abrir el panel**. También en
   **Ver → Otras ventanas**. Acopla el panel donde quieras, como cualquier otra ventana.

**Actualizar:** los mismos pasos con el archivo nuevo. **Desinstalar:** **Extensiones → Administrar
extensiones → Patogramer → Desinstalar**.

### Si vienes de la versión llamada DevFactory

El servidor se llama ahora **Patolink**, y las extensiones tienen otro identificador: el editor las ve como distintas.

**En VS Code:**

1. Con la antigua aún instalada, **exporta las conversaciones** que quieras guardar: no pasan a la nueva.
2. Desinstala la antigua (`devfactory-local.devfactory`) e instala esta. Con las dos a la vez, todo sale repetido.
3. Inicia sesión otra vez.

Tus ajustes de usuario `devfactory.*` se copian solos a `patogramer.*` la primera vez. Los que haya en el `.vscode/settings.json` de un
repositorio, los colores y los atajos de teclado propios hay que cambiarlos a mano.

**En Visual Studio:** desinstala la antigua antes de instalar esta. Tus ajustes, tus conversaciones y tu sesión se conservan; los
atajos de teclado propios hay que ponerlos otra vez.

### Generar el instalador

Desde la carpeta raíz del repositorio, en PowerShell. El de VS Code necesita Node.js 20 o posterior:

```powershell
.\dev.ps1 setup vscode
```

```powershell
.\dev.ps1 build vscode
```

```powershell
.\dev.ps1 install
```

El archivo queda en `dist\patogramer-vscode.vsix`, y la última orden lo instala. El de Visual Studio necesita Visual Studio y el SDK de
.NET 8, y queda en `dist\patogramer-visual-studio.vsix`:

```powershell
.\dev.ps1 build visual-studio
```

## 2. Primeros pasos

### Dónde están los comandos y los ajustes

Este manual vale para los dos editores, que tienen el mismo panel. Lo que solo tiene uno de ellos lo dice. Los comandos y los ajustes van por su nombre:

| | VS Code | Visual Studio |
|---|---|---|
| Comandos | La paleta de comandos (Ctrl+Mayús+P), como **Patogramer: …** | El menú **Extensiones → Patogramer** |
| Ajustes | Ctrl+, y busca «Patogramer» | **Herramientas → Opciones → Patogramer**, o **Extensiones → Patogramer → Opciones…** |

El nombre de cada ajuste es aquí el de Visual Studio. La tabla de [Ajustes](#16-ajustes) tiene al lado el de VS Code. El botón **⋯** del
panel tiene en los dos los comandos habituales.

### Conectar con el servidor

1. Abre los ajustes y busca **Dirección del servidor** (`patogramer.serverUrl` en VS Code). Pon la que te haya dado tu
   equipo, por ejemplo `https://patolink.lan`. Para un servidor en tu mismo PC vale
   `http://localhost:8080`; para otras máquinas solo se acepta `https://`.
2. En el panel, pulsa **Conectar**.
3. Pulsa **Iniciar sesión con tu cuenta de empresa**. Se abre el navegador; entras con tu correo de empresa y vuelves al
   editor. La sesión se renueva sola y se guarda cifrada: en el almacén seguro del sistema en VS Code, y para tu usuario de
   Windows en Visual Studio. **Recordar el inicio de sesión** lo desactiva.
4. Si el servidor no tiene inicio de sesión de empresa (pruebas), pulsa **Guardar el token de la API…** arriba en
   el panel y pega el que te dé tu equipo. También es un comando.

Cuando todo esté listo, arriba del panel verás un punto verde con quién eres y qué modelos responden: **Palantir**, **Modelo local** o
**Servidor en modo demo**.

### Qué significa cada color

Es siempre el mismo, y va con un dibujo y una palabra: **verde**, está bien o terminado; **amarillo**, te necesita; **rojo**, ha fallado o se borra;
**azul**, está en marcha o es un cambio normal; y **gris**, aún no ha empezado o lo has descartado. En **Agente**, las tareas van en tres grupos:
**Te necesitan**, **En marcha** y **Terminadas** (plegadas: pulsa para verlas).

El pato también lo dice: tranquilo, nadando mientras trabaja, y en rojo y con el ojo en cruz si algo va mal. En cada archivo cambiado,
un **+** es uno nuevo, un **lápiz** uno que cambia y una **papelera** uno que se borra.

### Cambiar el servidor o el modelo

**⋯ → Más… → Conexión y modelo**, en el panel, dice cómo está la conexión y deja cambiarla sin reiniciar nada:

- **Servidor de Patogramer**: su dirección. **Guardar y conectar** la usa desde ese momento.
- **El modelo**: la dirección del servidor de modelos (Ollama, vLLM, LM Studio…), **Buscar modelos** para ver cuáles tiene y **Usar este modelo**.
  Solo sale si el servidor de Patogramer está en tu propio ordenador y no tiene inicio de sesión ni token. En un servidor compartido, el modelo lo elige quien se encarga de él.

Si el punto del menú está amarillo y dice que el servidor de modelos no responde, Patogramer funciona pero el modelo no: arráncalo o cambia aquí su dirección.

### Comprobar la conexión

**¿Qué falla?**, en el panel, o el comando **Comprobar la conexión** mira paso a paso la dirección, el servidor, su
certificado, tu sesión y el modelo, y dice cómo arreglar lo primero que falla. Al final le pide al modelo una palabra, así que
gasta unos pocos tokens. Un modelo local quizá tenga que cargarse antes: espera hasta cinco minutos. **Copiar** prepara el resultado para enviárselo a quien lleva el servidor.

### Sin servidor: el modo demo

Si todavía no tienes servidor, pulsa **Probar el modo demo**. Todo funciona igual, pero las respuestas y
los cambios son ejemplos (ver [Modo demo](#14-modo-demo)).

### Tu primer cambio

La primera vez, el panel enseña **tres primeros pasos**: conectar, preguntar algo y aceptar un cambio. Cada uno lleva su botón y se
marca al hacerlo; desaparecen al terminar, o con **Saltar**.

En un chat nuevo, los botones **Explícame este archivo**, **Genera tests** y **Revisa mis cambios** empiezan
con un clic. Para pedir tu propio cambio:

1. Abre un archivo de código.
2. Escribe abajo, en la caja de mensaje, por ejemplo: *«Añade validación de que b no sea cero»*.
3. Elige **Editar**, debajo de la caja, y pulsa Enter.
4. El cambio aparece en el archivo en colores. Pulsa **Quedármelo** o **Descartar** encima de cada cambio.

## 3. El panel

El panel tiene dos pestañas: **Chat**, para preguntar y pedir cambios, y **Agente**, para encargar tareas enteras (ver
[La pestaña Agente](#la-pestaña-agente)). El número de la pestaña Agente dice cuántas tareas te necesitan.

En el chat:

- **Arriba**: un punto de color con el estado de la conexión (verde, el servidor responde; rojo, no hay conexión; amarillo, modo demo o falta iniciar sesión), el botón **⋯** y la barra de la conversación: su
  nombre (clic para ver las demás), la lupa para buscar y **+** nueva conversación. Si no estás conectado, ahí sale el botón que hace falta y
  **¿Qué falla?** (ver [Comprobar la conexión](#comprobar-la-conexión)).
- **En medio**: el historial. Tus mensajes van a la derecha, con «Tú» y **un color por modo** (azul para
  Preguntar, verde para Editar, rojo para Corregir…); el **clip** de debajo enseña los archivos enviados. Las respuestas, a la
  izquierda, en un recuadro con el patito y «Patogramer». Las
  respuestas aparecen **a medida que se escriben** (con un servidor que lo admite) y puedes pararlas con
  **Parar**.
- **Abajo**: la caja de mensaje.
  - **Enter** envía; **Mayús+Enter** hace un salto de línea.
  - **@** añade un archivo, una carpeta, tus cambios o los errores; **/** usa un [comando del equipo](#normas-y-comandos-del-equipo).
  - Encima del texto, **una línea** dice lo que va con tu mensaje: «2 archivos + proyecto · Yo decido». Púlsala para ver y cambiar
    los archivos (ver [sección 5](#5-qué-se-envía-con-tu-mensaje)), quién decide los cambios (ver
    [sección 7](#7-decidir-tú-o-aplicar-al-momento)) y el modelo. **+** añade archivos.
  - Los **botones rápidos** (Tests, Corregir, Refactorizar y Documentar) y **Agente**, que se lo pasa al agente. Los que no caben en la fila están detrás de los tres puntos.
  - Debajo, los **modos**, uno al lado del otro, y el botón de enviar (se vuelve rojo, para cancelar, mientras trabaja).
  - **Potente** o **Rápido**, al abrir esa línea, si tu servidor tiene dos modelos: el potente para trabajo difícil y el rápido
    para preguntas y cambios sencillos.

**Un chat nuevo** te ofrece lo que tienes a medias en el proyecto: corregir lo que ha fallado, resolver los conflictos, revisar tus cambios o
escribir el mensaje de commit. Si no hay nada, lo de siempre: explicar el archivo, generar tests o leer el repositorio.

**El botón ⋯** abre un menú con lo de cada día: revisar tus cambios, escribir el mensaje de commit, comprobar el proyecto (si tiene
con qué) y todos los ajustes. Arriba dice tu cuenta, el modelo y el servidor. En **Más…** está el resto, en cuatro grupos:

- **Proyecto**: escribir la descripción de la pull request, leer el repositorio entero y abrir las notas.
- **Equipo y servidor**: normas y comandos, gasto, resumen de la semana, cómo va el servidor y comprobar la conexión.
- **Conversaciones**: exportar la que está abierta o borrarlas todas.
- **Ajustes**: las sugerencias mientras escribes, olvidar los permisos del agente, el modo demo y cerrar sesión.

Todo está en el **⋯**, y también en los comandos. En Visual Studio, el menú **Extensiones → Patogramer** sirve sin abrir el panel.

Los **pulgares** (arriba y abajo) debajo de una respuesta dicen si ha servido; pulsa el mismo otra vez para quitarlo. Solo se cuenta el tipo de
tarea (Preguntar, Corregir, Agente…): ni tu nombre, ni tu pregunta, ni tu código. Los gestores ven qué tipos fallan más.

**Una respuesta mala se puede volver a pedir.** Con el pulgar hacia abajo en la última respuesta sale **¿Qué ha fallado?**: elige un
motivo (*No cambia nada*, *Tiene errores*…), cuéntalo con tus palabras si quieres, y pulsa **Reintentar**. Tu mensaje se envía otra
vez con ese motivo, y la respuesta nueva sustituye a la mala. Si la mala ya había cambiado archivos, antes te pregunta si deshacerlo. El
motivo va al modelo con tu mensaje, no a la cuenta de los gestores. Además, una respuesta con el pulgar hacia abajo deja de
enviarse con los mensajes siguientes, para que el modelo no la repita; si quitas el voto, vuelve a contar.

**Una versión nueva.** Cuando el servidor trae un Patogramer más nuevo que el tuyo, un aviso arriba dice qué hay de nuevo, con
**Descargar** si tu empresa ha dicho de dónde. **Ahora no** lo esconde hasta la versión siguiente.

## 4. Los modos

En el chat hay tres modos:

| Modo | Para qué sirve | ¿Cambia archivos? |
|---|---|---|
| **Preguntar** | Preguntar sobre tu código: qué hace, por qué falla, cómo usar algo | No |
| **Editar** | Pedir cualquier cambio descrito con tus palabras | Propone |
| **Revisar cambios** | Revisar lo que llevas sin confirmar en Git; cada hallazgo lleva a su línea y tiene un botón **Corregir** (y uno para todos) | No |

Y cuatro **botones rápidos**, para el archivo abierto o las líneas seleccionadas:

| Botón | Para qué sirve |
|---|---|
| **Tests** | Generar pruebas del código |
| **Corregir** | Arreglar un error. Descríbelo antes en la caja, o pega el mensaje de error |
| **Refactorizar** | Reorganizar el código sin cambiar lo que hace |
| **Documentar** | Añadir comentarios y documentación |

Proponen un cambio, igual que *Editar*. Si hay algo escrito en la caja, lo tienen en cuenta; lo siguiente que escribas
refina la propuesta.

También desde el editor: **clic derecho → Patogramer** tiene lo que más se usa: Preguntar aquí,
Explicar este código, Generar tests, Corregir un error, Darle una tarea al agente y Añadir al contexto (y Resolver los conflictos
de Git, si los hay). *Explicar* y *Generar tests* se lanzan directamente, sin escribir nada. Lo demás está en los comandos, en los botones de encima de las funciones y en el panel.

**Consejo:** selecciona las líneas que te interesan antes de enviar. La selección se envía marcada y el
asistente se centra en ella.

### La pestaña Agente

Aquí se encargan **tareas enteras**. Al abrirla sale la lista de tus tareas, primero las que te necesitan:

| Estado | Qué significa |
|---|---|
| **necesita tu respuesta** | Pide permiso, enseña su plan o tiene una duda |
| **cambios por decidir** | Ha terminado y te toca ver el resultado |
| **trabajando** | Está en ello |
| **en la cola** | Espera su turno |
| **a medias** | Se paró. Ábrela y pulsa **Continuar** |
| **ha fallado**, **terminada** | |

De cada tarea en marcha ves por qué paso va («Paso 3 de 4»), cuánto lleva y qué hace en ese momento. Si te pide permiso, **puedes
contestarle ahí mismo**: se ve el comando exacto. Pulsa una tarea para ver su plan, lo que ha hecho y los archivos cambiados.

**Al terminar** deja un resumen: qué ha cambiado y por qué, qué se ha comprobado (los tests, la prueba del arreglo y su propia
revisión) y qué deberías mirar tú. Lo comprobado lo dice la extensión, no el modelo.

**Si estás en otra ventana**, un aviso del sistema te dice que ha terminado o que te necesita. En Visual Studio, al pulsarlo se abre la tarea. **Avisos del sistema** lo apaga.

- **Empezar una**: escríbela abajo. Encima de la caja eliges cómo trabaja: si pide permiso, y cuánto se esfuerza:
  **Rápido**, **Equilibrado** o **A fondo** (se explica abajo).
- **Partir de una tarea ya preparada**: subir los tests de un archivo, actualizar una dependencia, arreglar los avisos, buscar un
  fallo… Se escribe en la caja para que completes lo que va entre [corchetes]; no se envía nada hasta que tú lo envíes.
- **Dejar varias**: escribe otra mientras trabaja y espera en la **cola**. Se hacen de una en una; con **Agente: tareas a la vez**,
  hasta cuatro a la vez. Si cierras el editor, las que esperaban no empiezan solas: pulsa **Empezar las que esperan**.
- **Pasarle lo del chat**: **Agente** le da lo que tengas escrito, o lo que habéis hablado, y el chat.

### Cómo trabaja el Agente

En el chat el modelo propone un cambio y ahí termina. El **Agente** trabaja en la tarea hasta acabarla: mira
el proyecto, hace un plan, cambia archivos, lanza los tests o la compilación y, si fallan, lo corrige y vuelve a probar.

Todo eso pasa en una **copia aparte** de tu proyecto, en la carpeta temporal de tu PC, sin historial de Git ni
conexión con el remoto. Tus archivos no se tocan hasta el final, cuando el resultado aparece en el chat como cualquier
propuesta, con sus colores. El mensaje dice si la comprobación **pasa, falla o no se ha lanzado**, según lo que vio la
extensión, no lo que diga el modelo.

Encima de la caja eliges cuánto te pregunta:

| | Pedir permiso (por defecto) | Sin preguntar |
|---|---|---|
| Leer y buscar en el proyecto | No pregunta | No pregunta |
| Cambiar un archivo de la copia | Enseña el cambio: **Permitir**, **Permitir todos los cambios de esta tarea** o **No** | Lo hace |
| Lanzar un comando o los tests | Enseña el comando exacto: **Permitir**, **Siempre en este proyecto** o **No** | Lo hace |
| Comandos peligrosos (publicar, `git push`, borrar fuera de la copia, descargar, administrador…) | Avisa, y pregunta todas las veces | Los rechaza |
| Usar una herramienta externa (MCP) | Avisa y enseña lo que se envía: **Permitir**, **Siempre en este proyecto** o **No** | Lo hace |
| Leer una página web | Enseña la dirección: **Permitir**, **Siempre este sitio, en este proyecto** o **No** | Solo los sitios que permitiste para siempre |
| Recordar algo del proyecto | Pregunta | Lo hace |
| El resultado final | Lo revisas en el archivo, en colores | Se escribe en tus archivos si la comprobación pasa. Si no hay ninguna que lo pruebe, decides tú |

Con **Sin preguntar**, los archivos sensibles, los borrados y lo que no pasa la comprobación te esperan igualmente. **Deshacer
esta ronda** lo quita todo. La primera vez que lo eliges, Patogramer te explica lo que supone.

**Ojo con los comandos.** Se ejecutan en tu PC, con tu usuario, y pueden hacer lo que tú puedes hacer. La copia protege
tus archivos de los errores, y la lista de comandos peligrosos ayuda, pero no es un muro. Usa *Sin preguntar* solo con
proyectos y modelos de confianza. Los comandos no reciben las variables de entorno que parecen contraseñas o tokens.

**Cuánto se esfuerza:**

| | Qué hace | Hasta |
|---|---|---|
| **Rápido** | Empieza enseguida, con el modelo rápido. Sin plan, sin demostrar nada y sin revisarse | 500.000 tokens |
| **Equilibrado** | Plan, primero el test, se revisa, y cada modelo lo suyo | 2 millones |
| **A fondo** | Lo mismo con el modelo potente para todo, y ayudantes que escriben a la vez | 5 millones |

El botón **de los ajustes finos** (dos deslizadores) abre los detalles, para elegir tú cada cosa: la lista dice entonces **A mi manera**. Al elegir un nivel vuelven todos a su
sitio. Nunca cambia si pide permiso. Si tu servidor tiene un solo modelo, los niveles no lo cambian. El chat tiene su propio modelo.

**Antes de empezar te enseña su plan** (con *Pedir permiso*). Cambia, añade o quita pasos y pulsa **Adelante**, o escribe qué
debería ser distinto y pulsa **Otro plan**. No toca nada hasta que lo digas. El chip **primero el plan** lo apaga, para que
empiece al momento.

Mientras trabaja:

- El **plan** se va tachando en el chat, y debajo ves lo último que ha hecho. Pulsa para ver la lista.
- La **salida** de los tests y los comandos aparece en directo.
- Puedes seguir en el **chat**, o dejarle más tareas. Un aviso te dice cuándo termina o si necesita una respuesta.
- Puedes **hablarle**: escribe en la misma caja y pulsa enviar. Lo lee antes de su siguiente paso (sale una marca verde), sin pararse.
- Si dices que **no**, puedes escribir por qué o qué hacer en su lugar: el agente lo lee y sigue.
- Si duda, **te pregunta** con opciones (solo en *Pedir permiso*). Si el panel no se ve, sale un aviso.
- **Parar** lo detiene. Lo que haya hecho se enseña para que decidas; nunca se escribe solo.
- Puedes seguir editando. Si tocas un archivo que él también cambia, se juntan los dos cambios; si son las mismas
  líneas, te avisa.

Se para solo a los 60 pasos o a los 2 millones de tokens (**Agente: máximo de pasos** y
**Agente: máximo de tokens**). Una tarea gasta bastante más que una pregunta, porque cada paso es otra petición.

**Si se queda a medias** (llegó al límite, falló la conexión, lo paraste o cerraste el editor), pulsa **Continuar** al final del
chat: sigue desde donde estaba, con lo que ya sabía y lo que ya había cambiado. Se puede durante 14 días, si no has
escrito otra cosa después en ese chat.

**Lo que suele gastar.** Cuando ha terminado tres tareas en un proyecto con el mismo nivel, la pestaña dice lo que gastaron las últimas:
*suele gastar 42 mil–118 mil tokens, 3 min – 7 min*. Es lo que gastaron, no una promesa: una tarea más grande gasta más.

**Primero los tests afectados.** Mientras trabaja lanza solo los tests de lo que ha cambiado, que es mucho más rápido, y **todos al terminar**: ese es
el resultado que ves. Funciona con `dotnet test`, pytest, Jest, Vitest, Go y Maven; con otros, o si algún cambio no tiene tests, los lanza
todos cada vez. **Agente: primero los tests afectados** lo apaga.

**Demuestra sus arreglos.** Ante un fallo, escribe primero un test que lo enseñe. Patogramer lanza ese test dos veces: con tu código como
estaba, donde tiene que fallar, y con el arreglo, donde tiene que pasar. El resultado te dice qué ha ocurrido, diga lo que diga el modelo,
y un arreglo sin demostrar te espera aunque hayas elegido *Sin preguntar*. Tarda más: el chip **primero el test** lo apaga.

**No olvida.** Cuando una tarea larga ya no cabe en el modelo, él mismo resume los primeros pasos, con lo que pediste y lo que falta, y
sigue a partir de ahí. Necesita el servidor 0.12 o posterior; con uno anterior solo quita los resultados más viejos.

**Se revisa a sí mismo.** Antes de terminar, otra lectura del modelo repasa sus cambios y él arregla lo que encuentra. Gasta más
tokens; el chip **se revisa** lo apaga.

**Volver a un paso.** Cuando termina o se para, **Volver a un paso** enseña los momentos en que cambió algo. Elige uno, escribe qué
tiene que hacer en su lugar y pulsa **Volver aquí**: sigue desde ahí, sin lo que hizo después. Si eso ya estaba en tus
archivos, antes te propone deshacerlo. Se puede durante 14 días.

**Qué más sabe hacer:**

- **Renombrar** algo en todos los sitios donde se usa. En VS Code, si tienes la extensión de ese lenguaje; en Visual Studio, en C# y Visual Basic.
- **Ver los errores** que marca el editor en lo que ha cambiado, sin compilar. En Visual Studio, en C# y Visual Basic.
- **Leer páginas web**, como la documentación de una librería, siempre con tu permiso. Las lee tu PC, sin tus contraseñas ni
  cookies, y solo su texto, que va al modelo. Si la dirección es de tu ordenador o de tu red, te avisa y pregunta todas las veces.
  Pega un enlace en la tarea y te pedirá leerlo.
- **Arrancar tu aplicación y probarla**: la lanza en la copia, la llama, lee lo que escribe y la para. Para arrancarla pide permiso,
  como con cualquier comando. Solo puede llamar a lo que ha arrancado él, en tu PC, y todo se para al acabar la tarea.
- **Mirar la página que ha hecho**: la abre en Edge o Chrome, sin ventana, y lee su texto y los errores de la consola. Si el modelo de tu
  servidor entiende imágenes, también ve una captura. Solo páginas de lo que ha arrancado él.
- **Lanzar unos tests**, los de un archivo o uno por su nombre, y leer solo lo que ha fallado.
- **Hacer documentos**: Word, Excel, PowerPoint, PDF, imágenes, audio… Los crea con un programa, así que necesita tener instalado con qué
  (por ejemplo, Python y `python-docx` u `openpyxl`), y lanzarlo pide permiso como cualquier otro comando. Salen en la propuesta con su tamaño: **Abrir**
  te enseña una copia, y te lo quedas o lo descartas entero, porque no se puede comparar línea a línea. **Deshacer esta ronda** también vale para ellos.
  Hasta 25 MB cada uno, sin macros. Si la tarea se corta y sigues después de cerrar el editor, los que no te habías quedado los tiene que volver a hacer.
- **Repartir un cambio grande**: hasta cuatro ayudantes escriben a la vez, cada uno en su copia, y luego se junta todo. Lo que dos hayan
  cambiado en las mismas líneas se lo queda el agente para hacerlo él. Gasta más tokens, así que solo lo hace *A fondo*.
- **Preguntar a ayudantes**: hasta cuatro búsquedas a la vez, que solo leen.
- **Recordar**: apunta datos del proyecto («aquí los tests usan xUnit») en `.patogramer/notes.md`, que va con todos tus
  mensajes, en todos los modos. Ábrelo y corrígelo con el comando **Abrir las notas del proyecto**.

**Cada modelo lo suyo.** Si tu servidor tiene dos modelos, el potente planea y revisa, el rápido busca y hace lo sencillo, y el que elijas
en los detalles hace el resto. El chip **cada modelo lo suyo** lo apaga, y entonces el tuyo lo hace todo.

**Olvidar los permisos del agente en este proyecto** (menú **⋯**) quita todo lo que marcaste como *Siempre*.

**Archivos antiguos de Windows.** Los guardados en la codificación antigua (Windows-1252) se leen y se cambian tal como están: nadie tiene
que convertirlos. Dos límites: no se puede escribir en ellos un carácter que allí no existe, como ✓, y el agente no encuentra las palabras
con tilde cuando busca dentro de ellos. Si un VS Code anterior al 1.100 enseña
alguno con caracteres raros, elige **Volver a abrir con codificación → Windows 1252** en la barra de abajo antes de aceptar un cambio.

La copia lleva tu código tal como lo tienes, con lo que no has guardado. No lleva lo que ignora Git (los `.env`, por
ejemplo), así que un test que los necesite fallará. Las dependencias instaladas (`node_modules`, `.venv`, `vendor`) no se
copian: se comparten con tu proyecto, y un comando que las cambie las cambia de verdad.

### Ejecutar sus comandos en un contenedor

Por defecto, el agente ejecuta los comandos en tu PC, con tu usuario. Si tienes **Docker**, con contenedores de Linux, escribe
una imagen como `node:22`, `python:3.12` o `mcr.microsoft.com/dotnet/sdk:8.0` en **Agente: contenedor**, y cada comando se ejecuta en un contenedor nuevo de ella, que solo ve la copia
del proyecto del agente. Si Docker no responde, el agente no empieza: nunca sigue sin el contenedor.

- **No hay red**, salvo que actives **Agente: red en el contenedor**. Sin ella el agente no puede instalar nada, ni llamar a una aplicación que haya
  arrancado.
- **La imagen necesita lo que necesita el proyecto**: su lenguaje y sus herramientas. En Windows, las dependencias instaladas en tu PC no están allí (son de otro sistema); en Linux y macOS sí, y solo se pueden leer:
  usa una imagen que las tenga, o dale red para que las instale en su copia.
- Los proyectos de .NET Framework o con ventanas de escritorio no se compilan en Linux: con ellos, déjalo vacío.
- La comprobación que lanzas tú, los servidores MCP y lo que hace el editor por su cuenta siguen en tu PC.

### Conectar el Agente con otras herramientas (MCP)

El agente puede usar servidores **MCP**: programas que dan acceso a incidencias, documentación, una base de datos…
Se ponen en el ajuste **Agente: servidores MCP**, en JSON. En VS Code es `patogramer.mcpServers`, en tus ajustes de usuario:

```json
{
  "incidencias": { "command": "npx", "args": ["-y", "el-servidor-mcp"], "env": { "TOKEN": "${env:MI_TOKEN}" } },
  "documentacion": { "url": "https://mcp.miempresa.com/docs" }
}
```

Puedes poner el que quieras. Arranca con cada tarea del agente y, con *Pedir permiso*, antes de usar cada herramienta te
avisa de que es de otro programa y te pregunta. Con *Sin preguntar* las usa directamente. Si tu empresa ha limitado
cuáles se pueden usar, el chat dice cuál se queda fuera y el agente sigue sin él. Lo que devuelven va al modelo. No escribas contraseñas en los ajustes: usa `${env:NOMBRE}`.

### Normas y comandos del equipo

El equipo comparte en el servidor dos cosas, que cualquiera puede añadir desde su PC en **Normas y comandos del
equipo** (botón **⋯** del panel, junto a **+**, o los comandos):

- **Normas**: lo que debe cumplir el código de todos («los errores se registran siempre con nuestro logger»). Van con
  todos los mensajes de todo el equipo, sin que nadie haga nada.
- **Comandos**: mensajes que usáis a menudo. Escribe **/** en la caja de mensaje y elige uno: `/nuevo-endpoint facturas`
  envía el texto del comando en su modo, con «facturas» donde ponga `{input}`.

Cada una puede ser para todos los proyectos o solo para el que tienes abierto (se reconoce por el nombre de su
repositorio). Las cambia o las borra quien las escribió, o un gestor. No escribas en ellas contraseñas: las ve todo el
equipo.

### Cuántos tokens gastas

- **Cada respuesta** dice los tokens que ha gastado, y arriba, junto al nombre del chat, sale la suma de la **conversación**.
- **Mi gasto de tokens** (botón **⋯**) enseña lo tuyo entre dos fechas, este mes al abrirlo, y en qué tipo de tareas.

El gestor puede poner un **límite al mes**. A partir del 80 % sale un aviso arriba del panel; al llegar, Patogramer no responde
hasta el día 1 del mes siguiente, o hasta que te lo suban.

Si eres **gestor**, esa página se llama **Gasto de tokens del equipo**: cuánto ha gastado cada persona, por el correo con el
que inicia sesión, y en qué tareas sobre todo. Ahí mismo pones el límite
al mes de todos y, si quieres, otro a cada persona. **Guardar como CSV** lo abre en Excel. Quién es gestor lo decide quien
lleva el servidor. Lo que se guarda son números: nunca tus preguntas ni tu código.

**Resumen de la semana** (botón **⋯**, solo gestores): tokens, mensajes y personas de los últimos siete días comparados con los
siete anteriores, quién está cerca del límite de este mes, qué piensa la gente de las respuestas y para qué se ha usado. **‹** y
**›** cambian de semana.

**Cómo va el servidor** (botón **⋯**, solo gestores): lo que hay en marcha y esperando, las peticiones y fallos de las últimas 24
horas, cuánto tarda cada tipo de tarea y cómo responde cada modelo. Cuenta desde que arrancó el servidor, sin nombres ni preguntas.

## 5. Qué se envía con tu mensaje

Con cada mensaje (salvo en *Revisar cambios*) se envía:

- **El archivo abierto**, con la selección si la hay. Su chip (con una marca cuando va) se puede pulsar para dejarlo fuera.
  Si cambias de archivo, el siguiente mensaje trata del nuevo. Lo que dejaste sin decidir en el anterior
  sigue ahí. Un archivo añadido de otro repositorio sale tachado y no se envía. En **Preguntar** no hace falta ningún
  archivo: sin ninguno, va solo tu pregunta, con lo demás de esta lista que haya. Ni siquiera hace falta un proyecto abierto.
- **Los archivos que añadas**:
  - el botón **+** abre un buscador con los archivos abiertos y los del proyecto (Espacio marca varios);
  - clic derecho en una pestaña, o en un archivo del explorador → **Añadir al contexto** (admite varios). En Visual Studio es el
    **Explorador de soluciones**, y **Patogramer: añadir al contexto**;
  - el comando **Añadir los archivos abiertos al contexto** añade todas las pestañas;
  - la ✕ de cada chip lo quita.
- **Archivos relacionados** (chip «archivos relacionados»): hasta 4 archivos que usa el código cerca del
  cursor, encontrados por las definiciones (en Visual Studio, las de C# y Visual Basic) y por los `import`. Pulsa el chip para
  no enviarlos, o desactívalo siempre con **Incluir archivos relacionados**.
- **Los errores y avisos** que marca el editor en esos archivos (el panel Problemas o la Lista de errores). **Enviar la lista de
  errores** lo desactiva.
- **Lo último que falló**. Su salida va con tu siguiente mensaje (una sola vez). Pulsa el chip para no enviarla.
  - En VS Code, el último comando del terminal: si ejecutas por ejemplo `npm test` y falla, aparece un chip rojo «falló: npm
    test». Necesita la integración del terminal con la shell (activa por defecto en VS Code 1.93+).
  - En Visual Studio, la última compilación: el chip dice «falló: Compilación». Una compilación correcta lo quita.
- **Lo hablado antes en el mismo chat**, para que puedas seguir con «¿y por qué?»: los últimos mensajes, hasta
  unos 10.000 caracteres. Para otro tema, empieza una **conversación nueva** (**+**).

Bajo cada respuesta a una pregunta, **Hazlo en el archivo** la convierte en un cambio propuesto, en el
archivo por el que preguntaste. Si un mensaje falla o lo cancelas, **Reintentar** lo vuelve a enviar sin
reescribirlo; el **lápiz** bajo cualquier mensaje tuyo deja cambiarlo y
**Enviar de nuevo**: lo que vino después se borra. Si aquello cambió tus archivos, te pregunta si deshacerlo o dejarlo.

El **clip** bajo tu mensaje en el chat muestra qué archivos se enviaron: pulsa uno para abrirlo. Los archivos
que nombran las respuestas (`src/Calc.cs:12`) también son enlaces y se abren en esa línea. Límites: 60 archivos y 380.000 caracteres.

### Añadir archivos escribiendo @ o arrastrándolos

- Escribe **@** en la caja de mensaje seguido de parte del nombre (`@Calc`): aparece una lista con los
  archivos del proyecto y, a partir de dos letras, también clases y funciones. Muévete con ↑ ↓ y elige
  con **Enter** o **Tab** (Esc la cierra). El archivo se añade al contexto y en el texto queda `@Calc.cs`.
- **@** también trae otras cosas, que se leen al enviar:
  - `@cambios`: lo que llevas sin confirmar en Git;
  - `@terminal` (VS Code): el último comando del terminal y su salida;
  - `@compilación` (Visual Studio): la última compilación y su salida;
  - `@errores`: los errores y avisos de todo el proyecto;
  - una **carpeta** (`@src/`): todos sus archivos de texto.
- **Arrastra** archivos desde el Explorador de Windows y suéltalos sobre la caja de mensaje. De una carpeta se añaden sus archivos; lo
  que no es texto se ignora. En VS Code también puedes arrastrarlos desde su explorador o desde una pestaña, y pide mantener pulsada
  **Mayús** al soltar en un panel: si no ocurre nada, vuelve a intentarlo con Mayús. Desde el Explorador de soluciones de Visual
  Studio, usa el clic derecho.

### Cuánto se envía

Al abrir la línea de encima del texto hay un medidor con el tamaño de lo que se enviará: caracteres, unos **tokens**
aproximados (un token son unos 4 caracteres) y el límite de 380.000 caracteres. Si queda poco sitio, sale aunque no la abras.

- **Gris/azul**: sin problema.
- **Amarillo** (más del 60 %): te acercas al límite; las respuestas pueden tardar más.
- **Rojo** (más del 100 %): no cabe. Quita algún archivo con su ✕ antes de enviar.

Los archivos relacionados se buscan al enviar y solo se añaden si caben, por eso no cuentan en el medidor.
Tampoco la guía del proyecto, que son unos 4.500 tokens como mucho.

### Que busque en el proyecto por su cuenta

Si lo que envías no basta, el modelo puede **mirar en tu proyecto** antes de responder o de proponer un cambio.
Lo hace en tu PC a través de la extensión: el servidor nunca entra en tu equipo. Puede:

- listar los archivos, buscar un texto y leer un archivo entero o unas líneas;
- preguntar al editor dónde se define algo, dónde se usa y qué errores hay ahora (en VS Code necesita la extensión de ese
  lenguaje; en Visual Studio, lo que se define y se usa es lo de C# y Visual Basic);
- buscar con un patrón y solo en algunos archivos, ver el esquema de un archivo, quién implementa algo y quién lo llama;
- ver las tablas de tu base de datos, si escribes en **Comando del esquema de la base de datos** el comando que las lista. En VS Code, la primera vez en cada proyecto te enseña el comando y te pregunta: puede venir de los ajustes del repositorio.
- ver los últimos commits, lo que cambió uno y lo que aún no tiene commit.

Así puedes pedir *«busca dónde se calcula el IVA y corrígelo»* sin abrir ni añadir nada. Mientras trabaja ves qué
está mirando, y con la respuesta queda **Lo que ha consultado en el proyecto**: pulsa para ver la lista.

**Solo lee.** No ejecuta nada, y los cambios los sigues decidiendo tú. No puede leer nada de fuera del
repositorio, ni lo que ignora Git, ni los archivos que pueden tener secretos; esos solo se envían si los añades
tú y lo confirmas. Lo que lee va a tu servidor y a su modelo, igual que los archivos que envías.

Cada consulta es otra petición al modelo, así que gasta más tiempo y tokens. Hace 15 como mucho por mensaje. El
chip **explorar el proyecto** lo apaga, y **Dejar que el modelo explore el proyecto** lo deja apagado siempre.

Si el chip no aparece, el servidor es antiguo o lo tiene desactivado. Con un modelo local que no sepa usar
herramientas, Patogramer responde solo con lo que envías.

### Que conozca el proyecto entero

Patogramer puede leer el repositorio completo y escribir una **guía del proyecto**: notas sobre qué hace cada
parte, cómo encajan y qué convenciones siguen. Después, cada mensaje lleva el resumen general y las notas que
tengan que ver con lo que pides. Así puedes preguntar *«¿dónde se validan los pedidos?»* incluso sin ningún
archivo abierto.

1. En un chat nuevo, pulsa **Leer el repositorio entero** (también está en el menú **⋯** del panel y en los comandos).
2. **Antes de empezar** ves cuántos archivos leerá, cuánto tardará, cuántos tokens usará y qué se queda fuera.
   Hasta que no pulsas **Leerlo** no se envía nada.
3. Mientras lee, una notificación (en Visual Studio, el centro de estado de tareas, abajo a la izquierda) dice por dónde va y cuánto queda. Puedes seguir trabajando o cancelar: lo
   leído se guarda y la próxima vez sigue desde ahí.

La **primera estimación** con un servidor es un margen amplio, porque aún no se sabe lo rápido que es. Al
terminar se guarda lo que tardó y gastó de verdad, y las siguientes parten de eso.

La guía se guarda en la carpeta `.patogramer` del repositorio: `overview.md` (el resumen), `areas/` (las notas
de cada carpeta) e `index.json`. Son archivos de texto en inglés. Si los subes a Git, tu equipo los aprovecha
sin volver a pagar la lectura. No los edites a mano: se reescriben.

Cuando el código cambie, pulsa **Actualizar la guía del proyecto**: solo se leen las zonas que han cambiado. No
se actualiza sola, para no gastar tokens sin que lo sepas. El chip **guía del proyecto** la quita de tus
mensajes, y **Enviar la guía del proyecto** la quita siempre.

**No se leen** los archivos que ignora Git, los que pueden tener secretos (aquí no se pregunta uno a uno: se
quedan fuera), los generados o de datos, los binarios y los de más de 400 KB.

## 6. Revisar los cambios propuestos

Con **Yo decido** (lo normal), la propuesta se escribe en el editor, **sin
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

- **Encima de cada cambio**: **✓ Quedármelo** o **Descartar**, junto a lo que es (p. ej. «+2 líneas
  añadidas»). En Visual Studio, si el cambio está en la primera línea del archivo, los botones salen debajo.
- **Al pasar el ratón** por las líneas de color se ve cómo eran antes. En VS Code salen también los mismos dos botones.
- **Con el teclado**, con el cursor en el cambio: **Alt+Y** para quedártelo y **Alt+N** para descartarlo.
  **Alt+]** y **Alt+[** saltan al cambio siguiente o anterior.
- **Todo el archivo a la vez**: **Quedarme con todo**, **Descartar todo** y las flechas ↑ ↓ para ir de un cambio a otro. En VS Code
  están en la barra de arriba del editor y en la primera línea del archivo; en Visual Studio, junto al primer cambio.
- **Desde el panel**: en cada archivo de la propuesta, su nombre te lleva al cambio, **✓** se queda con todo el
  archivo y **✕** lo descarta (en **⋯**, el antes y el después, uno al lado del otro); y para
  toda la propuesta, **Quedarme con todo (N)** y **Descartar todo**.

Qué pasa al decidir:

- **Quedármelo** deja el cambio en el archivo. En un cambio rojo, quita esas líneas.
- **Descartar** deja esas líneas como estaban.
- Un **archivo nuevo** que descartas se borra. En Visual Studio va a la Papelera de reciclaje y, en proyectos con el formato
  antiguo (no SDK), añades tú al proyecto los archivos nuevos: **Agregar → Elemento existente**.
- Si escribes en el archivo mientras tanto, los cambios siguen a sus líneas; un cambio que editas a mano se
  da por decidido.
- Cuando ya no quedan cambios, lo que haya en el archivo es el punto de partida de la siguiente ronda.

Los archivos quedan **sin guardar**: guárdalos con Ctrl+S (o activa **Guardar después de aplicar**). Ctrl+Z
deshace como cualquier otra edición.

> **Guardar a medias:** con cambios sin decidir, Ctrl+S pregunta antes de escribir nada: **Quedármelo todo y
> guardar**, **Descartar todo y guardar**, o Cancelar para seguir revisando. Si guardas de otra forma (menú
> Archivo, Guardar todo, o al compilar en Visual Studio), el archivo se escribe con líneas viejas y nuevas mezcladas; un aviso lo dice y
> ofrece las mismas dos salidas.

### Varios archivos

Al decidir el último cambio de un archivo se abre solo el siguiente archivo con cambios. En la primera línea
del archivo, **Siguiente archivo** te lleva en cualquier momento y dice cuántos llevas («1 de 3 archivos
decididos»).

### Archivos sensibles

Los archivos de CI (como `.github/workflows/tests.yml`), `.vscode/`, configuración, dependencias o los que
pueden tener secretos muestran sus cambios en el archivo como cualquier otro, con un **aviso** junto al primer
cambio y la etiqueta **sensible** en el panel. **Quedarme con todo**, en el panel, pide confirmar cada uno.

Si tienes activado el autoguardado de VS Code (`files.autoSave`), mostrar el cambio lo escribiría en el disco
antes de que decidas. En ese caso se abre el **diff**, y el panel dice por qué.

**Mientras lo escribe.** El chat enseña qué va a hacer, los archivos por los que va y las últimas líneas que está escribiendo. Cuando acaba, en su
sitio queda la propuesta. Necesita el servidor 0.15 o posterior.

**Primero lo delicado.** En una propuesta de varios archivos, los que cambian contraseñas, precios, la base de datos o ejecutan comandos van
primero, con una etiqueta que dice por qué; la documentación, los tests y los comentarios van al final. Son reglas sencillas sobre los nombres y las
líneas que cambian: un archivo sin etiqueta también puede estar mal. **Primero los archivos delicados** lo apaga.

**Aprende de tus correcciones.** Si siempre corriges lo mismo en lo que propone (escribe `var` y tú lo cambias por `int`), a la tercera vez te
pregunta si lo escribe siempre así. Con **Sí** va a las notas del proyecto, que van con todos los mensajes; con **No**, no vuelve a
preguntarlo. Los nombres propios de ese código no
cuentan: solo lo que es costumbre. Se detecta en tu PC, sin ningún modelo. **Aprender de tus correcciones** lo apaga.

## 7. Decidir tú o aplicar al momento

En los modos que cambian código, la lista que sale al abrir la línea de encima del texto (o el ajuste **Cambios propuestos**)
decide qué pasa con cada propuesta:

- **Yo decido** (`review`): tú decides cada cambio, como se describe en la sección anterior.
- **Aplicar al momento** (`auto`): los cambios se escriben directamente en los archivos al llegar, sin colores. Ctrl+Z los
  deshace en cada archivo. Los archivos sensibles nunca se aceptan por ti: te esperan en el archivo, en
  colores. Los borrados de archivos se quedan en el panel para que decidas tú.

Esto es para el chat. Lo que deja el agente depende de su propio permiso: si pregunta, tú decides sobre sus cambios; si trabaja
sin preguntar, se escriben cuando la comprobación pasa (ver [Los modos](#4-los-modos)).

El comando **Cambiar entre decidir tú los cambios y aplicarlos al momento** pasa de uno a otro.

## 8. Refinar una propuesta y deshacer una ronda

- **Refinar**: mientras haya cambios sin decidir, escribe otra instrucción (*«usa una excepción en vez de
  devolver -1»*) y la propuesta se rehace sobre la anterior. Hasta 10 rondas.
- **Que la revise el modelo**: pide al asistente que revise el diff antes de quedarte con él.
- **Deshacer esta ronda**: en el historial, bajo una propuesta de la que te quedaste con algo, el enlace
  **Deshacer esta ronda** devuelve **todos** los archivos que tocó a como estaban antes de ella (los
  archivos que creó se borran). Pide confirmación. Funciona también después de
  cerrar el editor, durante 30 días. Si cambiaste algo después, se queda; si fueron las mismas líneas, te avisa antes
  de que se pierda.

## 9. Corregir errores con la bombilla

Cuando el editor subraya un error o un aviso, la **bombilla** (Ctrl+.) ofrece:

- **Patogramer: corregir «…»**: selecciona las líneas del error y pide la corrección en modo *Corregir*.
- **Patogramer: explicar «…»**: pregunta qué significa el error y cómo arreglarlo, sin cambiar nada.

### Botones encima de las funciones

Encima de la función donde está el cursor hay botones: **Explicar**, **Tests**, **Corregir** y **Más…** (Refactorizar, Documentar,
¿Por qué está así? y Dárselo al agente). Trabajan sobre esa función entera, sin que tengas que seleccionarla. En VS Code salen en los lenguajes cuya extensión le dice dónde están las funciones; en Visual Studio, en C# y Visual Basic.

Con **Botones encima de las funciones** eliges: `cursor` (solo en esa función), `all` (en todas) u `off` (sin botones).

## 10. Preguntar desde el editor (Ctrl+I o Alt+I)

Sin ir al panel: selecciona unas líneas (o deja el cursor en una) y pulsa **Ctrl+I** en VS Code o **Alt+I** en Visual Studio, o clic derecho →
**Patogramer → Preguntar aquí, en el editor**. Se abre un cuadro bajo esas líneas:

- Escribe y pulsa **Preguntar** (Ctrl+Enter en Visual Studio): la respuesta aparece en el propio cuadro, mientras se escribe.
- Escribe y pulsa **Proponer un cambio** (Enter en Visual Studio): el cambio aparece en el archivo en colores, como desde el
  panel. Quédatelo con **Alt+Y** o descártalo con **Alt+N**; escribe otra vez en el cuadro para afinarlo.
- La **✕** cierra el cuadro, y en Visual Studio también **Esc**. Al abrir otro en el mismo archivo se cierra el anterior.

Todo queda también en la conversación del panel. Si tienes GitHub Copilot instalado en VS Code, Ctrl+I es suyo:
usa el clic derecho o asigna otro atajo a **Patogramer: Preguntar aquí, en el editor**.

### Código sugerido mientras escribes

Patogramer puede sugerir en gris cómo sigue lo que estás escribiendo: **Tab** lo acepta y **Esc** lo quita. Viene
**apagado**, porque pregunta al modelo cada vez que paras de escribir: necesita un modelo rápido y gasta muchos más tokens.
Se enciende con el botón **⋯** del panel → **Sugerencias mientras escribes**, o en los ajustes.

**La siguiente edición.** Cuando cambias algo, como un nombre o un parámetro, busca el siguiente sitio del mismo archivo que también
debería cambiar, y lo enseña allí: la línea vieja marcada y la nueva en gris al lado. **Tab** te lleva, otro **Tab** lo acepta y busca el
siguiente, y **Esc** lo quita. Necesita el servidor 0.13 o posterior. **Sugerir la siguiente edición** lo apaga.

**Lo que sabe de tu proyecto.** Además del código de alrededor del cursor, envía trozos de los archivos que usa el tuyo o que tienes
abiertos, y tus últimas ediciones, para que use los nombres que existen. **Sugerencias: mirar otros archivos** lo apaga.
Nunca se envía nada de los archivos que pueden tener secretos.

**Sugerencias mientras escribes** (el botón **⋯** del panel, o en VS Code el icono de la barra de abajo) es donde se controla todo esto: enciende o apaga
cada cosa, **pausa una hora**, deja fuera los archivos como el abierto y mira cuántas sugerencias has aceptado en los últimos 7 días y
los tokens que han gastado. Esos números se quedan en tu PC. Si el servidor falla,
espera diez segundos y va alargando la espera, hasta cinco minutos, mientras siga fallando.

## 11. Comprobar el proyecto (tests o compilación)

El comando **Comprobar el proyecto** (en Visual Studio, **Ejecutar la comprobación del proyecto**), o el botón **Comprobar
(…)** que aparece bajo una propuesta ya decidida:

1. Guarda los archivos que cambió la conversación.
2. Ejecuta el comando de comprobación del proyecto. Se deduce del repositorio: `npm test` (o `npm run
   build`), `dotnet test` / `dotnet build`, `python -m pytest`, `go test ./...`, `cargo test`, Maven o
   Gradle. Puedes fijarlo con el ajuste **Comando de comprobación**.
3. Enseña la salida en directo y, al terminar, el resultado en el chat: **pasa** o **falla**, con la salida.
4. Si falla, **Corrígelo** manda la salida al asistente y te propone la corrección. **Volver a lanzar**
   repite la comprobación.

Con **Comprobar después de aplicar** activado, la comprobación se lanza sola cuando has decidido todos los
cambios de una ronda y te quedaste con alguno.

### Cuando falla un comando o la compilación

Si falla un comando en el terminal de VS Code, o la compilación de la solución en Visual Studio, el panel ofrece **Explícalo** y **Corrígelo**:
envían el comando y el final de lo que escribió. No se envía nada hasta que pulsas uno. Parar un comando con Ctrl+C no cuenta.

En VS Code también puedes hacer clic derecho en el terminal → **Explicar el último error del terminal**. Hace falta la integración del
shell, que viene activada en los shells habituales. Con **Cuando falla la compilación** (`patogramer.failureHelp` en VS Code) eliges:
`panel` (solo los botones), `notice` (además, un aviso si el panel no está a la vista) u `off` (nada).

## 12. Conversaciones: historial, búsqueda y exportación

- Todo lo que hablas queda en el historial, guardado **por espacio de trabajo** o **por solución**, y sigue ahí al reiniciar.
- Puedes tener **varias conversaciones**. Cada una se llama como su primer mensaje.
  - **+** (o *Nueva conversación*) empieza otra, aunque la actual siga trabajando (hasta 4 a la vez). Los cambios sin
    decidir de cada chat salen de los archivos al dejarlo, y vuelven al abrirlo otra vez.
  - Clic en el nombre (o *Conversaciones…*) las lista: ábrelas, **renómbralas** o **bórralas** con sus
    botones.
- **La lupa** (o *Buscar en las conversaciones…*) busca en todas, sin importar mayúsculas ni acentos.
  Al elegir un resultado se abre esa conversación en ese mensaje.
- **Exportar** abre la conversación como un documento Markdown, para guardarla o pegarla donde quieras.
- **Borrar este chat**: el botón de la **papelera**, arriba en el panel. Retira también sus cambios sin decidir.
  El aviso que sale permite **Deshacer** el borrado, pero no vuelve a poner esos cambios.
- **Borrar todas las conversaciones** (al final de la lista) las elimina tras confirmar. En VS Code está también en el menú **⋯**; en Visual Studio, en **Extensiones → Patogramer**.

Solo la última ronda de la conversación actual tiene botones activos; las anteriores quedan como registro.

## 13. Mensajes de commit y descripciones de pull request

- **Mensaje de commit**: el comando **Escribir el mensaje de commit** o, en VS Code, el botón ✨ de la vista **Control de código
  fuente**. Usa los cambios preparados (*staged*); si no hay, todos los cambios sin confirmar. En VS Code el mensaje
  se escribe en la caja de commit, o se copia al portapapeles si no se encuentra el repositorio. En Visual Studio **se copia al
  portapapeles** y se abre **Cambios de GIT**: pégalo ahí. Revísalo y confirma tú.
- **Descripción de la pull request**: *Escribir la descripción de la pull request* compara tu rama con su
  base (la rama por defecto de `origin`, o `main`/`master`) y abre la descripción en un documento nuevo:
  título, resumen, cambios y cómo probarlo.

Ninguno de los dos añade menciones a herramientas ni líneas `Co-Authored-By`. Revisa siempre el texto antes
de usarlo.

### Resolver conflictos

Cuando Git no puede unir dos cambios, deja los dos en el archivo, entre `<<<<<<<` y `>>>>>>>`. Patogramer propone cómo unirlos:

- Con el archivo abierto, pulsa **Resolver con Patogramer** encima del conflicto, o **Resolver los conflictos** en el panel.
- El comando **Resolver los conflictos de Git**, si el archivo abierto no tiene conflictos, coge todos los del repositorio. En el **Control de código fuente** de VS Code también puedes hacer clic derecho en el archivo, en el grupo de cambios de fusión (*Merge Changes*).

El modelo recibe el archivo, los commits de cada lado y lo que cambió cada uno, y dice qué quería cada lado. Te quedas con el resultado o
lo descartas como cualquier cambio. Si queda alguna marca de conflicto, te avisa y nunca se escribe solo. Después **guarda el archivo y
prepáralo** (`git add`): Patogramer no lo hace por ti. Si un lado borró el archivo no hay nada que unir: decides tú si se queda.

### ¿Por qué está esto así?

Selecciona unas líneas (o deja el cursor en una), y elige **¿Por qué está esto así? (Git)** en los comandos o en **Más…**, encima de la función. Responde con los ocho
últimos commits que tocaron esas líneas, nombrándolos, y si ninguno lo explica, lo dice. Envía sus mensajes, sus fechas y sus cambios, no
quién los escribió. Las líneas sin commit aún no tienen historial, y el de los archivos que pueden tener secretos no se envía.

## 14. Modo demo

Sirve para probar la extensión sin servidor ni modelo. Se activa con **Probar el modo demo** en el panel,
con el comando **Activar o desactivar el modo demo** o con el ajuste **Modo demo**.

En modo demo:

- *Preguntar* responde siempre lo mismo (una explicación del modo demo), escrita poco a poco.
- Los modos que cambian código añaden un comentario en el archivo abierto, encima de la selección.
- *Revisar cambios* da un hallazgo de ejemplo.
- El mensaje de commit y la descripción de PR se escriben a partir del diff, sin modelo.
- *Explorar el proyecto* busca de verdad la palabra más larga de tu pregunta, para que veas cómo se muestra. No
  sale nada de tu PC.
- *Agente* te enseña un plan de ejemplo, escribe un comentario de ejemplo en la copia y lanza `git status`, para que veas cómo pide
  permiso.
- *Leer el repositorio entero* dice lo que costaría con un modelo de verdad y escribe una guía de ejemplo, que
  nunca se envía a un modelo.

Para salir: **Salir del modo demo** arriba del panel.

## 15. Atajos de teclado

| Atajo | Acción | Cuándo |
|---|---|---|
| Enter | Enviar el mensaje | En la caja de mensaje |
| Mayús+Enter | Salto de línea | En la caja de mensaje |
| Alt+Y | Quedarme con el cambio del cursor | Con cambios propuestos en el archivo |
| Alt+N | Descartar el cambio del cursor | Con cambios propuestos en el archivo |
| Tab / Esc | Ir a la siguiente edición y aceptarla / quitarla | Mientras se enseña una en el archivo |
| Ctrl+S | Decidir los cambios y guardar | Con cambios propuestos en el archivo |
| Alt+] | Ir al siguiente cambio | Con cambios propuestos en el archivo |
| Alt+[ | Ir al cambio anterior | Con cambios propuestos en el archivo |
| Ctrl+I (VS Code) o Alt+I (Visual Studio) | Preguntar o pedir un cambio aquí, en el editor | En un archivo (si Copilot no lo usa) |
| Tab | Aceptar el código sugerido en gris | Con las sugerencias encendidas |
| @ | Añadir un archivo, una carpeta, tus cambios o los errores | En la caja de mensaje |
| Ctrl+. | Bombilla: Patogramer corregir / explicar | Sobre un error o aviso |

Todos los comandos pueden tener el suyo: en VS Code, en **Archivo → Preferencias → Métodos abreviados de teclado**; en Visual
Studio, en **Herramientas → Opciones → Entorno → Teclado**. Busca «Patogramer». En los teclados donde los corchetes necesitan AltGr,
asigna otro a los comandos de ir al cambio siguiente o anterior. En macOS, Alt es ⌥.

## 16. Ajustes

Los del agente que ya elige su nivel (Rápido, Equilibrado o A fondo) están aparte, en **avanzado**: no hace falta tocarlos. En VS Code
todos los nombres empiezan por `patogramer.`, y Sí y No son `true` y `false`.

| Ajuste | En VS Code | Por defecto | Qué hace |
|---|---|---|---|
| **Dirección del servidor** | `serverUrl` | `http://localhost:8080` | Dirección del servidor de Patolink |
| **Modo demo** | `demoMode` | No | Modo demo, sin servidor ni modelo |
| **Modelo** | `model` | `strong` | Qué modelo responde, si el servidor tiene dos: `strong` (el potente) o `fast` (el rápido) |
| **Recordar el inicio de sesión** | `rememberSignIn` | Sí | Recordar la sesión entre reinicios (cifrada) |
| **Cambios propuestos** | `proposalMode` | `review` | `review` (revisar en el archivo) o `auto` (escribir al momento). Solo para el chat |
| **Guardar después de aplicar** | `saveAfterApply` | No | Guardar los archivos al quedarte con un cambio |
| **Enviar la lista de errores** | `sendProblems` | Sí | Enviar los errores y avisos de los archivos |
| **Ocultar contraseñas y claves** | `hideSecrets` | Sí | Cambiar las contraseñas y claves escritas en el código antes de enviarlo |
| **Incluir archivos relacionados** | `includeRelatedFiles` | Sí | Enviar los archivos relacionados (hasta 4) |
| **Dejar que el modelo explore el proyecto** | `exploreProject` | Sí | Dejar que el modelo busque y lea en el proyecto por su cuenta |
| **Enviar la guía del proyecto** | `includeProjectGuide` | Sí | Enviar la guía del proyecto, si la hay |
| **Agente: permisos** | `agentPermissions` | `ask` | `ask` (el agente pide permiso) o `auto` (sin preguntar). También decide qué se hace con sus cambios |
| **Agente: enseñar antes el plan** | `agentPlan` | Sí | El agente enseña su plan y espera tu sí. Solo con `ask` |
| **Agente: revisar sus propios cambios** | `agentReview` | Sí | El agente revisa sus propios cambios y arregla lo que encuentra |
| **Agente: primero el test** | `agentTestFirst` | Sí | Un fallo se arregla con un test que falla sin el arreglo y pasa con él |
| **Agente: primero los tests afectados** | `agentRelatedTests` | Sí | Mientras trabaja lanza solo los tests de lo que ha cambiado, y todos al final |
| **Agente: ayudantes que escriben** | `agentHelpers` | No | En cambios grandes, varios ayudantes pueden escribir a la vez |
| **Agente: contenedor** | `agentContainer` | *(vacío)* | La imagen del contenedor donde el agente ejecuta sus comandos. Vacío: en tu PC |
| **Agente: red en el contenedor** | `agentContainerNetwork` | No | Si tienen red allí |
| **Agente: cada modelo lo suyo** | `agentMixModels` | Sí | Con dos modelos, cada uno hace lo que se le da mejor |
| **Agente: modelo** | `agentModel` | `strong` | Qué modelo trabaja para el agente, si el servidor tiene dos |
| **Agente: tareas a la vez** | `agentsAtOnce` | `1` | Cuántas tareas hace a la vez, de 1 a 4; las demás esperan |
| **Sugerir código al escribir** | `completions` | No | Sugerir código en gris mientras escribes |
| **Sugerencias: mirar otros archivos** | `completionsContext` | Sí | Para sugerir código, enviar también trozos de otros archivos y tus últimas ediciones |
| **Sugerencias: no en** | `completionsOffFor` | *(vacío)* | Dónde no hay sugerencias mientras escribes: lenguajes en VS Code, extensiones como `.md .txt` en Visual Studio |
| **Sugerir la siguiente edición** | `nextEdits` | Sí | Enseñar en qué otro sitio del archivo debería cambiar algo |
| **Primero los archivos delicados** | `riskFirst` | Sí | En una propuesta, primero los archivos delicados y al final los triviales |
| **Aprender de tus correcciones** | `learnCorrections` | Sí | Ofrecer apuntar como regla lo que siempre corriges |
| **Agente: máximo de pasos** | `agentMaxRounds` | `60` | Pasos como máximo en una tarea del agente |
| **Agente: máximo de tokens** | `agentMaxTokens` | `2000000` | Tokens como máximo en una tarea del agente |
| **Agente: servidores MCP** | `mcpServers` | *(vacío)* | Servidores MCP que puede usar el agente |
| **Comando del esquema de la base de datos** | `databaseSchemaCommand` | *(vacío)* | El comando que escribe las tablas de la base de datos, como `sqlite3 app.db .schema`; sin contraseñas |
| **Comando de comprobación** | `checkCommand` | *(vacío)* | Comando de comprobación; vacío = se deduce |
| **Comprobar después de aplicar** | `checkAfterApply` | No | Comprobar solo al terminar una ronda |
| **Idioma** | `language` | `auto` | Idioma del panel: `auto`, `en` o `es` |
| **Avisos del sistema** | `systemNotices` | Sí | Avisar con una notificación del sistema cuando el agente acaba o te necesita y estás en otra ventana |
| **Primeros pasos** | `firstSteps` | Sí | Enseñar los tres primeros pasos a quien acaba de instalarla |
| **Botones encima de las funciones** | `functionButtons` | `cursor` | Botones encima de las funciones: `cursor`, `all` u `off` |
| **Cuando falla la compilación** | `failureHelp` | `panel` | Qué ofrecer cuando falla la compilación, o un comando del terminal en VS Code: `panel`, `notice` u `off` |

En VS Code, los ajustes del agente y `patogramer.completions` solo se leen de tus ajustes de usuario: un repositorio no puede cambiarlos.

Dónde guarda cada cosa Visual Studio:

| Qué | Dónde |
|---|---|
| Los ajustes | `%APPDATA%\Patogramer\settings.json` |
| Las conversaciones, por solución | `%LOCALAPPDATA%\Patogramer\history` |
| Tu sesión, cifrada para tu usuario de Windows | `%LOCALAPPDATA%\Patogramer` |

### Los colores

**En Visual Studio:** en **Herramientas → Opciones → Entorno → Fuentes y colores**, los elementos **Patogramer: added
lines** (añadidas), **Patogramer: removed lines** (quitadas) y **Patogramer: changed lines** (cambiadas). El
primer plano es el de la barra y las marcas; el fondo, el de las líneas.

**En VS Code:** en `workbench.colorCustomizations`, con `patogramer.addedLineBackground`,
`patogramer.deletedLineBackground` y `patogramer.modifiedLineBackground` (fondos),
`patogramer.modifiedTextBackground` (las palabras que cambian dentro de una línea), y
`patogramer.addedLineMarker`, `patogramer.deletedLineMarker` y `patogramer.modifiedLineMarker` (barra
izquierda y marcas). Para todos los temas, o solo para uno:

```json
"workbench.colorCustomizations": {
  "patogramer.addedLineBackground": "#2ea04370",
  "[Abyss]": { "patogramer.modifiedLineBackground": "#d2992228" }
}
```

## 17. Accesibilidad y temas

**El color nunca es la única pista.** Cada cambio lleva su marca en el margen (**+**, **−**, **~**), las líneas que se quitan van
**tachadas** y encima de cada cambio se dice qué es («~1 línea cambiada»). Si en tu tema los colores se ven demasiado fuertes o
flojos, cámbialos (ver [Los colores](#los-colores)).

**Temas.** En Visual Studio, el panel, los diálogos y el cuadro del editor usan los colores de su tema y cambian con él. En VS Code, los
colores se han medido en los 19 temas que trae (Dark Modern, Light Modern, Alto contraste oscuro y claro, Monokai, Solarized, Abyss,
Kimbie, Quiet Light, Red, Tomorrow Night Blue…) y se han comprobado con capturas reales:

- el color de cada línea se distingue siempre del fondo del editor;
- el texto sobre el color mantiene un contraste de 4,5:1 o más en todos los temas salvo Abyss y Solarized
  Dark, cuyo propio texto ya tiene poco contraste (5,6:1 y 4,7:1 sin colores); ahí baja a unos 3,5:1.

**Lector de pantalla.** Los colores y el texto «antes: …» no se leen en voz alta, así que:

- **Alt+]** y **Alt+[** dicen en la barra de estado a qué cambio vas y qué es: «Cambio 2 de 4. ~1 línea cambiada: ahora
  `int Sides = 4;`; antes `int Sides = 3;`. Alt+Y te lo quedas, Alt+N lo descartas».
- **Alt+Y** y **Alt+N** confirman lo hecho y cuántos cambios quedan.
- En VS Code, estos avisos salen además como notificación (que el lector lee) cuando está en modo lector de pantalla
  (`editor.accessibilitySupport` en `on`; VS Code lo propone al detectar uno).
- En el panel, los interruptores dicen si están activados, la lista de @ se maneja con el teclado y el
  medidor de tamaño y los mensajes de estado se anuncian.

**Alto contraste y menos movimiento.** En los temas de alto contraste el panel usa bordes en vez de
fondos suaves, y marca con un contorno lo que está activado. Si tu sistema pide menos movimiento, o en Windows están desactivadas
las animaciones, el panel no anima nada.

**Probado hasta ahora en Visual Studio:** la versión 3.4, en Visual Studio 2022 17.13 con el tema oscuro y en modo demo: el panel, los primeros pasos, los
botones encima de las funciones, quedarse con cambios y descartarlos, una tarea entera del Agente, una compilación que falla, el
resumen de la semana y los ajustes. El resto tiene pruebas automáticas, y no se ha probado a mano dentro de Visual Studio.

## 18. Seguridad y privacidad

- En tu PC **no hay credenciales de los modelos**: solo tu sesión o el token de la API, cifrados en el almacén seguro del sistema (VS Code) o para tu usuario de Windows (Visual Studio).
- Lo que envías va a **tu servidor de Patolink** y de ahí a su modelo (el de Palantir o uno local). No se envía nada a otros
  servicios, salvo las páginas web y herramientas MCP que permitas al agente.
- Los archivos que pueden tener secretos (`.env*`, `*secret*`, claves, certificados,
  `appsettings.<entorno>.json`) **no se envían sin tu confirmación**.
- El servidor apunta **cuántos tokens gastas y en qué tipo de tarea**, con tu correo; lo ven los gestores. No guarda lo que
  preguntas ni tu código.
- Con las **sugerencias mientras escribes** encendidas, cada vez que paras de escribir se envía el código de alrededor del cursor, trozos de
  archivos relacionados o abiertos y tus últimas ediciones, nunca los de archivos que pueden tener secretos.
- Tus **pulgares** se suman por tipo de tarea, sin tu nombre.
- **Leer el repositorio entero** envía todo su código a ese servidor y a su modelo, menos los archivos con posibles
  secretos. Se reconocen por el nombre, y las claves privadas también por el contenido.
- **Las contraseñas y claves escritas dentro del código** se cambian por algo como `HIDDEN_SECRET_1a2b3c_00001` antes de enviar
  nada, y se devuelven a su sitio en los cambios que propone. En las respuestas del chat ves lo que las sustituye. Encuentra
  las habituales: tipos de clave conocidos, cadenas de conexión y lo que se asigna a un nombre como `password` o `apiKey`. Es
  una **ayuda, no una garantía**. **Ocultar contraseñas y claves** lo apaga.
- Con **explorar el proyecto**, lo mismo vale para lo que el modelo busca y lee por su cuenta: esos archivos no los
  ve. Todo lo que consulta sale en el chat.
- El **Agente** ejecuta comandos en tu PC, con tu usuario, o [en un contenedor](#ejecutar-sus-comandos-en-un-contenedor). Con *Pedir permiso* no lanza ninguno sin tu sí. Con *Sin
  preguntar* rechaza los que parecen peligrosos, pero no puede reconocerlos todos. Trabaja en una copia que se borra al
  terminar.
- El agente puede **leer una página web** si se lo permites: ese sitio recibe la dirección pedida, y nada más tuyo se envía a
  propósito. Mira la dirección antes de permitirla: podría llevar algo dentro.
- Los cambios en archivos sensibles (CI, configuración, dependencias, `.vscode/`) nunca se aceptan por ti,
  tampoco con *Aplicar al momento*.
- Nunca se escribe fuera del repositorio, dentro de `.git` ni a través de enlaces simbólicos.
- Con un servidor que no sea de este mismo PC, solo se acepta `https://`.

## 19. Problemas frecuentes

**«El servidor está ocupado: esperando tu turno».** Otros han pedido antes que tú, o ya tienes varias peticiones a la vez. Sigue
solo; también puedes cancelarlo.

**«No conectado» o «No se puede llegar al servidor».** Revisa la **Dirección del servidor**, que el servidor esté
en marcha y que uses `https://` si no está en tu PC. Pulsa **¿Qué falla?** y lo mira por ti (ver
[Comprobar la conexión](#comprobar-la-conexión)).

**«El token de la API falta o no es correcto».** Pulsa **Guardar el token de la API…** y pega el que te dé tu
equipo. Si ya lo habías puesto, lo habrán cambiado en el servidor.

**«The request does not fit in the model's context».** Quita archivos del contexto o selecciona solo el fragmento
que importa: los modelos propios suelen admitir menos texto.

**Me pide iniciar sesión otra vez.** La sesión caducó o se revocó. Pulsa **Iniciar sesión con tu cuenta de
empresa**. En VS Code remoto (SSH, WSL, contenedores), VS Code trae el navegador de vuelta por el mismo puerto de tu
PC. Si no puede, te da un **código** para escribirlo en la página de tu empresa, si la empresa permite iniciar sesión así.

**No veo los colores.** Comprueba que encima del texto pone **Yo decido**. En VS Code, con el
autoguardado activado, los archivos sensibles se abren como diff (el panel lo dice). Si los colores son flojos para tu tema,
cámbialos (ver [Accesibilidad y temas](#17-accesibilidad-y-temas)).

**Las respuestas no aparecen poco a poco.** Tu servidor es anterior y no lo admite; la respuesta llega
entera al final. Pide que lo actualicen.

**La lectura del repositorio falla con un modelo local.** Lo más probable es que cada trozo de código no quepa en su
contexto. Pide que bajen `PATOLINK_GUIDE_CHARS` en el servidor; lo ya leído no se pierde.

**El agente dice «Sin probar».** No ha encontrado tests ni compilación, o dijiste que no a lanzarlos. Pon el comando en
**Comando de comprobación**.

**Los tests pasan en mi proyecto y fallan con el agente.** Suele faltar en la copia algo que Git ignora: un `.env`, un
archivo generado. Dile en el mensaje cómo generarlo.

**«Este servidor no ofrece el modo agente».** Es una versión antigua o está apagado (`PATOLINK_AGENT`).

**No aparece el chip del terminal (VS Code).** Necesita la integración del terminal con la shell (VS Code 1.93+,
activa por defecto en PowerShell, bash y zsh). Abre un terminal nuevo tras instalar la extensión.

**El panel dice que necesita WebView2 (Visual Studio).** Es el componente de Microsoft Edge que dibuja el panel; Windows 11 lo
trae. Instálalo desde [la página de WebView2](https://developer.microsoft.com/microsoft-edge/webview2) y vuelve a abrir el panel.

**«No hay tests ni compilación que lanzar».** Pon el comando en **Comando de comprobación**.

**Ctrl+I abre Copilot y no Patogramer (VS Code).** Copilot lo usa cuando está instalado. Usa clic derecho →
Patogramer → Preguntar aquí, o asígnale otro atajo.

**Alt+I o Alt+Y no hacen nada (Visual Studio).** Otra extensión puede usar esos atajos. Usa los botones o el clic derecho, o
asígnales otra combinación en **Opciones → Entorno → Teclado**.

**Al arrastrar un archivo no pasa nada (VS Code).** Mantén pulsada Mayús al soltarlo sobre la caja de mensaje.

**Guardé con cambios sin decidir.** En el aviso que sale, elige **Quedármelo todo y guardar** o **Descartar
todo y guardar**. Si ya lo cerraste, decide los cambios y vuelve a guardar.

---

*El icono del patito es «duck» de [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). Ver `ThirdPartyNotices.md`.*
