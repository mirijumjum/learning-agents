# Servidor Patolink: manual de instalación y operación

*Versión 0.15.0 · [English version](manual.en.md)*

El servidor Patolink ejecuta los agentes que usan las extensiones de VS Code y Visual Studio. Recibe una
pregunta o una instrucción junto con unos archivos, llama a un modelo de lenguaje y devuelve una respuesta, una
propuesta de cambios o una revisión. El modelo puede ser uno de **Palantir Foundry** o **uno que corra en
vuestras propias máquinas**. Este manual es para quien lo instala y lo mantiene.

## Índice

1. [Cómo funciona](#1-cómo-funciona)
2. [Probarlo en tu PC](#2-probarlo-en-tu-pc)
3. [Instalarlo en un servidor](#3-instalarlo-en-un-servidor)
4. [Quién puede usarlo: el inicio de sesión de empresa](#4-quién-puede-usarlo-el-inicio-de-sesión-de-empresa)
5. [GitHub Actions: revisiones y pull requests](#5-github-actions-revisiones-y-pull-requests)
6. [Referencia de configuración](#6-referencia-de-configuración)
7. [Las tareas completas y el sandbox](#7-las-tareas-completas-y-el-sandbox)
8. [Línea de comandos y otros clientes](#8-línea-de-comandos-y-otros-clientes)
9. [API HTTP](#9-api-http)
10. [Operación diaria](#10-operación-diaria)
11. [Seguridad](#11-seguridad)
12. [Problemas frecuentes](#12-problemas-frecuentes)
13. [Qué está probado](#13-qué-está-probado)
14. [El bot de Microsoft Teams](#14-el-bot-de-microsoft-teams)

---

## 1. Cómo funciona

![Arquitectura](../../docs/img/architecture-es.png)

| Pieza | Qué hace | Red |
|---|---|---|
| `patolink` | La API con los agentes | Sin puertos abiertos; solo sale hacia el modelo y el inicio de sesión de la empresa |
| `caddy` | HTTPS para los PC de los desarrolladores | El único con puertos abiertos: el 443 y el 80, que redirige al 443 |
| `runner` | Runner autoalojado de GitHub Actions. Opcional | Sale hacia GitHub; llega a la API por la red interna |

`PATOLINK_MODE` decide qué modelos responden:

| Modo | Qué modelos | Qué hay que rellenar |
|---|---|---|
| `demo` | Ninguno: respuestas de ejemplo | Nada. Para comprobar la instalación |
| `palantir` | Los de Palantir Foundry, siempre con las mismas credenciales, las del servidor | Dirección, modelos y credenciales |
| `local` | Los vuestros: vLLM, LM Studio, llama.cpp, Ollama o cualquier servidor con la API de OpenAI | Su dirección y el nombre del modelo |

Hay dos tipos de trabajo:

- **Peticiones del asistente** (preguntar, proponer, revisar): se responden en la misma llamada. No
  escriben nada en el disco del servidor.
- **Tareas completas**: van a una cola, se ejecutan de una en una y dejan un resultado que se descarga
  (ver [sección 7](#7-las-tareas-completas-y-el-sandbox)).

## 2. Probarlo en tu PC

Necesitas Python 3.10 o posterior. Desde la carpeta raíz del repositorio, en PowerShell:

```powershell
.\dev.ps1 setup server
```

```powershell
.\dev.ps1 serve
```

Sin configurar nada, el servidor arranca en **modo demo**: nada sale de tu PC y no cuesta dinero. Las respuestas
son siempre las mismas, así que sirve para comprobar la instalación, no la calidad. En la extensión, pon el
servidor `http://localhost:8080` y pulsa **Conectar**.

### Con modelos reales, también en tu PC

1. Copia `server/deploy/config/patolink.env.example` a `server/.env`.
2. Pon `PATOLINK_MODE` en `palantir` o `local` y rellena su sección. Para un modelo local en este mismo PC,
   cambia la dirección a `http://127.0.0.1:11434/v1` (`host.docker.internal` solo existe dentro de Docker).
3. Prueba los ajustes desde la carpeta `server`: `.\.venv\Scripts\patolink --env-file .env check`.
4. Vuelve a ejecutar `.\dev.ps1 serve`: usa `server/.env` cuando existe.

El inicio de sesión de empresa es opcional mientras el servidor solo escuche en tu PC.

### Con Ollama, en un solo paso

```powershell
.\dev.ps1 local
```

Arranca Ollama, si no está en marcha, y el servidor; Ctrl+C para lo que haya arrancado. Las líneas de `server/.env` que empiezan por
`OLLAMA_` son para Ollama: `OLLAMA_MODELS` (la carpeta de los modelos) u `OLLAMA_CONTEXT_LENGTH` (`16384` si no lo pones).

### Elegir el modelo desde el editor

En un servidor que solo escucha en este PC, sin inicio de sesión ni token, **Conexión y modelo**, en el panel, cambia el modelo
sin reiniciar. Se guarda en `model.json`, en la carpeta de datos, y vale hasta que cambies el modelo en `server/.env`. La clave
de `server/.env` solo se envía a la dirección para la que se escribió.

> `server/.env` guarda secretos y no se sube nunca: `.gitignore` lo excluye.

### Sin el script de ayuda

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[anthropic,dev]"
.\.venv\Scripts\patolink serve
```

## 3. Instalarlo en un servidor

### 3.1 Qué hace falta

| Requisito | Detalle |
|---|---|
| Máquina | Sobra con 4 núcleos, 16 GB de memoria y 100 GB de disco si usas Palantir. Con un modelo local, la memoria y la GPU que pida ese modelo |
| Sistema | Ubuntu 22.04 o 24.04, o Debian 12 |
| Programas | Git, `openssl`, Docker Engine y el plugin `docker compose` |
| Red de entrada | Puerto 443 desde la red de los desarrolladores |
| Red de salida | HTTPS hacia el inicio de sesión de la empresa y, en modo `palantir`, hacia `<empresa>.palantirfoundry.com`. Para construir las imágenes: Docker Hub, PyPI y, con el runner, `ghcr.io` y los repositorios de Ubuntu |
| Red de salida, solo con runner | `github.com`, `api.github.com`, `*.actions.githubusercontent.com` |
| Nombre | Una entrada en el DNS interno, por ejemplo `patolink.lan` |
| Inicio de sesión | Una aplicación registrada en vuestro servicio de identidad ([sección 4](#4-quién-puede-usarlo-el-inicio-de-sesión-de-empresa)) |
| Modelos | Las credenciales de Palantir y los RID de los modelos, o un servidor de modelos en marcha |

### 3.2 Primera instalación

```bash
sudo git clone --branch feature/vscode-extension https://github.com/mirijumjum/learning-agents.git /opt/patolink
cd /opt/patolink/server/deploy
sudo ./scripts/install.sh
```

La primera ejecución crea los ficheros de configuración, genera el token de la API, prepara la carpeta de datos
(`/var/lib/patolink`), construye las imágenes y lo arranca todo **en modo demo**. Así compruebas la red y los
certificados antes de tocar ninguna credencial.

Después, elige los modelos y activa el inicio de sesión:

```bash
sudo nano .env                      # PATOLINK_DOMAIN: el nombre del servidor
sudo nano config/patolink.env     # el modo, su sección y el inicio de sesión de empresa
sudo ./scripts/install.sh
```

Antes de arrancar, el script ejecuta `patolink check`, que **prueba los ajustes de verdad**: contacta con el
servicio de inicio de sesión y pregunta algo a cada modelo. Si algo falla, dice qué es y no toca la versión que
esté en marcha. Se puede repetir las veces que haga falta: solo crea lo que falta.

También comprueba si el modelo principal sabe **usar las herramientas** con las que mira en el proyecto. La línea
`WARN  tools` dice qué falla y cómo arreglarlo. No impide arrancar: lo demás funciona igual.

#### Con Palantir

```ini
PATOLINK_MODE=palantir
PATOLINK_PALANTIR_URL=https://<empresa>.palantirfoundry.com
PATOLINK_PALANTIR_API=openai
PATOLINK_PALANTIR_MODEL_STRONG=<RID del modelo>
PATOLINK_PALANTIR_CLIENT_ID=<client id>
PATOLINK_PALANTIR_CLIENT_SECRET=<secreto>
```

El manual de Palantir Foundry (`docs/palantir-foundry/manual.es.md`) dice de dónde sale cada valor. Para una
primera prueba, un token fijo en `PATOLINK_PALANTIR_TOKEN` puede sustituir al client id y al secreto, pero
caduca.

#### Con un modelo local

Lo recomendado es **vLLM**, en una máquina Linux con GPU (en Windows, dentro de WSL), con Docker y el *NVIDIA
Container Toolkit*:

```bash
docker run -d --name vllm --restart unless-stopped --gpus all --ipc=host -p 8000:8000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen3-8B --served-model-name coder --max-model-len 32768 \
  --reasoning-parser qwen3 --enable-auto-tool-choice --tool-call-parser hermes \
  --api-key <clave-larga>
```

El modelo es un ejemplo: elige uno que quepa en la memoria de la GPU. En Patolink:

```ini
PATOLINK_MODE=local
PATOLINK_LOCAL_URL=http://host.docker.internal:8000/v1
PATOLINK_LOCAL_MODEL_STRONG=coder
PATOLINK_LOCAL_API_KEY=<clave-larga>
PATOLINK_MAX_OUTPUT_TOKENS=8000
```

`host.docker.internal` es el propio servidor, visto desde el contenedor. Si el modelo está en otra máquina, pon
la dirección de esa máquina.

- **Contexto.** `--max-model-len` es lo que cabe entre lo que se envía y la respuesta. Con 32768 tokens valen
  `PATOLINK_MAX_OUTPUT_TOKENS=8000` y `PATOLINK_GUIDE_CHARS=60000`. Si no pones ninguno, los dos se calculan con el contexto cuando el servidor de modelos lo dice (vLLM, u Ollama con el modelo ya cargado). El modo Agente agradece más contexto.
- **Herramientas.** Para buscar y leer en el proyecto, y para el modo Agente, el modelo tiene que admitir *tool
  calling*. vLLM necesita `--enable-auto-tool-choice` y el `--tool-call-parser` de ese modelo: `hermes` es el de
  Qwen3; su documentación dice el de los demás. `patolink check` comprueba que funciona.
- **Modelos que razonan** (Qwen3, DeepSeek-R1). Pon su `--reasoning-parser`: separa el razonamiento de la respuesta.
  Para que Qwen3 conteste antes, sin razonar, añade
  `--default-chat-template-kwargs '{"enable_thinking": false}'`.
- **Red.** Con `http://`, el código viaja sin cifrar entre Patolink y vLLM: ponlos en la misma máquina o en una red
  privada. No abras el puerto 8000 al resto: la clave solo protege las rutas `/v1`.

También sirven LM Studio, llama.cpp (con `--jinja` para las herramientas) y Ollama. Con Ollama, la dirección acaba en
`:11434/v1`, hay que hacer que escuche fuera de `127.0.0.1` (`OLLAMA_HOST=0.0.0.0`), subir su contexto
(`OLLAMA_CONTEXT_LENGTH`) y cerrar su puerto en el cortafuegos, porque no tiene contraseña.

#### Un modelo propio para completar código

El código sugerido al escribir necesita respuestas en menos de un segundo. Un modelo pequeño hecho para eso lo hace mejor y más barato que el
del chat, y sirve en todos los modos, también con Palantir:

```bash
docker run -d --name vllm-fill --restart unless-stopped --gpus all --ipc=host -p 8001:8000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen2.5-Coder-1.5B --served-model-name qwen-fill --max-model-len 8192 \
  --gpu-memory-utilization 0.2 --api-key <otra-clave>
```

```ini
PATOLINK_COMPLETION_MODEL=qwen-fill
PATOLINK_COMPLETION_URL=http://host.docker.internal:8001/v1
PATOLINK_COMPLETION_API_KEY=<otra-clave>
```

- Usa el modelo **base**, no el *Instruct*: es el que sabe rellenar un hueco. Las familias que sirven son Qwen-Coder, DeepSeek-Coder y
  StarCoder2.
- Si comparte la GPU con el otro modelo, tienen que caber los dos: baja también el `--gpu-memory-utilization` del primero.
- `patolink check` le pide completar una línea y dice cuánto ha tardado.
- La **siguiente edición** la sigue sugiriendo el modelo `fast`, porque no es rellenar un hueco.

**Si ya tenías el servidor con el nombre DevFactory:** los ajustes `DEVFACTORY_*` se siguen leyendo como `PATOLINK_*`, con un aviso al arrancar;
si están los dos, vale el nuevo. En un servidor con Docker, lo que hay que mover a mano es `config/devfactory.env` a `config/patolink.env`, en `.env` las
variables `DEVFACTORY_*` y la carpeta `/var/lib/devfactory`. En las métricas, `devfactory_` pasa a ser `patolink_`.

### 3.3 El certificado en los PC

Caddy crea su propia autoridad de certificación y cada PC tiene que confiar en ella. En el servidor:

```bash
sudo docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./patolink-ca.crt
```

Copia el fichero a cada PC y, en PowerShell:

```powershell
Import-Certificate -FilePath .\patolink-ca.crt -CertStoreLocation Cert:\CurrentUser\Root
```

Si la empresa tiene su propia autoridad de certificación, usa mejor un certificado suyo:
`config/Caddyfile` explica la línea que hay que cambiar, y en los PC no hay que instalar nada.

### 3.4 Comprobarlo

1. Desde un PC, abre `https://patolink.lan/healthz`. Tiene que responder `{"ok": true, ...}` sin aviso de
   certificado.
2. En la extensión, pon `https://patolink.lan`, pulsa **Conectar** e inicia sesión con tu cuenta de empresa.
3. Pregunta algo sobre un archivo abierto.

## 4. Quién puede usarlo: el inicio de sesión de empresa

Son dos cosas distintas, y a los desarrolladores solo les afecta la primera:

- **Quién eres**: cada desarrollador inicia sesión con su correo de empresa, en la página de la propia empresa.
- **El acceso a los modelos**: siempre el mismo, el del servidor. Nadie necesita una cuenta de Palantir ni ve sus
  credenciales.

![Inicio de sesión](../../docs/img/sign-in-es.png)

Funciona con cualquier servicio de identidad que tenga OpenID Connect y admita clientes públicos con PKCE:
Microsoft Entra ID (Microsoft 365), Okta, Keycloak y otros. **Google Workspace aún no está soportado**: sus
aplicaciones de escritorio exigen un secreto, y este inicio de sesión no usa ninguno.

### 4.1 Registrar la aplicación

Pide a quien gestione las cuentas de la empresa:

| Campo | Valor |
|---|---|
| Tipo de cliente | **Público** (nativo o de escritorio), sin secreto |
| Flujo | *Authorization code* con PKCE, y refresh tokens |
| Dirección de vuelta | `http://127.0.0.1:51789/callback` |
| Scopes | `openid email profile offline_access` |

En **Microsoft Entra ID**: *Registros de aplicaciones → Nuevo registro*, solo para cuentas de este directorio;
después, *Autenticación → Agregar una plataforma → Aplicaciones móviles y de escritorio*. Su formulario no admite
`http://127.0.0.1` (hay que escribirlo en el *Manifiesto*), así que es más fácil registrar
`http://localhost:51789/callback` y poner esa misma dirección en `PATOLINK_SIGNIN_REDIRECT_URI`.

### 4.2 Rellenar los ajustes

```ini
PATOLINK_SIGNIN_ISSUER=https://login.microsoftonline.com/<id del tenant>/v2.0
PATOLINK_SIGNIN_CLIENT_ID=<id de la aplicación>
PATOLINK_SIGNIN_EMAIL_DOMAINS=empresa.com
```

El issuer es la dirección que, seguida de `/.well-known/openid-configuration`, muestra los datos del servicio en
un navegador. No uses las direcciones compartidas de Entra (`common`, `organizations`): admiten cuentas de otras
empresas.

### 4.3 Qué comprueba el servidor

En cada petición: que el token lo firmó la empresa, que se emitió para esta aplicación, que no ha caducado y que
el correo es de uno de los dominios permitidos. No guarda ni el token ni ninguna contraseña. Cada desarrollador
ve solo sus tareas. Quien deja la empresa pierde el acceso al cerrarse su cuenta, como muy tarde cuando caduca su
token actual (normalmente, una hora).

### 4.4 Los gestores

Un gestor ve en su extensión cuánto ha gastado cada persona y en qué tareas, y puede cambiar o borrar las normas y
comandos que hayan escrito los demás. Pon sus correos, separados por comas, y aplica la configuración:

```ini
PATOLINK_MANAGERS=ana@empresa.com,luis@empresa.com
```

Los demás ven solo su propio gasto. En un servidor sin inicio de sesión ni token (el de tu PC), lo eres tú. El servidor
guarda, por día, persona y tipo de tarea, el número de mensajes y de tokens; nunca lo que se pregunta ni el código.
Avisa al equipo de que ese dato se recoge con su correo.

**Qué piensan de las respuestas.** En esa misma página el gestor ve cuántos 👍 y 👎 tiene cada tipo de tarea, primero los que tienen más
👎. El servidor solo guarda la suma por día y tipo de tarea: ni quién, ni qué se preguntó.

**Resumen de la semana.** Otra página para gestores: los últimos siete días comparados con los siete anteriores, quién ha gastado el 80 %
o más del límite de este mes, las valoraciones y para qué se ha usado.

**Cómo va el servidor.** Otra página para gestores: lo que hay en marcha y esperando, las peticiones y fallos de cada una de las últimas 24
horas, cuánto tarda cada tipo de tarea y cómo responde cada modelo. Empieza de cero al reiniciar el servidor y no lleva nombres.

**El límite de tokens.** En esa misma página, el gestor pone cuántos tokens al mes puede gastar cada persona: uno para todos y,
si hace falta, otro distinto para alguien (`0`: sin límite). Sin nada puesto, no hay límite. Quien llega recibe un aviso y no puede
usar los modelos hasta el día 1. El token del runner no tiene límite. Una petición ya empezada termina, así que alguien puede
pasarse un poco.

### 4.5 Programas que no pueden iniciar sesión

GitHub Actions y la línea de comandos usan `PATOLINK_API_TOKEN`, que genera `install.sh`. Quien lo tenga puede
usar el servidor y ver las tareas de todos: no lo repartas entre los desarrolladores.

| El servidor escucha en… | Qué exige |
|---|---|
| Solo tu PC | Nada. Si configuras el inicio de sesión o el token, los pide |
| La red, en modo `demo` | El inicio de sesión o el token de la API |
| La red, en modo `palantir` o `local` | El inicio de sesión de empresa. Sin él no arranca |

## 5. GitHub Actions: revisiones y pull requests

Opcional. El runner sale a GitHub a recoger el trabajo, así que no hay que abrir ningún puerto a Internet.

> Úsalo solo con repositorios **privados**. Un runner autoalojado ejecuta lo que digan los workflows.

1. En GitHub: **Settings → Actions → Runners → New self-hosted runner**, y copia el token de registro. Dura
   una hora.
2. En `config/runner.env`, pon `RUNNER_URL` (el repositorio o la organización) y `RUNNER_TOKEN`.
3. Ejecuta `sudo ./scripts/install.sh --with-runner`. Después puedes borrar `RUNNER_TOKEN`.
4. Copia los workflows que quieras de `server/deploy/github/workflows/` a `.github/workflows/` de vuestro
   repositorio.

| Workflow | Cuándo se ejecuta | Resultado |
|---|---|---|
| `patolink-review.yml` | Al abrir o actualizar una pull request. No en borradores ni forks | Un comentario con el resumen y comentarios en las líneas afectadas |
| `patolink-propose.yml` | A mano: **Actions → Patolink - propose → Run workflow** | Una rama `patolink/<número>` y una pull request en borrador |

Conviene saber:

- **No necesitan secretos en GitHub**: el runner ya tiene la dirección y el token del servidor.
- Para crear pull requests, activa **Settings → Actions → General → Allow GitHub Actions to create and
  approve pull requests**.
- GitHub no lanza otros workflows en las pull requests creadas con su token por defecto, así que la CI no
  se ejecutará sola en ellas. Para cambiarlo, usa el token de una GitHub App; los comentarios del workflow
  dicen dónde.
- Una pull request demasiado grande para el modelo se revisa **por partes**, hasta 10 (`--max-parts` en el workflow). El
  comentario nombra los archivos que se han quedado fuera o que no se han podido revisar.

## 6. Referencia de configuración

En un servidor van en `config/patolink.env`; en tu PC, en `server/.env`. Después de cambiarlas, ejecuta
`sudo ./scripts/install.sh` en `server/deploy`: los comprueba antes de reiniciar.

### Modelos

| Variable | Por defecto | Qué hace |
|---|---|---|
| `PATOLINK_MODE` | `demo` | `demo`, `palantir` o `local`. Los ajustes del otro modo pueden quedarse rellenos |
| `PATOLINK_PALANTIR_URL` | | `https://<empresa>.palantirfoundry.com` |
| `PATOLINK_PALANTIR_API` | `openai` | `openai` para modelos GPT, `anthropic` para Claude |
| `PATOLINK_PALANTIR_MODEL_STRONG` | | RID del modelo para código, tests y revisiones |
| `PATOLINK_PALANTIR_MODEL_FAST` | el potente | RID del modelo para documentación y traducciones |
| `PATOLINK_PALANTIR_MODEL_RESERVE` | | RID de otro modelo de Foundry, de la misma familia, que responde mientras falla alguno de los otros |
| `PATOLINK_PALANTIR_CLIENT_ID`, `PATOLINK_PALANTIR_CLIENT_SECRET` | | Credenciales de la aplicación de servicio. El token se pide y se renueva solo |
| `PATOLINK_PALANTIR_TOKEN` | | Un token fijo, en lugar de los dos anteriores. Si está puesto, es el que se usa |
| `PATOLINK_LOCAL_URL` | `http://127.0.0.1:8000/v1` | Dirección del servidor de modelos, hasta `/v1` (si falta, se añade) |
| `PATOLINK_LOCAL_MODEL_STRONG` | | Nombre del modelo para código, tests y revisiones |
| `PATOLINK_LOCAL_MODEL_FAST` | el potente | Nombre del modelo para documentación y traducciones |
| `PATOLINK_LOCAL_MODEL_RESERVE` | | Nombre de otro modelo vuestro, que responde mientras falla alguno de los otros |
| `PATOLINK_LOCAL_RESERVE_URL`, `PATOLINK_LOCAL_RESERVE_API_KEY` | los de `PATOLINK_LOCAL_URL` | Dónde está el modelo de reserva, si está en otro servidor de modelos, y su clave |
| `PATOLINK_LOCAL_API_KEY` | | Solo si el servidor de modelos la pide |
| `PATOLINK_REASONING_EFFORT` | | Nivel de razonamiento, si el modelo lo admite. `none` lo evita en algunos modelos locales |

### Inicio de sesión de empresa

| Variable | Por defecto | Qué hace |
|---|---|---|
| `PATOLINK_SIGNIN_ISSUER` | | Dirección del servicio de identidad. Vacía = sin inicio de sesión |
| `PATOLINK_SIGNIN_CLIENT_ID` | | Id de la aplicación registrada |
| `PATOLINK_SIGNIN_EMAIL_DOMAINS` | | Dominios de correo permitidos, separados por comas |
| `PATOLINK_MANAGERS` | | Correos de los gestores, separados por comas ([sección 4.4](#44-los-gestores)) |
| `PATOLINK_SIGNIN_REDIRECT_URI` | `http://127.0.0.1:51789/callback` | Tiene que coincidir con la de la aplicación |
| `PATOLINK_SIGNIN_SCOPES` | `openid email profile offline_access` | Sin `offline_access`, hay que volver a entrar cada vez que caduca el token |

### Servidor y límites

| Variable | Por defecto | Qué hace |
|---|---|---|
| `PATOLINK_ENABLED` | `true` | Con `false` rechaza trabajo nuevo sin parar el servidor |
| `PATOLINK_API_TOKEN` | | Token para el runner y la línea de comandos, de 24 caracteres o más. Lo genera `install.sh` |
| `PATOLINK_HOST`, `PATOLINK_PORT` | `127.0.0.1`, `8080` | Dónde escucha. Docker pone los suyos |
| `PATOLINK_DATA_DIR` | `workspace/patolink` | Carpeta de las tareas completas, el gasto (`usage.db`) y las normas del equipo (`team.json`). En Docker, `PATOLINK_DATA` en `.env` |
| `PATOLINK_ASSIST_CONCURRENCY` | `4` | Peticiones del asistente a la vez. Con un modelo local, no más de las que aguante |
| `PATOLINK_ASSIST_PER_PERSON` | `0` | Cuántas de esas pueden ser de la misma persona; las demás esperan. `0`: todas menos una. Necesita el inicio de sesión de empresa |
| `PATOLINK_KEEP_JOBS_DAYS` | `90` | Días que se guardan las tareas completas terminadas. Después se borran definitivamente. `0`: siempre |
| `PATOLINK_MAX_REQUEST_BYTES` | `4000000` | Tamaño máximo de una petición |
| `PATOLINK_MAX_CONTEXT_CHARS` | `400000` | Caracteres de todos los archivos de una petición |
| `PATOLINK_TOOLS` | `true` | Dejar que el modelo pida mirar en el proyecto del desarrollador (lo ejecuta su editor, nunca el servidor) |
| `PATOLINK_AGENT` | `true` | Ofrecer el modo Agente, que cambia archivos y lanza comandos en una copia del proyecto, en el PC del desarrollador. Necesita `PATOLINK_TOOLS` |
| `PATOLINK_VISION` | `false` | El modelo entiende imágenes: el Agente le envía una captura de la página que ha hecho. Sin esto, solo recibe los errores y el texto de la página |
| `PATOLINK_WEB_PAGES` | `true` | Dejar que el Agente lea páginas web, como documentación. Las lee el PC del desarrollador, nunca el servidor, y le pregunta por cada sitio |
| `PATOLINK_EXTENSIONS_URL` | | Dónde se descargan las extensiones (`https://…`): el enlace del aviso de versión nueva. Vacío: el aviso no lleva enlace |
| `PATOLINK_COMPLETIONS` | `true` | Dejar que las extensiones sugieran código mientras se escribe, con el modelo `fast`. Cada desarrollador lo enciende en la suya. Son muchas peticiones pequeñas: ponlo a `false` si el modelo no da abasto |
| `PATOLINK_COMPLETION_MODEL` | | Un modelo pequeño hecho para completar código, solo para eso. Vacío: lo hace el `fast` |
| `PATOLINK_COMPLETION_URL` | la de `PATOLINK_LOCAL_URL` | Dónde está ese modelo |
| `PATOLINK_COMPLETION_API_KEY` | | Su clave. La de `PATOLINK_LOCAL_API_KEY` solo se usa si la dirección también es esa |
| `PATOLINK_COMPLETION_FORMAT` | `auto` | Cómo marca el hueco: `qwen`, `deepseek`, `starcoder` o `auto` (por su nombre) |
| `PATOLINK_MCP_ALLOWED` | `*` | Los servidores MCP que puede usar el Agente. Por defecto, cualquiera: avisa al desarrollador y le pregunta. Para limitarlos, sepáralos por comas: el principio del comando (`npx -y @empresa/incidencias`) o de la dirección (`https://mcp.empresa.com`), o `none` para ninguno |
| `PATOLINK_DOCUMENTS` | `true` | Crear archivos de Excel, Word, PDF y PowerPoint cuando alguien los pide |
| `PATOLINK_DOCUMENTS_LOGO` | | El logo de la empresa, un PNG o JPEG de hasta 2 MB: va en la primera página de los Word y PDF, y en la portada de las presentaciones. Los Excel no lo llevan |
| `PATOLINK_DOCUMENTS_COLORS` | | Los colores de la empresa: primero el de los títulos y luego hasta seis para los gráficos. Por ejemplo, `#1F3A5F,#257DE0,#F47230`. Los que falten son los de Patolink |
| `PATOLINK_DOCX_TEMPLATE` | | Un `.docx` de la empresa, para el aspecto de los Word: sus estilos, encabezado, pie y página. Su texto no se copia, y el logo tiene que estar en él. En Docker, déjalo en la carpeta de datos, igual que el logo |
| `PATOLINK_PPTX_TEMPLATE` | | Un `.pptx` de la empresa, para el aspecto de las presentaciones. Sus diapositivas no se copian, y el logo tiene que estar en él. En Docker, déjalo en la carpeta de datos |
| `PATOLINK_TEAMS_SEARCH` | `false` | Dejar que el bot de Teams busque en SharePoint y OneDrive, con los permisos de quien pregunta ([sección 14](#14-el-bot-de-microsoft-teams)) |
| `PATOLINK_TEAMS_APP_ID`, `PATOLINK_TEAMS_TENANT_ID` | | La aplicación del bot de Teams y el inquilino de la empresa ([sección 14](#14-el-bot-de-microsoft-teams)). Vacío: no hay bot |
| `PATOLINK_TEAMS_CERTIFICATE`, `PATOLINK_TEAMS_LINK_URL` | los pone Docker | El `teams.pem` del bot y la dirección de este servidor en los PC, para los enlaces |
| `PATOLINK_GUIDE_CHARS` | `60000`, o menos si el contexto del modelo local es pequeño | Caracteres de código que se leen de una vez al leer un repositorio entero, y lo que puede traer cada mensaje al mirar en el proyecto (con Palantir, cuatro veces más). Tiene que caber en el contexto del modelo: `16000` para uno de 8k tokens, `60000` para uno de 32k |
| `PATOLINK_MAX_OUTPUT_TOKENS` | `16000`, o un cuarto del contexto del modelo local | Longitud máxima de una respuesta del modelo |
| `PATOLINK_MAX_TOKENS_PER_JOB` | `600000` | Tope de tokens por petición o tarea |
| `PATOLINK_REQUEST_TIMEOUT` | `1800` | Segundos que espera al modelo |
| `HTTPS_PROXY`, `NO_PROXY` | | Proxy corporativo |

### Tareas completas

| Variable | Por defecto | Qué hace |
|---|---|---|
| `PATOLINK_DOC_LANGUAGE` | `es` | Idioma de la documentación que escribe |
| `PATOLINK_TRANSLATE_TO` | `en` | Traducciones, separadas por comas: `es en fr de it pt ca eu gl nl pl ja zh` |
| `PATOLINK_MAX_FIX_ROUNDS` | `2` | Rondas de corrección cuando los tests fallan |
| `PATOLINK_SANDBOX` | `off` | `off`, `docker` o `local` (ver [sección 7](#7-las-tareas-completas-y-el-sandbox)) |
| `PATOLINK_SANDBOX_IMAGE` | `patolink-sandbox:latest` | Imagen donde se ejecutan los tests |
| `PATOLINK_SANDBOX_TIMEOUT` | `180` | Segundos que pueden tardar los tests |

## 7. Las tareas completas y el sandbox

Una tarea completa crea un **programa nuevo en Python** a partir de una descripción: un analista escribe los
requisitos; un programador, el código; tres agentes, los tests unitarios, de integración y de extremo a
extremo; y dos redactores y un traductor, la documentación. El resultado es un zip:

```text
task.txt       requisitos y criterios de aceptación. Léelo primero, sobre todo los supuestos
report.txt     estado, rondas, tokens usados y salida de los tests
project/       código, tests y documentación
```

| Estado | Significado |
|---|---|
| `passed` | Los tests generados pasan. Revísalo igualmente: un modelo escribió el código y los tests |
| `tests_failed` | Se agotaron las rondas de corrección |
| `not_executed` | El sandbox está apagado: los tests se escribieron, pero no se ejecutaron |

Ejecutar código escrito por un modelo es arriesgado, así que por defecto no se ejecuta. Con
`sudo ./scripts/install.sh --with-sandbox`, los tests corren en contenedores desechables sin red, con el
disco en solo lectura y con memoria, procesador y tiempo limitados.

> El sandbox da a la API acceso a Docker, **que equivale a ser root en el servidor**. Actívalo solo en una
> máquina dedicada. Sin él, todo lo de las extensiones funciona igual; solo quedan sin ejecutar los tests
> de las tareas completas.

## 8. Línea de comandos y otros clientes

Al instalar el servidor también tienes el comando `patolink`:

| Comando | Qué hace |
|---|---|
| `patolink check` | Prueba los ajustes de verdad: el inicio de sesión, cada modelo y las herramientas |
| `patolink serve` | Arranca el servidor |
| `patolink usage` | Lo que ha gastado cada persona, según los datos de este servidor. `--from`, `--to` y `--csv` |
| `patolink measure` | Da al agente tareas de ejemplo y dice cuántas resuelve. Se explica abajo |
| `patolink run "<tarea>"` | Ejecuta una tarea completa en este PC, sin servidor |
| `patolink submit "<tarea>" --wait` | La manda a un servidor, espera y descarga el resultado |
| `patolink document "<petición>"` | Pide a un servidor un Excel, un Word, un PDF o un PowerPoint. Se explica abajo |
| `patolink teams certificate`, `patolink teams package` | Preparan el bot de Teams ([sección 14](#14-el-bot-de-microsoft-teams)) |
| `patolink status <id>` | Muestra una tarea |
| `patolink fetch <id>` | Descarga una tarea terminada |

Delante de cualquiera, `--env-file <fichero>` carga la configuración de un fichero. `submit`, `document`, `status` y
`fetch` usan `PATOLINK_URL` y `PATOLINK_API_TOKEN`.

**Documentos.** Escribe qué quieres y añade lo que haga falta: datos (`.csv`, `.xlsx`) o textos (`.pdf`, `.docx`, `.txt`, `.md`):

```
patolink document "Un Excel con las ventas por región, con total y gráfico" --data ventas.csv
patolink document "Una presentación de cinco diapositivas para dirección" --data ventas.xlsx --format pptx
```

El modelo decide qué apartados, tablas y gráficos lleva, pero **las sumas las hace el programa**, con todas las filas. De una tabla
de más de 40 filas, el modelo solo ve las columnas, un resumen de cada una y las cinco primeras filas. Si le falta algo, pregunta en vez de inventarlo. El texto sí
lo escribe el modelo: si pone una cifra que no está en los datos ni en la petición, el comando avisa para que la revises.

**¿Cómo de bueno es el agente con vuestro modelo?** `patolink measure` le da ocho tareas pequeñas (buscar un fallo, escribir tests,
cambiar una función y todos sus usos…) y dice cuántas resuelve, en cuánto tiempo y con cuántos tokens. Lo comprueba un script, no el modelo.

```
patolink measure --repeat 3            # todas, tres veces: un modelo no siempre responde lo mismo
patolink measure --model fast          # con el modelo rápido
patolink measure find-cause fix-discount   # solo algunas; --list las enseña todas
patolink measure --compare             # lo que hizo cada modelo, uno al lado del otro
```

Sirve para elegir modelo, o después de cambiar las instrucciones del agente. Gasta tokens de verdad. **El código que escribe el modelo se
ejecuta en ese ordenador**, en una carpeta temporal y sin las claves del servidor, pero con tu usuario: lánzalo en una máquina de
pruebas. Las tareas están en `src/patolink/measure_tasks`; para añadir una, crea otra carpeta como esas. Mide la parte del servidor:
los ayudantes que escriben, las demostraciones y arrancar aplicaciones son de las extensiones y no se usan.

Sin Python instalado: `server/clients/patolink.ps1` hace lo mismo que `submit --wait` en PowerShell, y
`server/clients/patolink.http` tiene llamadas de ejemplo para el editor HTTP de Visual Studio.

## 9. API HTTP

Todas las rutas, salvo `/healthz`, `/v1/info` y las dos del bot de Teams (`/api/messages`, que comprueba la firma de Microsoft, y los enlaces de `/teams/files/`), necesitan `Authorization: Bearer <token>`.

| Ruta | Envías | Devuelve |
|---|---|---|
| `GET /healthz` | | Si está en marcha y cuántas tareas esperan |
| `GET /v1/status` | | Lo mismo que `/v1/metrics`, en JSON y con las últimas 24 horas, para la página de los gestores. Los mismos permisos |
| `GET /v1/metrics` | | Cómo va el servidor, en el formato de Prometheus. Solo gestores y el token de la API |
| `GET /v1/info` | | Qué modelos responden, cómo iniciar sesión y qué admite |
| `GET /v1/model` | | El modelo local, cómo está y los que tiene su servidor. Estas tres, solo en un servidor de este PC sin inicio de sesión |
| `POST /v1/model/find` | `url` | Los modelos de un servidor de modelos |
| `PUT /v1/model` | `url`, `strong`, `fast` | Usa otro modelo, sin reiniciar |
| `GET /v1/whoami` | | Tu usuario, si eres gestor y los modelos |
| `POST /v1/assist/ask` | `question`, `files`, `selection`, `guide` | `answer`, `tokens` |
| `POST /v1/assist/ask/stream` | Lo mismo | La respuesta a medida que se escribe, un objeto JSON por línea |
| `POST /v1/assist/agent/stream` | Lo de `ask/stream`, más `tools`, `external` y `environment` | Un paso del modo Agente, un objeto JSON por línea |
| `POST /v1/assist/agent/summary` | `question`, `steps` | `text`, `tokens`: lo que sustituye a los primeros pasos de una tarea que ya no cabe |
| `POST /v1/assist/propose` | `instruction`, `kind`, `files`, `selection`, `history`, `guide` | `summary`, `changes`, `tokens` |
| `POST /v1/assist/review` | `diff`, `request`, `files` | `summary`, `findings`, `tokens` |
| `POST /v1/assist/guide` | `part` (`area` u `overview`), `name`, `files` | `text`, `tokens`: una parte de la guía del proyecto |
| `POST /v1/assist/complete` | `path`, `before`, `after` | `text`, `tokens`: lo que va en el cursor |
| `POST /v1/documents` | `request`, `format` (`xlsx`, `pdf` o `pptx`; si falta, lo que diga la petición), `data` | `name`, `media_type`, `content_base64`, `check`, `written`, `tokens`; o solo `question`, si falta algo para hacerlo |
| `POST /v1/feedback` | `kind`, `good` (`true`, `false` o `null`), `before` | Cuenta una valoración, o quita la de `before` |
| `GET /v1/usage?from=…&to=…` | Días como `2026-01-31` | Tus tokens, por día y tipo de tarea |
| `GET /v1/usage/team?from=…&to=…` | Lo mismo; `format=csv` para una hoja de cálculo | Los de cada persona. Solo gestores |
| `GET /v1/usage/summary?to=…` | El último día de los siete; sin él, hoy | El resumen de la semana. Solo gestores |
| `PUT /v1/usage/limits` | `user` (vacío: todos), `tokens` (`0`: sin límite; `null`: lo quita) | Pone el límite al mes. Solo gestores |
| `GET /v1/team` | | Las normas y comandos del equipo |
| `PUT /v1/team/{kind}/{name}` | `text`, `project`, `mode`, `new` | Guarda una norma (`rule`) o un comando (`command`) |
| `DELETE /v1/team/{kind}/{name}` | | La borra |
| `POST /v1/jobs` | `prompt`, `languages` | El `id` de la tarea en cola |
| `GET /v1/jobs` | | Tus últimas 50 tareas |
| `GET /v1/jobs/{id}` | | Estado, progreso y resultado |
| `POST /v1/jobs/{id}/cancel` | | La cancela |
| `GET /v1/jobs/{id}/artifacts.zip` | | El resultado |

**Herramientas.** `ask/stream` y `propose` admiten además `tools`, los nombres de las que sabe ejecutar el editor. Si
el modelo quiere usarlas, en vez de la respuesta llega `calls`: `[{"id", "name", "arguments"}]`. El editor las
ejecuta en el PC y repite la petición añadiendo a `steps` un `{"text", "calls", "results": [{"id", "text"}]}` por cada
ronda. Con `last: true` el modelo ya no puede pedir más, y `opened` lleva los archivos que leyó enteros, para que
pueda cambiarlos. El servidor no guarda nada entre peticiones. Las herramientas están en `patolink/tools/catalog.py`.

**Esperar.** Cuando hay otros delante, las dos rutas que responden por líneas envían `{"waiting": true}`, y `{"waiting": false}`
cuando llega el turno. Las demás rutas del asistente también lo hacen si la petición acepta `application/x-ndjson`: entonces la
respuesta es `{"result": {…}}` o `{"error": "…", "status": n}`, en la última línea. Sin eso, la respuesta es un solo objeto
JSON, como siempre. Con `"stream": true`, `propose` envía además lo que el modelo va escribiendo, `{"delta": "…"}`, y
`{"again": true}` si tiene que empezar de nuevo.

**Documentos.** `data` lleva hasta 5 archivos: `{"name": "ventas.csv", "content": "…"}` o, para Excel, PDF y Word,
`{"name": "ventas.xlsx", "content_base64": "…"}`. Entre todos, hasta 50.000 filas, y cada texto hasta 500 páginas. De un texto largo, el modelo recibe el principio y las partes con las
palabras de la petición. Un PDF escaneado no tiene texto y no se puede leer. `check` son las cifras que ha escrito el modelo y no están en los
datos ni en la petición. Para cambiar un documento, envía en `previous` el `written` que llegó con él. El servidor no guarda ni los datos ni el documento. En el gasto se cuenta como `office`.

**Agente.** `agent/stream` funciona igual, con herramientas que además actúan (`edit_file`, `run_command`, `run_check`…), hasta
120 rondas. `external` describe las de los servidores MCP del desarrollador: `[{"name", "description", "parameters"}]`.
El servidor no ejecuta ninguna: la extensión lo hace todo y es quien pide permiso. Con un modelo que no sabe usar
herramientas responde 400.

Todas las peticiones del asistente admiten `project` (el nombre del proyecto, para sus normas) y `activity` (`commit`, `pr` o
`helper`: con qué se cuenta su gasto). Con `propose_plan` entre las herramientas del agente, el modelo enseña su plan antes de
empezar.

`guide` es texto opcional con lo que ya se sabe del proyecto. `kind` es `edit`, `tests`, `fix`, `refactor` o `document`. Cada archivo es
`{"path": "src/Calc.cs", "content": "..."}`, hasta 60 por petición. Un ejemplo, con el servidor en marcha en
tu PC en modo demo:

```powershell
$body = @{ question = "¿Qué hace?"; files = @(@{ path = "a.py"; content = "print(1)" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:8080/v1/assist/ask -ContentType "application/json; charset=utf-8" -Body $body
```

| Error | Significado |
|---|---|
| 400 | La petición no es válida; el mensaje dice por qué |
| 401 | Falta iniciar sesión, o la sesión caducó o se rechazó |
| 403 | El servicio de modelos no deja al servidor usar ese modelo, o eso es solo para los gestores |
| 413 | La petición es demasiado grande, no cabe en el contexto del modelo o agotó sus tokens |
| 429 | Has gastado tus tokens del mes o el límite de uso del servicio de modelos, o ya hay 20 tareas esperando |
| 502 | El modelo o el inicio de sesión fallaron o no se pudo contactar con ellos, o la respuesta no se puede usar |
| 503 | Los agentes están apagados o falta un ajuste |

## 10. Operación diaria

Desde `server/deploy`:

| Tarea | Orden |
|---|---|
| Estado | `sudo ./scripts/status.sh` |
| Registros | `sudo docker compose logs -f patolink` (o `caddy`, `runner`) |
| Actualizar | `sudo ./scripts/update.sh`: hace una copia, descarga el código, reconstruye y reinicia |
| Copia de seguridad | `sudo ./scripts/backup.sh`: la deja en `/var/backups/patolink` y conserva las 14 últimas |
| Probar los ajustes | `sudo docker compose run --rm --no-deps patolink check` |
| Aplicar una configuración nueva | `sudo ./scripts/install.sh` |
| Parada de emergencia | `sudo docker compose stop patolink` |
| Solo rechazar trabajo nuevo | `PATOLINK_ENABLED=false` y `sudo docker compose up -d` |

**Una versión nueva de las extensiones.** El servidor lleva la versión de cada una y qué trae de nuevo
(`src/patolink/releases.json`), y el editor de quien tenga una anterior enseña un aviso. Así que, después de actualizar el servidor,
deja los instaladores nuevos donde diga `PATOLINK_EXTENSIONS_URL`. Quien publica una versión cambia también ese fichero: un test
falla si no coincide con las extensiones.

**Copia diaria.** Añade esta línea con `sudo crontab -e`:

```text
0 2 * * * /opt/patolink/server/deploy/scripts/backup.sh
```

La copia contiene las tareas, el gasto y las normas del equipo, la configuración (con sus secretos) y los certificados de Caddy. Guárdala con
el mismo cuidado que el servidor.

**Restaurar.** Extrae `patolink-<fecha>.tar`. Después, extrae `data.tgz` en la carpeta de datos y
`config.tgz` en `server/deploy`, y ejecuta `install.sh`. `caddy-data.tgz` va en el volumen
`patolink_caddy-data`; sin él, Caddy crea una autoridad nueva y hay que volver a instalar su certificado en
los PC.

**Reinicios.** La tarea en marcha se pierde y queda marcada como error. Las que esperaban se conservan
y se ejecutan después.

**Tareas antiguas.** Las tareas completas terminadas se borran definitivamente a los 90 días, al arrancar el servidor y una vez
al día. Cámbialo con `PATOLINK_KEEP_JOBS_DAYS` **antes de actualizar** si quieres conservar las más antiguas: `0` las guarda
todas.

**Cómo va.** `GET /v1/metrics` tiene, por tipo de tarea, cuántas peticiones ha habido y cómo han acabado, cuánto han tardado y
esperado; por modelo, sus llamadas, fallos y tiempo; y lo que hay ahora en marcha y esperando. Prometheus lo lee con el
token de la API (`authorization: credentials_file`), o un gestor con su sesión. No lleva nombres, preguntas ni código. Empieza de
cero cuando se reinicia el servidor. Los gestores lo ven también en su extensión, en **⋯ → Cómo va el servidor**.

**Cuando el modelo falla.** Con un modelo de reserva (`PATOLINK_PALANTIR_MODEL_RESERVE` o `PATOLINK_LOCAL_MODEL_RESERVE`),
una petición que encuentra el habitual caído, saturado o sin responder pasa al de reserva, y las demás también durante un minuto.
Siempre es del mismo modo: un servidor con un modelo local **nunca envía nada a Palantir** porque su modelo esté caído. Una
respuesta que ya se estaba escribiendo no se repite: esa petición falla.

## 11. Seguridad

| Riesgo | Protección |
|---|---|
| Alguien roba las credenciales de Palantir | Están en un único fichero del servidor con permisos 600. Nunca llegan a los PC, a GitHub, a los registros ni a las respuestas |
| Alguien de la red usa la API | HTTPS e inicio de sesión de empresa, o el token de la API |
| Alguien de internet llega al servidor por el bot de Teams | Entra por otro puerto, que solo admite `/api/messages`. Cada mensaje lleva una firma de Microsoft, y se comprueba antes de leerlo |
| Tokens viajando sin cifrar | Solo Caddy abre puertos, y solo para HTTPS |
| Un desarrollador ve el trabajo de otro | Cada uno lista solo sus tareas y su gasto |
| Un modelo propone escribir donde no debe | Las rutas se comprueban en el servidor y otra vez en la extensión: nada fuera del repositorio ni en `.git` |
| Instrucciones maliciosas dentro del código | En el servidor los modelos solo devuelven texto, que revisa una persona. En el PC, el modo Agente trabaja en una copia y pide permiso para cada cambio y comando |
| Un desarrollador deja al Agente sin preguntar | Rechaza los comandos que parecen peligrosos, pero **no es un aislamiento**: los comandos se ejecutan con su usuario, salvo que el desarrollador elija un contenedor para ellos en la extensión. `PATOLINK_AGENT=false` quita el modo a todos |
| El Agente manda datos a programas externos | Avisa y pregunta antes de usar cada herramienta, salvo en *Sin preguntar*. `PATOLINK_MCP_ALLOWED` limita los servidores MCP. Lo comprueba la extensión: es una norma para los desarrolladores, no una barrera |
| Una página web engaña al Agente, o se lleva datos en la dirección | Cada sitio necesita el sí del desarrollador, que ve la dirección entera, también en *Sin preguntar*. Se lee sin credenciales y se marca como datos para el modelo. `PATOLINK_WEB_PAGES=false` lo quita. No es una barrera frente a los comandos que lanza el Agente |
| Alguien escribe una norma dañina | Las normas van en las instrucciones de todo el equipo. Cada una lleva el correo de su autor y cualquiera las puede leer; un gestor puede cambiarla o borrarla |
| Un workflow llega a las credenciales de Palantir | El runner recibe solo el token de la API y no tiene acceso a Docker |
| Gasto descontrolado | Los gestores ven quién gasta cuánto. Tope de tokens por petición, pocas a la vez, repartidas entre las personas, y una cola de 20 tareas |
| Una contraseña escrita dentro del código llega al modelo | Las extensiones cambian lo que lo parece antes de enviarlo. Es una ayuda, no una barrera: no las reconoce todas. Las tareas completas y GitHub Actions no lo hacen |

El servidor **se niega a arrancar** si escucha en la red sin comprobar quién llama, o con el sandbox `local`.

Ten en cuenta que en modo `palantir` **el código que envías sale de la red de la empresa** hacia Foundry, con las
condiciones de vuestro contrato: consigue el visto bueno de seguridad antes de usarlo con código interno. En modo
`local` no pasa de vuestro servidor de modelos.

## 12. Problemas frecuentes

| Síntoma | Causa probable y solución |
|---|---|
| `WARN  tools` en la comprobación, o `<tool_call>` escrito en el chat | El modelo no usa bien las herramientas. La línea `WARN` dice qué cambiar; `PATOLINK_TOOLS=false` las quita |
| «Fix config/patolink.env and run this script again» | La comprobación falló. La línea `FAIL`, o el error de encima, dice qué cambiar |
| «`PATOLINK_…` is no longer used» | Los ajustes son de una versión anterior. El mensaje dice el nombre nuevo |
| Aviso de certificado en un PC | No tiene instalado el certificado de Caddy ([sección 3.3](#33-el-certificado-en-los-pc)) |
| «The company sign-in service cannot be used» | El issuer está mal o no hay salida hacia él. Abre `<issuer>/.well-known/openid-configuration` desde el servidor |
| La página de inicio de sesión da un error de redirección | La dirección de la aplicación no coincide con `PATOLINK_SIGNIN_REDIRECT_URI` |
| «… is not a company account» | El dominio del correo no está en `PATOLINK_SIGNIN_EMAIL_DOMAINS` |
| «El servicio de inicio de sesión no envió el token de identidad» | Falta `openid` en `PATOLINK_SIGNIN_SCOPES` |
| 403 | La aplicación de servicio de Palantir no tiene acceso a ese modelo |
| No se puede contactar con el servicio de modelos | `palantir`: revisa el cortafuegos o define `HTTPS_PROXY`. `local`: comprueba que está en marcha y que escucha más allá de `127.0.0.1` ([sección 3.2](#32-primera-instalación)) |
| 413 «does not fit in the model's context» | Envía menos archivos, baja `PATOLINK_MAX_OUTPUT_TOKENS` o sube `--max-model-len` en vLLM |
| 502 «The model's answer could not be used» | La respuesta se cortó. Envía menos archivos o sube `PATOLINK_MAX_OUTPUT_TOKENS` |
| «Install the extra» | Los modelos Claude necesitan el extra `anthropic`: `pip install -e ".[anthropic]"` (la imagen de Docker ya lo trae) |
| El workflow se queda en *Queued* | El runner está parado o le falta la etiqueta `patolink`: **Settings → Actions → Runners** |

## 13. Qué está probado

| Pieza | Estado |
|---|---|
| API, inicio de sesión, límites, tareas y los tres modos | Tests automáticos con un Palantir, un servidor de modelos y un servicio de identidad simulados |
| Documentos | Tests automáticos, y archivos de ejemplo abiertos en Excel, Word y PowerPoint. **Aún sin probar con un modelo real** |
| El bot de Teams | Tests automáticos contra un Microsoft simulado, y la app validada con el esquema oficial. **Aún sin probar en un Teams real** |
| Revisión y pull request desde GitHub Actions | Tests automáticos contra la API real y un GitHub simulado |
| Ficheros de Docker, workflows y scripts | Comprobadas la coherencia y la sintaxis. **Aún sin ejecutar en una máquina con Docker** |
| Un Palantir, un modelo local y un inicio de sesión de empresa reales | **Aún sin probar**: `patolink check` es la primera prueba con los vuestros |

Haz la primera instalación en una máquina de pruebas y sigue la [sección 3.4](#34-comprobarlo) antes de
abrirlo al equipo. Para ejecutar los tests: `.\dev.ps1 test server`.

## 14. El bot de Microsoft Teams

En el chat personal con el bot, cualquiera de la empresa puede preguntar o pedir un Excel, un Word, un PDF o un PowerPoint, y enviarle datos
(`.csv`, `.xlsx`) o textos (`.pdf`, `.docx`, `.txt`, `.md`). No hace falta instalar nada en el PC. Usa los mismos modelos y límites que las extensiones, y el gasto se apunta a la misma persona.

Los mensajes, los archivos y las respuestas pasan por Teams, que es de Microsoft, aunque el modelo sea local. Compruébalo con quien lleve la protección de datos.

**Qué hace falta:** un administrador de Microsoft 365, una suscripción de Azure (los mensajes de Teams son gratis), un nombre público, como
`bot.empresa.com`, y que IT abra un puerto.

1. **Certificado.** `patolink teams certificate` crea `teams.pem` (secreto, para el servidor) y `teams.cer` (público). Dura un año.
2. **Aplicación.** En [Entra](https://entra.microsoft.com), registra una aplicación de un solo inquilino y sube `teams.cer` en **Certificados y secretos**.
   Apunta el id de la aplicación y el del inquilino.
3. **Bot.** En el portal de Azure, crea un **Azure Bot** de tipo *Single Tenant* con esa aplicación. En **Configuración**, el extremo de mensajería es
   `https://bot.empresa.com/api/messages`. En **Canales**, añade Microsoft Teams.
4. **Servidor.** Copia `teams.pem` en `server/deploy/config`. Rellena `PATOLINK_TEAMS_APP_ID` y `PATOLINK_TEAMS_TENANT_ID` en `config/patolink.env`, y
   `PATOLINK_TEAMS_DOMAIN` en `.env`. Después, `sudo ./scripts/install.sh --with-teams`, que también prueba el certificado.
5. **Red.** IT apunta el nombre público a la empresa y lleva su puerto 443 **al 8443 de este servidor, nunca al 443**. En el 8443 solo se admiten los
   mensajes del bot; el 443 es el de los PC y tiene todo lo demás. El servidor necesita salir a `login.microsoftonline.com`,
   `login.botframework.com`, `smba.trafficmanager.net`, `*.sharepoint.com` y Let's Encrypt.
6. **App.** Con los dos ids en las variables de entorno, o en un fichero con `--env-file`:
   `patolink teams package --company "Empresa" --website https://… --privacy https://… --terms https://…`. Sube el `.zip` en el centro de administración de
   Teams, o en Teams, en **Aplicaciones → Administrar aplicaciones**, si se permiten las personalizadas.

**Los documentos** se entregan con un enlace a este servidor, que dura una hora y **solo se abre desde la red de la empresa o su VPN**. Quien tenga el enlace puede
descargarlo. Si se reinicia el servidor, deja de funcionar.

**Buscar en SharePoint y OneDrive** (opcional). Cuando la respuesta estará en un documento de la empresa, el bot lo busca, lee hasta cuatro y da sus enlaces.
Busca **como la persona que pregunta**: nadie encuentra lo que no podía abrir ya. Lee `.docx`, `.pdf`, `.xlsx`, `.csv`, `.txt` y `.md`. Lo que lee va al modelo, igual que los
archivos que le envían. Para activarlo, en la aplicación de Entra:

1. **Permisos de API:** añade *Microsoft Graph → Delegados → `Files.Read.All`* y da el **consentimiento de administrador**. Nunca el de tipo *Aplicación*.
2. **Exponer una API:** el URI de id. de aplicación es `api://botid-<id de la aplicación>`. Añade el ámbito `access_as_user` y autoriza para él a los clientes de Teams:
   `1fec8e78-bce4-4aaf-ab1b-5451cc387264` (PC y móvil) y `5e3ce6c0-2b1f-4285-8d4b-75ee78787346` (web).
3. **Manifiesto:** `requestedAccessTokenVersion` vale `2`.
4. **Servidor:** `PATOLINK_TEAMS_SEARCH=true`, y tiene que llegar a `graph.microsoft.com`. Haz otra vez el paquete (paso 6) con `--search` y una versión mayor.

> La búsqueda solo se ha probado con un simulador de Microsoft. Sus guías describen el inicio de sesión con una *conexión OAuth* de Azure Bot, y aquí el bot prescinde
> de ella: pruébala antes con un grupo pequeño. Si Teams no da el permiso, el bot lo dice y no busca.

**Qué recuerda:** la conversación y sus archivos, dos horas desde el último mensaje y solo en memoria. Con *nuevo* los olvida.

**A quién responde:** a las personas del inquilino con un correo de `PATOLINK_SIGNIN_EMAIL_DOMAINS`. No responde a invitados, y en grupos y canales
solo dice que se le escriba en privado.

> **Antes del 1 de marzo de 2027** hay que publicar otra vez la app. Desde ese día, Microsoft exige un permiso para leer archivos (`File.ReadSelected.User`)
> que Teams no admite hasta el 15 de enero. Repite el paso 6 a partir de esa fecha con una versión mayor, `--app-version 1.1.0`: el permiso se añade solo.

**Si no responde:** mira `docker compose logs patolink`. Si no hay nada al escribirle, los mensajes no llegan: revisa la red y el extremo de mensajería. Un
`rejected a request` indica que el id de la aplicación no coincide. `docker compose logs teams-gateway` dice si falló el certificado público.
