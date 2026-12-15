# 9. Extensión de Visual Studio: proponer y aplicar cambios con Foundry

Este capítulo sustituye a la «primera versión» de la extensión de Visual Studio de
[08-foundry-y-extensiones.md](08-foundry-y-extensiones.md) (8.8). La extensión ya no solo manda una
tarea y descarga un zip: trabaja **sobre el código que tienes abierto**, propone cambios, te enseña el
diff, los aplica en el editor y permite refinarlos. Habla **directamente con el servidor local**, que
llama a los modelos de Palantir Foundry, y **ningún secreto de Foundry queda en los PC ni en el
servidor**.

El código está en [`clients/visualstudio`](../../clients/visualstudio).

## 9.1 Qué hace

| Acción | Desde | Resultado |
|---|---|---|
| Preguntar sobre el código | Panel, o clic derecho → *DevFactory → Preguntar…* | Respuesta en el panel, con referencias `archivo:línea` |
| Explicar la selección | Clic derecho → *Explicar la selección* | Se ejecuta al momento |
| Proponer un cambio | Panel, o clic derecho → *Proponer un cambio…* | Lista de archivos cambiados, nuevos o borrados, con diff en color |
| Generar pruebas | Clic derecho → *Generar pruebas* | Propuesta con los archivos de prueba, en el framework que ya use el proyecto |
| Corregir un error | Pegas el error del compilador o de la prueba | Propuesta con la corrección y la causa |
| Refactorizar / documentar | Panel o clic derecho | Propuesta sin cambiar el comportamiento |
| Refinar | Escribes otra instrucción tras una propuesta | Nueva ronda que parte de la propuesta anterior |
| Aplicar | Por archivo o *Aplicar todo* | El cambio entra en el editor **sin guardar**: Ctrl+Z lo deshace |
| Revisar la propuesta | Botón en el panel | El agente revisor busca errores antes de que apliques |
| Revisar mis cambios | *Extensiones → DevFactory → Revisar mis cambios sin confirmar* | Envía el `git diff` y muestra hallazgos; clic en cada uno abre el archivo en esa línea |
| Tarea completa | Modo *Tarea completa* | El flujo de ocho agentes de siempre, con progreso, cancelar y «Abrir el resultado» |

Funciona con cualquier lenguaje que tengas en Visual Studio (C#, C++, VB, TypeScript, SQL...): los
agentes del asistente no están atados a Python, a diferencia del flujo de tarea completa.

## 9.2 «El secreto solo en Foundry»: cómo se consigue

```
 Visual Studio                 navegador               Foundry                    Servidor DevFactory
 ─────────────                 ─────────               ───────                    ───────────────────
 1. «Iniciar sesión» ───────►  página de login  ────►  usuario y contraseña /
                                                       SSO de la empresa
 2. ◄──── código (127.0.0.1) ◄─────────────────────────┘
 3. código + verificador PKCE ─────────────────────►  token del desarrollador
 4. petición + «Bearer <token del desarrollador>» ─────────────────────────────►  5. ¿Es válido? ──► Foundry
                                                                                  6. llama al modelo
                                                                                     con ESE token ──► Foundry
 7. ◄───────────────────────────────────── propuesta (archivos, diff) ───────────┘
```

| Credencial | Dónde está | Por qué es aceptable |
|---|---|---|
| Secreto de la aplicación de Foundry | **No existe**: la aplicación del IDE es un cliente público con PKCE | El login lo hace Foundry en su propia página; la extensión nunca ve la contraseña |
| Token de acceso del desarrollador (≈1 h) | En memoria de Visual Studio; viaja al servidor en cada petición por HTTPS | El servidor lo usa solo para esa petición y **no lo escribe nunca** (ni en `job.json` ni en los logs) |
| Token de renovación del desarrollador | Opcional, cifrado con DPAPI para tu usuario de Windows (`%LOCALAPPDATA%\DevFactory\foundry-*.bin`) | Es tuyo, no de la aplicación. Desmarca «Recordar la sesión» y no se guarda nada |
| Credenciales de Foundry del servidor | **Ninguna** en modo `user` | El servidor actúa siempre en nombre de quien pide |

Ventajas, además de no haber secreto que robar:

- **Quién pidió qué**: Foundry registra el uso de cada persona, y el servidor guarda el usuario en
  cada tarea. Cada desarrollador solo ve sus tareas.
- **Permisos reales**: si alguien no tiene acceso al modelo en Foundry, tampoco lo tiene en DevFactory.
- **Revocar a una persona** es quitarle el permiso en Foundry: no hay token compartido que cambiar.

### Lo que no es posible: tareas desatendidas sin ningún secreto

GitHub Actions y cualquier proceso **sin una persona delante** no pueden iniciar sesión en el
navegador. Para eso hace falta una credencial guardada en algún sitio. No hay forma de evitarlo;
las alternativas, de más a menos recomendable:

| Opción | Dónde queda el secreto | Cuándo elegirla |
|---|---|---|
| Modo `mixed`: el servidor tiene credenciales de servicio (client credentials) solo para las llamadas con `DEVFACTORY_API_TOKEN` | `/etc/devfactory/devfactory.env` en el servidor (root, 600), **nunca en GitHub ni en los PC** | Si queréis revisiones automáticas de PR |
| Sin automatización: solo el IDE (modo `user`) | En ningún sitio | Si la regla «solo en Foundry» es estricta |
| Lanzar la revisión desde el IDE (*Revisar mis cambios*) antes de abrir la PR | En ningún sitio | Cubre gran parte del valor de la revisión automática |

## 9.3 Paso 1: lo que hay que pedir al administrador de Foundry

En **Developer Console**, una aplicación nueva (distinta de la de client credentials, si la hay):

| Campo | Valor |
|---|---|
| Tipo de cliente | **Público** (sin secreto; usa PKCE) |
| Flujo | *Authorization code* |
| Redirect URI | `http://127.0.0.1:51789/callback` (se puede cambiar; debe coincidir con `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI`) |
| Scopes | `api:use-language-models-execute`, `api:admin-read` (para saber quién es el usuario) y, si existe, `offline_access` (para el token de renovación) |
| Operaciones permitidas (*client-allowed operations*) | Las del proxy de LLM y `getCurrent` de usuarios |
| Usuarios | Los desarrolladores del piloto, con acceso a los modelos elegidos en el Model Catalog |

Tres puntos que la documentación pública de Foundry **no confirma** y hay que probar en el paso 3:

1. Que acepte una redirección a `127.0.0.1` (lo normal en clientes de escritorio; si no, preguntar
   qué dirección local admite).
2. Que exista `offline_access`. Si no, todo funciona igual, pero cada desarrollador volverá a
   iniciar sesión cuando caduque el token (≈1 h).
3. Que `GET /api/v2/admin/users/getCurrent` funcione con `api:admin-read`. Si vuestra versión usa
   otra ruta, se cambia con `DEVFACTORY_FOUNDRY_WHOAMI_PATH`.

## 9.4 Paso 2: el servidor

Añadir a `/etc/devfactory/devfactory.env` (plantilla completa en
[`deploy/devfactory/server.foundry.env`](../../deploy/devfactory/server.foundry.env)):

```
DEVFACTORY_PROVIDER=foundry
DEVFACTORY_FOUNDRY_URL=https://<empresa>.palantirfoundry.com
DEVFACTORY_FOUNDRY_AUTH=user
DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID=<id de la aplicación pública>
# DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI=http://127.0.0.1:51789/callback
# DEVFACTORY_FOUNDRY_OAUTH_SCOPES=api:use-language-models-execute api:admin-read offline_access
# Sin FOUNDRY_CLIENT_ID / FOUNDRY_CLIENT_SECRET / FOUNDRY_TOKEN: el servidor no tiene secreto de Foundry.
```

| Variable | Por defecto | Para qué |
|---|---|---|
| `DEVFACTORY_FOUNDRY_AUTH` | `service` | `user`: solo tokens de los desarrolladores. `mixed`: además, `DEVFACTORY_API_TOKEN` para GitHub Actions con las credenciales del servidor |
| `DEVFACTORY_FOUNDRY_WHOAMI_PATH` | `/api/v2/admin/users/getCurrent` | Cómo se comprueba cada token (se guarda en caché 5 min, solo su huella SHA-256) |
| `DEVFACTORY_ASSIST_CONCURRENCY` | `4` | Peticiones del asistente a la vez (las tareas completas siguen yendo de una en una) |
| `DEVFACTORY_MAX_REQUEST_BYTES` | `4000000` | Tamaño máximo de una petición |
| `DEVFACTORY_MAX_CONTEXT_CHARS` | `400000` | Caracteres máximos de los archivos enviados |

El servidor se niega a arrancar si algo es inseguro: modo `user` sin `https://` hacia Foundry, o
escuchando en la red sin comprobar los tokens. Detrás de Caddy (HTTPS) como en
[03-instalacion.md](03-instalacion.md); **nunca** exponer el puerto 8080 sin TLS, porque el token del
desarrollador viaja en cada petición. La extensión solo admite `http://` hacia `localhost`.

## 9.5 La API nueva

Todas las rutas, salvo `/healthz` y `/v1/info`, piden `Authorization: Bearer <token>`.

| Ruta | Envía | Devuelve |
|---|---|---|
| `GET /v1/info` | | Modo de autenticación y, en modo `user`, cómo iniciar sesión en Foundry (URL, client id, scopes, redirect) |
| `GET /v1/whoami` | | `{"user", "auth", "provider", "models"}` |
| `POST /v1/assist/ask` | `{"question", "files": [{"path", "content"}], "selection"}` | `{"answer", "tokens"}` |
| `POST /v1/assist/propose` | `{"instruction", "kind": "edit\|tests\|fix\|refactor\|document", "files", "selection", "history": [{"instruction", "summary"}]}` | `{"summary", "changes": [{"path", "action": "modify\|create\|delete", "content", "diff"}], "tokens"}` |
| `POST /v1/assist/review` | `{"diff", "request", "files"}` | `{"summary", "findings": [{"path", "line", "severity", "message"}], "tokens"}` |
| `GET /v1/jobs` | | Tus últimas tareas (las de todos, con el token de servicio) |
| `POST /v1/jobs/{id}/cancel` | | Para una tarea en cola o en marcha |

Las peticiones del asistente **no escriben nada en el servidor**: los archivos llegan en la petición
y la propuesta vuelve en la respuesta. Las rutas que devuelve el modelo se comprueban (relativas, sin
`..`, sin `.git`) y, si su respuesta no se puede usar, se le pide una vez más explicándole por qué.

## 9.6 Paso 3: compilar e instalar la extensión

Requisitos: Visual Studio 2022 **17.9 o posterior** y el **SDK de .NET 8**
(`winget install Microsoft.DotNet.SDK.8`).

```powershell
cd clients\visualstudio
dotnet test DevFactory.VisualStudio.sln -c Release
dotnet build DevFactory.VisualStudio.sln -c Release
```

El instalador queda en
`src\DevFactory.VisualStudio\bin\Release\net8.0-windows8.0\DevFactory.VisualStudio.vsix`: doble clic,
cerrar Visual Studio cuando lo pida, y abrirlo de nuevo. Para repartirlo al equipo, basta una carpeta
compartida (o una galería privada de extensiones si ya tenéis una).

Para depurarla con F5 en una instancia experimental hace falta la carga de trabajo **Desarrollo de
extensiones de Visual Studio** en el *Visual Studio Installer*.

## 9.7 Paso 4: primer uso

1. *Ver → Otras ventanas → Abrir el panel de DevFactory* (queda junto al Explorador de soluciones).
2. Escribe la dirección del servidor (`https://devfactory.miempresa.local`) y pulsa **Conectar**.
3. Pulsa **Iniciar sesión en Foundry**: se abre el navegador con la página de Foundry; al terminar,
   la pestaña dice que puedes cerrarla. El panel muestra «Conectado como *tu usuario*».
4. Abre un archivo, selecciona una función, clic derecho → *DevFactory → Proponer un cambio…*,
   escribe qué quieres y pulsa **Proponer**.
5. Mira el diff de cada archivo (**Ver diff**), y **Aplicar**, **Descartar** o escribe otra instrucción
   y pulsa **Refinar la propuesta**.
6. Guarda con Ctrl+Mayús+S cuando estés conforme y compila o ejecuta las pruebas como siempre.

### Qué ven los agentes

Solo los archivos de la lista **Contexto** (y la selección): el archivo activo se añade solo; los
demás, con **Añadir…** o *Añadir este archivo al contexto*. Ese código **sale hacia Foundry**, con las
reglas de AIP de la empresa (8.1). No se envían archivos binarios ni de más de 400 KB.

### Protecciones al aplicar

- Las rutas se comprueban dos veces (servidor y extensión): nada fuera de la carpeta del repositorio,
  nada en `.git`, nada a través de enlaces.
- Si el archivo cambió desde que se hizo la propuesta (lo editaste o aplicaste otra), avisa antes de
  sobrescribir.
- Avisa antes de tocar archivos sensibles: `.github/`, `.env*`, `appsettings*`, `nuget.config`,
  `Directory.Build.*`, claves.
- Los cambios entran en el editor sin guardar (Ctrl+Z los deshace); los borrados van a la Papelera.
- Se conservan los finales de línea del archivo (CRLF o LF).

## 9.8 Probarlo sin Foundry

Con el modelo simulado y el servidor en tu PC (sin login, modo `service`):

```powershell
$env:DEVFACTORY_PROVIDER = "mock"; $env:DEVFACTORY_SANDBOX = "local"
devfactory serve
```

En el panel, servidor `http://localhost:8080` → **Conectar**. El modelo simulado siempre añade una
línea `// changed by mock` al primer archivo: sirve para ver el flujo completo (proponer, diff,
aplicar, refinar, revisar, tareas) sin gastar nada.

## 9.9 Estado

| Pieza | Estado |
|---|---|
| API del asistente, modo `user`/`mixed`, comprobación de tokens, privacidad de tareas, cancelar | Probados con tests automáticos contra un Foundry simulado (`tests/test_devfactory_assist.py`) |
| Biblioteca del cliente (login PKCE con redirección local, rotación del token de renovación, DPAPI, reglas de rutas, conflictos, refinado, diff) | 30 tests en `clients/visualstudio/tests`, incluido uno de extremo a extremo contra el servidor real con el modelo simulado |
| Extensión de Visual Studio | **Compila sin avisos** y genera el `.vsix`. La interfaz (XAML) se ha cargado y dibujado con WPF fuera de Visual Studio. **No probada aún dentro de Visual Studio** |
| Contra un Foundry real | **Sin probar**: falta la aplicación pública del paso 1 |
| Ubicación en el menú contextual del editor | Usa el grupo `IDG_VS_CODEWIN_TEXTEDIT`; si no aparece, los mismos comandos están en *Extensiones → DevFactory* |

## 9.10 Limitaciones conocidas y siguientes pasos

| Limitación | Por qué | Alternativa |
|---|---|---|
| El diff es el del panel, no la ventana de comparación de Visual Studio | Las extensiones fuera de proceso aún no tienen API para ella | Hacer la extensión «híbrida» (en proceso) solo para esa función, con `IVsDifferenceService` |
| La respuesta llega entera, sin ir escribiéndose | El proxy de Foundry no documenta *streaming* | Revisarlo cuando Foundry lo confirme |
| Los archivos nuevos no se añaden a proyectos de formato antiguo (`.csproj` no SDK) | Requiere la API de proyectos | Añadirlos a mano (*Agregar → Elemento existente*); en proyectos SDK no hace falta |
| La extensión de VS Code sigue la versión de 8.7 | | Portarla a esta misma API (`/v1/assist/*`) y al mismo login |
