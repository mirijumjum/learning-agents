# DevFactory para Visual Studio: manual de usuario

*Versión 1.1 · [English version](manual.en.md)*

DevFactory es un asistente de programación dentro de Visual Studio. Le preguntas por tu código o le pides un
cambio; responde o te propone las modificaciones en un diff, y tú decides qué aplicar. Por detrás usa el
**servidor DevFactory** de tu empresa, que a su vez usa los modelos de **Palantir** o uno propio. Inicias sesión con
tu correo de empresa; las credenciales de los modelos se quedan en el servidor.

## Índice

1. [Instalar](#1-instalar)
2. [Primeros pasos](#2-primeros-pasos)
3. [El panel](#3-el-panel)
4. [Qué puede hacer](#4-qué-puede-hacer)
5. [El contexto: qué ven los agentes](#5-el-contexto-qué-ven-los-agentes)
6. [Revisar y aplicar una propuesta](#6-revisar-y-aplicar-una-propuesta)
7. [Revisar tus propios cambios](#7-revisar-tus-propios-cambios)
8. [Tareas completas en el servidor](#8-tareas-completas-en-el-servidor)
9. [Probarlo sin un modelo](#9-probarlo-sin-un-modelo)
10. [Ajustes y dónde se guardan](#10-ajustes-y-dónde-se-guardan)
11. [Seguridad y privacidad](#11-seguridad-y-privacidad)
12. [Problemas frecuentes](#12-problemas-frecuentes)
13. [Limitaciones conocidas](#13-limitaciones-conocidas)

---

## 1. Instalar

Necesitas Visual Studio 2022 **17.9 o posterior** en Windows, y Git para revisar tus cambios.

1. Consigue el instalador, `devfactory-visual-studio.vsix`. Te lo pasa tu equipo, o lo generas (más abajo).
2. Cierra Visual Studio.
3. Haz doble clic en el fichero y sigue el instalador.
4. Abre Visual Studio. Aparece el menú **Extensiones → DevFactory**.

**Actualizar:** los mismos pasos con el fichero nuevo. **Desinstalar:** **Extensiones → Administrar
extensiones → DevFactory → Desinstalar**.

### Generar el instalador

Necesitas el SDK de .NET 8 o posterior. Desde la carpeta raíz del repositorio, en PowerShell:

```powershell
.\dev.ps1 build visual-studio
```

El fichero queda en `dist\devfactory-visual-studio.vsix`.

## 2. Primeros pasos

### Conectar

1. Abre el panel: **Ver → Otras ventanas → Abrir el panel de DevFactory**.
2. En **Servidor**, escribe la dirección que te haya dado tu equipo, por ejemplo `https://devfactory.lan`.
   Para un servidor en tu mismo PC vale `http://localhost:8080`; para otras máquinas hace falta `https://`.
3. Pulsa **Conectar**.
4. Pulsa **Iniciar sesión con tu cuenta de empresa**. Se abre el navegador; entra con tu correo de empresa y vuelve a
   Visual Studio. El panel muestra «Conectado como…» con tu correo y qué modelos responden.

Deja marcado **Recordar la sesión en este PC** para no tener que entrar cada vez que abras Visual Studio.

### Tu primer cambio

1. Abre un archivo de código y selecciona una función.
2. Clic derecho → **DevFactory → Proponer un cambio…**
3. En el panel, escribe qué quieres, por ejemplo *«Comprueba que b no sea cero»*, y pulsa **Proponer**.
4. Mira el diff y pulsa **Aplicar**. El cambio entra en el editor **sin guardar**.
5. Guarda con Ctrl+S si te convence, o deshazlo con Ctrl+Z.

## 3. El panel

De arriba abajo:

| Parte | Para qué sirve |
|---|---|
| **Servidor** | Dirección, conexión e inicio de sesión |
| **Qué hacer** | La lista de modos (ver [sección 4](#4-qué-puede-hacer)) |
| **Contexto** | Los archivos que verán los agentes (ver [sección 5](#5-el-contexto-qué-ven-los-agentes)) |
| Caja de texto | Tu pregunta o instrucción. La línea de encima dice qué escribir en cada modo |
| Botón principal | Envía. Su nombre cambia con el modo: **Preguntar**, **Proponer**, **Revisar** o **Enviar la tarea** |
| **Cancelar** | Para la petición en marcha |
| **Empezar de nuevo** | Olvida la propuesta actual y parte de los archivos tal como están |
| Resultados | La respuesta, la propuesta con su diff, la revisión o el progreso de la tarea |
| **Tareas recientes** | Tus tareas en el servidor. **Actualizar la lista** la refresca y **Ver** abre una |
| Línea inferior | El estado de la última acción y los tokens que gastó |

## 4. Qué puede hacer

| Modo | Qué hace | ¿Cambia archivos? |
|---|---|---|
| **Preguntar** | Responde preguntas sobre tu código | No |
| **Proponer un cambio** | Cualquier cambio que describas | Propone |
| **Generar pruebas** | Pruebas para la selección o el archivo, con el framework que use el proyecto. El texto es opcional | Propone |
| **Corregir un error** | Describe el error o pega el mensaje del compilador o de la prueba | Propone |
| **Refactorizar** | Mejora la estructura sin cambiar el comportamiento | Propone |
| **Documentar** | Añade comentarios de documentación. El texto es opcional | Propone |
| **Revisar mis cambios sin confirmar** | Busca problemas en tus cambios de Git | No |
| **Tarea completa en el servidor** | Un programa nuevo con sus pruebas y su documentación | En el servidor |

### Desde los menús

**Clic derecho en el editor → DevFactory**, o **Extensiones → DevFactory**:

| Orden | Qué hace |
|---|---|
| **Preguntar sobre este código…** | Abre el panel, listo para tu pregunta |
| **Explicar la selección** | La explica al momento |
| **Proponer un cambio…** | Abre el panel, listo para tu instrucción |
| **Generar pruebas** | Empieza al momento |
| **Corregir un error…** | Abre el panel para que lo describas |
| **Documentar** | Empieza al momento |
| **Añadir este archivo al contexto** | Lo añade a la lista |
| **Revisar mis cambios sin confirmar** | Empieza al momento. Solo en **Extensiones → DevFactory** |
| **Nueva tarea completa…** | Abre el panel, listo para la tarea. Solo en **Extensiones → DevFactory** |

Funciona con cualquier lenguaje que uses en Visual Studio: C#, C++, Visual Basic, TypeScript, SQL y otros.

## 5. El contexto: qué ven los agentes

Ven **solo los archivos de la lista**, más la selección. No se envía nada más de tu solución.

- Las órdenes de los menús añaden el archivo abierto y toman su selección.
- **Archivo activo** añade el que tienes abierto en el editor.
- **Añadir…** abre un cuadro para elegir varios.
- **✕** quita un archivo y **Vaciar** los quita todos.
- **Quitar**, junto a la selección, envía el archivo entero sin destacar nada.

Los archivos se envían como están en el editor, también con lo que no hayas guardado. No se admiten los
binarios ni los de más de 400 KB. El servidor acepta 60 archivos y 400.000 caracteres por petición.

Todos los archivos tienen que ser del mismo repositorio. Si añades uno de otro, empieza una lista nueva.

> Si el cambio afecta a otros archivos, como una interfaz o sus pruebas, añádelos también. Los agentes no
> pueden cambiar bien lo que no ven.

## 6. Revisar y aplicar una propuesta

Cada archivo propuesto muestra qué le pasa, **CAMBIO**, **NUEVO** o **BORRAR**, y cuántas líneas se añaden y se
quitan.

| Botón | Qué hace |
|---|---|
| **Ver diff** | Muestra sus líneas: las añadidas en verde y las quitadas en rojo |
| **Aplicar** | Escribe el cambio en el editor, sin guardar |
| **Descartar** | Lo rechaza |
| **Aplicar todo / Descartar todo** | Lo mismo con todos los archivos pendientes |
| **Revisar la propuesta** | Otro agente busca errores antes de que apliques |

**Refinarla.** Después de una propuesta, escribe otra instrucción y pulsa **Refinar la propuesta**: la
siguiente parte de ella. Puede haber hasta 10 rondas. Para volver a empezar desde los archivos tal como están,
usa **Empezar de nuevo**.

**Al aplicar:**

- Un archivo cambiado queda sin guardar: Ctrl+Z lo deshace.
- Un archivo nuevo se crea en el disco. En proyectos con el formato antiguo (no SDK), añádelo tú con
  **Agregar → Elemento existente**.
- Un borrado pregunta antes, y el archivo va a la Papelera de reciclaje.
- Si el archivo cambió después de hacerse la propuesta, avisa antes de sobrescribir.
- Los archivos sensibles (`.github/`, `.env*`, `appsettings*`, `nuget.config`, `Directory.Build.*`, claves)
  muestran un aviso y piden confirmación.
- Cada archivo conserva sus finales de línea.

## 7. Revisar tus propios cambios

**Extensiones → DevFactory → Revisar mis cambios sin confirmar** envía las diferencias de Git del repositorio,
con los archivos nuevos incluidos, y lista lo que encuentra con su gravedad. Pulsa una ubicación para abrir el
archivo en esa línea.

Hace falta tener un archivo del repositorio abierto o en el contexto, para saber qué repositorio revisar. En
la caja de texto puedes decir en qué fijarse, por ejemplo *«solo seguridad»*, y enviarlo desde el panel.

Es una buena costumbre antes de cada commit. No sustituye a la revisión de otra persona.

## 8. Tareas completas en el servidor

Elige **Tarea completa en el servidor**, describe un programa pequeño y envíalo. Tarda varios minutos y el
panel muestra el progreso.

- La tarea **sigue en el servidor** aunque cierres Visual Studio. Luego la encuentras en **Tareas recientes**.
- **Cancelar** deja de seguirla; **Cancelar la tarea** para la tarea de verdad.
- **Abrir el resultado** descarga el código, las pruebas y la documentación, y abre la carpeta.

Las tareas completas crean programas nuevos en Python: no cambian tu solución. Para eso están los demás modos.

## 9. Probarlo sin un modelo

Esta extensión no tiene un modo demo propio, pero el servidor sí lo tiene. Necesitas Python 3.10 o posterior. Desde la carpeta raíz del repositorio:

```powershell
.\dev.ps1 setup server
```

```powershell
.\dev.ps1 serve
```

En el panel, pon `http://localhost:8080` y pulsa **Conectar**. En modo demo siempre propone la línea
`// changed by the demo` en el primer archivo: basta para ver todo el recorrido sin gastar nada.

## 10. Ajustes y dónde se guardan

| Qué | Dónde |
|---|---|
| Dirección del servidor, si se recuerda la sesión e idiomas de la documentación | `%APPDATA%\DevFactory\settings.json` |
| Tu sesión, cifrada para tu usuario de Windows | `%LOCALAPPDATA%\DevFactory\signin-*.bin` |
| Resultados de tareas descargados | `%LOCALAPPDATA%\DevFactory\jobs` |

- `Languages`, en `settings.json`, dice a qué idiomas se traduce la documentación de las tareas completas, por
  ejemplo `"en,fr"`. Edítalo con Visual Studio cerrado.
- La variable de entorno `DEVFACTORY_URL` fija la dirección del servidor la primera vez.
- `DEVFACTORY_API_TOKEN` se usa con servidores sin inicio de sesión de empresa, para pruebas. La extensión nunca lo guarda.

## 11. Seguridad y privacidad

- **No hay credenciales de los modelos en tu PC.** Entras en la página de tu empresa y la extensión nunca ve
  tu contraseña.
- Tu sesión se guarda cifrada, y solo si dejas marcado **Recordar la sesión**. **Cerrar sesión** la borra.
- Lo que envías va a **tu servidor DevFactory** y de ahí a su modelo (el de Palantir o uno local), y a ningún otro sitio.
- Mira la lista del contexto antes de enviar: esta extensión **no** pregunta antes de enviar un archivo con
  secretos.
- No se escribe nada fuera del repositorio, en `.git` ni a través de enlaces.
- Un servidor en otra máquina tiene que usar `https://`.

## 12. Problemas frecuentes

| Síntoma | Solución |
|---|---|
| «Cannot reach the DevFactory server» | Comprueba la dirección, que estés en la red de la empresa o en la VPN, y que el servidor esté en marcha |
| «Use https:// for a server on another machine» | `http://` solo vale para tu propio PC |
| Error de certificado | Tu PC no tiene instalado el certificado del servidor: pídelo a quien lo mantiene |
| «Vuelve a iniciar sesión» | El mensaje dice por qué. Si la sesión caducó, pulsa otra vez **Iniciar sesión con tu cuenta de empresa** |
| El navegador dice que no puede abrir 127.0.0.1 | Otro programa usa el puerto o se canceló el inicio de sesión. Prueba de nuevo |
| «Añade al menos un archivo al contexto» | Un cambio necesita al menos un archivo en la lista |
| «…no parece un archivo de texto o es demasiado grande» | Es binario o pasa de 400 KB |
| Error 403 | El servidor no tiene acceso al modelo. Avisa a quien lo mantiene |
| Error 429 | Se alcanzó el límite de uso de los modelos. Espera un minuto |
| DevFactory no sale en el clic derecho | Usa **Extensiones → DevFactory**: tiene las mismas órdenes |
| Las órdenes del menú están en gris | Pulsa antes dentro de un archivo de código |

Los mensajes que manda el servidor llegan en inglés.

## 13. Limitaciones conocidas

- El panel y los menús están solo en español.
- El diff se ve en el panel, no en la ventana de comparación de Visual Studio.
- Las respuestas llegan enteras, no a medida que se escriben.
- La propuesta se aplica por archivos, no cambio a cambio. La extensión de VS Code sí lo permite.
- **Aún no se ha probado dentro de Visual Studio contra modelos reales.** El núcleo tiene tests automáticos y
  el instalador se genera sin avisos.
