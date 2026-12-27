# Servidor DevFactory: manual de instalación y operación

*Versión 0.7.0 · [English version](manual.en.md)*

El servidor DevFactory ejecuta los agentes que usan las extensiones de VS Code y Visual Studio. Recibe una
pregunta o una instrucción junto con unos archivos, llama a un modelo y devuelve una
respuesta, una propuesta de cambios o una revisión. El modelo puede ser vuestro, servido con **vLLM** en una
máquina con GPU, o de **Palantir Foundry**. Este manual es para quien lo instala y lo mantiene.

## Índice

1. [Cómo funciona](#1-cómo-funciona)
2. [Probarlo en tu PC](#2-probarlo-en-tu-pc)
3. [Instalarlo en un servidor](#3-instalarlo-en-un-servidor)
4. [Quién puede usarlo: modos de autenticación](#4-quién-puede-usarlo-modos-de-autenticación)
5. [GitHub Actions: revisiones y pull requests](#5-github-actions-revisiones-y-pull-requests)
6. [Referencia de configuración](#6-referencia-de-configuración)
7. [Las tareas completas y el sandbox](#7-las-tareas-completas-y-el-sandbox)
8. [Línea de comandos y otros clientes](#8-línea-de-comandos-y-otros-clientes)
9. [API HTTP](#9-api-http)
10. [Operación diaria](#10-operación-diaria)
11. [Seguridad](#11-seguridad)
12. [Problemas frecuentes](#12-problemas-frecuentes)
13. [Qué está probado](#13-qué-está-probado)

---

## 1. Cómo funciona

![Arquitectura](../../docs/img/architecture-es.png)

| Pieza | Qué hace | Red |
|---|---|---|
| `devfactory` | La API con los agentes | Sin puertos abiertos; solo sale hacia el modelo (vLLM o Foundry) |
| `caddy` | HTTPS para los PC de los desarrolladores | El único con puertos abiertos: el 443 y el 80, que redirige al 443 |
| `runner` | Runner autoalojado de GitHub Actions. Opcional | Sale hacia GitHub; llega a la API por la red interna |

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

Sin configurar nada, el servidor usa un **modelo simulado**: nada sale de tu PC y no cuesta dinero. Las
respuestas son siempre las mismas, así que sirve para comprobar la instalación, no la calidad. En la
extensión, pon el servidor `http://localhost:8080` y pulsa **Conectar**.

### Con un modelo propio en vLLM

1. Ten vLLM en marcha ([sección 3.5](#35-el-modelo-con-vllm)). vLLM necesita Linux; en Windows, WSL.
2. Copia `server/deploy/config/devfactory-vllm.env.example` a `server/.env`.
3. Pon la dirección de vLLM, el nombre del modelo y, si tiene, su clave.
4. En `DEVFACTORY_API_TOKEN`, pon un valor largo inventado. En tu PC también puedes dejarlo vacío: el servidor
   solo escucha en `localhost`.
5. Vuelve a ejecutar `.\dev.ps1 serve`: usa `server/.env` cuando existe.

### Con Foundry, también en tu PC

1. Copia `server/deploy/config/devfactory.env.example` a `server/.env`.
2. Rellena la dirección de Foundry, los dos modelos y el client id de la aplicación pública. El manual de
   Palantir Foundry (`docs/palantir-foundry/manual.es.md`) dice de dónde sale cada valor.
3. Si tus modelos son Claude, pon `DEVFACTORY_FOUNDRY_API=anthropic`.
4. Vuelve a ejecutar `.\dev.ps1 serve`: usa `server/.env` cuando existe.

> `server/.env` no se sube nunca: `.gitignore` lo excluye. Aun así, mejor el modo `user`, que no necesita
> ningún secreto.

### Sin el script de ayuda

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[anthropic,dev]"
.\.venv\Scripts\devfactory serve
```

## 3. Instalarlo en un servidor

### 3.1 Qué hace falta

| Requisito | Detalle |
|---|---|
| Máquina | Sobra con 4 núcleos, 16 GB de memoria y 100 GB de disco. Sin GPU: los modelos corren en Foundry o en la máquina de vLLM |
| Sistema | Ubuntu 22.04 o 24.04, o Debian 12 |
| Programas | Git, `openssl`, Docker Engine y el plugin `docker compose` |
| Red de entrada | Puerto 443 desde la red de los desarrolladores |
| Red de salida | HTTPS hacia `<empresa>.palantirfoundry.com`, o el puerto de vLLM (8000). Para construir las imágenes: Docker Hub, PyPI y, con el runner, `ghcr.io` y los repositorios de Ubuntu |
| Red de salida, solo con runner | `github.com`, `api.github.com`, `*.actions.githubusercontent.com` |
| Nombre | Una entrada en el DNS interno, por ejemplo `devfactory.lan` |
| Modelo propio | Una máquina Linux con GPU y vLLM ([sección 3.5](#35-el-modelo-con-vllm)). No hace falta Foundry |
| O Foundry | Los RID de dos modelos y una aplicación pública (ver el manual de Palantir Foundry) |

### 3.2 Primera instalación

```bash
sudo git clone --branch feature/vscode-extension https://github.com/mirijumjum/learning-agents.git /opt/devfactory
cd /opt/devfactory/server/deploy
sudo ./scripts/install.sh           # con modelos propios en vLLM: sudo ./scripts/install.sh --vllm
```

La primera ejecución crea los ficheros de configuración y se para, porque aún están vacíos. Rellénalos:

```bash
sudo nano .env                      # DEVFACTORY_DOMAIN: el nombre del servidor
sudo nano config/devfactory.env     # con Foundry: su dirección, modelos y client id público
                                    # con vLLM: su dirección, su clave y el modelo
sudo ./scripts/install.sh
```

La segunda genera el token de la API, prepara la carpeta de datos (`/var/lib/devfactory`), construye las
imágenes, arranca los servicios y los comprueba. Se puede repetir las veces que haga falta: solo crea lo
que falta.

### 3.3 El certificado en los PC

Caddy crea su propia autoridad de certificación y cada PC tiene que confiar en ella. En el servidor:

```bash
sudo docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./devfactory-ca.crt
```

Copia el fichero a cada PC y, en PowerShell:

```powershell
Import-Certificate -FilePath .\devfactory-ca.crt -CertStoreLocation Cert:\CurrentUser\Root
```

Si la empresa tiene su propia autoridad de certificación, usa mejor un certificado suyo:
`config/Caddyfile` explica la línea que hay que cambiar, y en los PC no hay que instalar nada.

### 3.4 Comprobarlo

1. Desde un PC, abre `https://devfactory.lan/healthz`. Tiene que responder `{"ok": true, ...}` sin aviso de
   certificado.
2. En la extensión, pon `https://devfactory.lan`, pulsa **Conectar** e inicia sesión en Foundry. Con vLLM, en
   su lugar, pulsa **Guardar el token de la API…** y pega el `DEVFACTORY_API_TOKEN` de
   `config/devfactory.env`.
3. Pregunta algo sobre un archivo abierto.

### 3.5 El modelo con vLLM

Solo si usáis modelos propios. En la máquina con GPU (Linux, con Docker y el *NVIDIA Container Toolkit*):

```bash
docker run -d --name vllm --restart unless-stopped --gpus all --ipc=host -p 8000:8000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen3-8B --served-model-name coder \
  --max-model-len 32768 --reasoning-parser qwen3 \
  --api-key <clave-larga>
```

El modelo es un ejemplo: elige uno que quepa en la memoria de la GPU. Después, en DevFactory:

```text
DEVFACTORY_PROVIDER=vllm
DEVFACTORY_VLLM_URL=http://<servidor-vllm>:8000/v1
VLLM_API_KEY=<clave-larga>
DEVFACTORY_MODEL_STRONG=coder
```

- **Contexto.** `--max-model-len` es lo que cabe entre lo que envías y la respuesta. Con 32768 tokens valen los
  topes de la plantilla (`DEVFACTORY_MAX_CONTEXT_CHARS=60000` y `DEVFACTORY_MAX_OUTPUT_TOKENS=8000`). Con otro
  contexto, cámbialos en proporción.
- **Modelos que razonan** (Qwen3, DeepSeek-R1). Pon siempre su `--reasoning-parser`: separa el razonamiento de la
  respuesta, y DevFactory solo enseña la respuesta. Para que Qwen3 conteste antes, sin razonar, añade
  `--default-chat-template-kwargs '{"enable_thinking": false}'`.
- **Red.** El código viaja sin cifrar entre DevFactory y vLLM si la dirección es `http://`. Ponlos en la misma
  máquina o en una red privada, o pon HTTPS delante de vLLM. No abras el puerto 8000 al resto de la red: la clave
  solo protege las rutas `/v1`.
- **En la misma máquina que DevFactory con Docker**, la dirección es `http://host.docker.internal:8000/v1`.

## 4. Quién puede usarlo: modos de autenticación

**Con vLLM** usa siempre `DEVFACTORY_FOUNDRY_AUTH=service`: no hay nadie con quien iniciar sesión, y cada
desarrollador guarda el `DEVFACTORY_API_TOKEN` en su extensión. Al ser el mismo para todos, el servidor no los
distingue: **todos ven las tareas completas de todos**. Si alguien deja el equipo, cambia el token.

**Con Foundry**, `DEVFACTORY_FOUNDRY_AUTH` decide con qué permisos se trabaja:

| Modo | Quién puede llamar | Secreto de Foundry en el servidor | Cuándo |
|---|---|---|---|
| `user` | Los desarrolladores, cada uno con su inicio de sesión de Foundry | **Ninguno** | Recomendado. Es el valor de la plantilla |
| `mixed` | Los desarrolladores y, con `DEVFACTORY_API_TOKEN`, el runner de GitHub Actions | El de la aplicación de servicio, en `config/devfactory.env` | Si queréis revisiones automáticas |
| `service` | Quien tenga `DEVFACTORY_API_TOKEN` | El de la aplicación de servicio | Pruebas o servidores sin personas |

En modo `user`, el servidor comprueba cada token con Foundry, lo usa en esa petición y no lo escribe en
ningún sitio. Foundry ve el consumo de cada persona, y cada desarrollador ve solo sus tareas.

Un proceso desatendido no puede iniciar sesión en un navegador, así que GitHub Actions siempre necesita una
credencial guardada. En modo `mixed` está en un único fichero del servidor que solo puede leer root, y
nunca en GitHub ni en los PC.

## 5. GitHub Actions: revisiones y pull requests

Opcional. El runner sale a GitHub a recoger el trabajo, así que no hay que abrir ningún puerto a Internet.

> Úsalo solo con repositorios **privados**. Un runner autoalojado ejecuta lo que digan los workflows.

Con vLLM, salta los pasos 1 y 2: el modo `service` ya vale para el runner.

1. En Foundry, pide una aplicación de servicio (*client credentials*) con el permiso
   `api:use-language-models-execute`.
2. En `config/devfactory.env`, pon `DEVFACTORY_FOUNDRY_AUTH=mixed`, `FOUNDRY_CLIENT_ID` y
   `FOUNDRY_CLIENT_SECRET`.
3. En GitHub: **Settings → Actions → Runners → New self-hosted runner**, y copia el token de registro. Dura
   una hora.
4. En `config/runner.env`, pon `RUNNER_URL` (el repositorio o la organización) y `RUNNER_TOKEN`.
5. Ejecuta `sudo ./scripts/install.sh --with-runner`. Después puedes borrar `RUNNER_TOKEN`.
6. Copia los workflows que quieras de `server/deploy/github/workflows/` a `.github/workflows/` de vuestro
   repositorio.

| Workflow | Cuándo se ejecuta | Resultado |
|---|---|---|
| `devfactory-review.yml` | Al abrir o actualizar una pull request. No en borradores ni forks | Un comentario con el resumen y comentarios en las líneas afectadas |
| `devfactory-propose.yml` | A mano: **Actions → DevFactory - proponer → Run workflow** | Una rama `devfactory/<número>` y una pull request en borrador |

Conviene saber:

- **No necesitan secretos en GitHub**: el runner ya tiene la dirección y el token del servidor.
- Para crear pull requests, activa **Settings → Actions → General → Allow GitHub Actions to create and
  approve pull requests**.
- GitHub no lanza otros workflows en las pull requests creadas con su token por defecto, así que la CI no
  se ejecutará sola en ellas. Para cambiarlo, usa el token de una GitHub App; los comentarios del workflow
  dicen dónde.

## 6. Referencia de configuración

En un servidor van en `config/devfactory.env`; en tu PC, en `server/.env`. Después de cambiarlas, ejecuta
`docker compose up -d` en `server/deploy`.

### vLLM

| Variable | Por defecto | Qué hace |
|---|---|---|
| `DEVFACTORY_PROVIDER` | `mock` | `vllm` |
| `DEVFACTORY_VLLM_URL` | `http://127.0.0.1:8000/v1` | Dirección de vLLM. Si falta `/v1`, se añade |
| `VLLM_API_KEY` | | La clave de vLLM (`--api-key`), si tiene |
| `DEVFACTORY_MODEL_STRONG` | | Nombre del modelo que sirve vLLM (`--served-model-name`) |
| `DEVFACTORY_MODEL_FAST` | el potente | Otro modelo del mismo vLLM para documentación y traducciones |
| `DEVFACTORY_FOUNDRY_AUTH` | `service` | Déjalo en `service` |

### Foundry

| Variable | Por defecto | Qué hace |
|---|---|---|
| `DEVFACTORY_PROVIDER` | `mock` | `foundry`; `mock` es el modelo simulado |
| `DEVFACTORY_FOUNDRY_URL` | | `https://<empresa>.palantirfoundry.com` |
| `DEVFACTORY_FOUNDRY_API` | `openai` | `openai` para modelos GPT, `anthropic` para Claude |
| `DEVFACTORY_MODEL_STRONG` | | RID del modelo para código, tests y revisiones |
| `DEVFACTORY_MODEL_FAST` | el potente | RID del modelo para documentación y traducciones |
| `DEVFACTORY_FOUNDRY_AUTH` | `service` | `user`, `mixed` o `service` (ver [sección 4](#4-quién-puede-usarlo-modos-de-autenticación)) |
| `DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID` | | Client id de la aplicación pública |
| `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI` | `http://127.0.0.1:51789/callback` | Tiene que coincidir con la de la aplicación |
| `DEVFACTORY_FOUNDRY_OAUTH_SCOPES` | `api:use-language-models-execute api:admin-read offline_access` | Permisos que se piden al iniciar sesión |
| `DEVFACTORY_FOUNDRY_WHOAMI_PATH` | `/api/v2/admin/users/getCurrent` | Ruta con la que se comprueba cada token |
| `FOUNDRY_CLIENT_ID`, `FOUNDRY_CLIENT_SECRET` | | Aplicación de servicio, solo con `mixed` o `service` |
| `FOUNDRY_TOKEN` | | Un token personal, solo para una prueba rápida en modo `service` |

El código también admite los proveedores `openai`, `azure` y `anthropic`. No forman parte de la
arquitectura de este proyecto y no se tratan aquí.

### Servidor y límites

| Variable | Por defecto | Qué hace |
|---|---|---|
| `DEVFACTORY_ENABLED` | `true` | Con `false` rechaza trabajo nuevo sin parar el servidor |
| `DEVFACTORY_API_TOKEN` | | Token para el runner y la línea de comandos, de 24 caracteres o más. Lo genera `install.sh` |
| `DEVFACTORY_HOST`, `DEVFACTORY_PORT` | `127.0.0.1`, `8080` | Dónde escucha. Docker pone los suyos |
| `DEVFACTORY_DATA_DIR` | `workspace/devfactory` | Carpeta de las tareas completas. En Docker, `DEVFACTORY_DATA` en `.env` |
| `DEVFACTORY_ASSIST_CONCURRENCY` | `4` | Peticiones del asistente a la vez |
| `DEVFACTORY_MAX_REQUEST_BYTES` | `4000000` | Tamaño máximo de una petición |
| `DEVFACTORY_MAX_CONTEXT_CHARS` | `400000` | Caracteres de todos los archivos de una petición |
| `DEVFACTORY_MAX_OUTPUT_TOKENS` | `16000` | Longitud máxima de una respuesta del modelo. `0` no pone límite |
| `DEVFACTORY_MAX_TOKENS_PER_JOB` | `600000` | Tope de tokens por petición o tarea |
| `DEVFACTORY_REQUEST_TIMEOUT` | `1800` | Segundos que espera al modelo |
| `DEVFACTORY_REASONING_EFFORT` | | Nivel de razonamiento, si el modelo lo admite |
| `HTTPS_PROXY`, `NO_PROXY` | | Proxy corporativo |

### Tareas completas

| Variable | Por defecto | Qué hace |
|---|---|---|
| `DEVFACTORY_DOC_LANGUAGE` | `es` | Idioma de la documentación que escribe |
| `DEVFACTORY_TRANSLATE_TO` | `en` | Traducciones, separadas por comas: `es en fr de it pt ca eu gl nl pl ja zh` |
| `DEVFACTORY_MAX_FIX_ROUNDS` | `2` | Rondas de corrección cuando los tests fallan |
| `DEVFACTORY_SANDBOX` | `off` | `off`, `docker` o `local` (ver [sección 7](#7-las-tareas-completas-y-el-sandbox)) |
| `DEVFACTORY_SANDBOX_IMAGE` | `devfactory-sandbox:latest` | Imagen donde se ejecutan los tests |
| `DEVFACTORY_SANDBOX_TIMEOUT` | `180` | Segundos que pueden tardar los tests |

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

Al instalar el servidor también tienes el comando `devfactory`:

| Comando | Qué hace |
|---|---|
| `devfactory serve` | Arranca el servidor |
| `devfactory run "<tarea>"` | Ejecuta una tarea completa en este PC, sin servidor |
| `devfactory submit "<tarea>" --wait` | La manda a un servidor, espera y descarga el resultado |
| `devfactory status <id>` | Muestra una tarea |
| `devfactory fetch <id>` | Descarga una tarea terminada |

Delante de cualquiera, `--env-file <fichero>` carga la configuración de un fichero. `submit`, `status` y
`fetch` usan `DEVFACTORY_URL` y `DEVFACTORY_API_TOKEN`, así que el servidor tiene que estar en modo `mixed`
o `service`.

Sin Python instalado: `server/clients/devfactory.ps1` hace lo mismo que `submit --wait` en PowerShell, y
`server/clients/devfactory.http` tiene llamadas de ejemplo para el editor HTTP de Visual Studio.

## 9. API HTTP

Todas las rutas, salvo `/healthz` y `/v1/info`, necesitan `Authorization: Bearer <token>`.

| Ruta | Envías | Devuelve |
|---|---|---|
| `GET /healthz` | | Si está en marcha y cuántas tareas esperan |
| `GET /v1/info` | | Modo de autenticación, cómo iniciar sesión y qué admite |
| `GET /v1/whoami` | | Tu usuario y los modelos |
| `POST /v1/assist/ask` | `question`, `files`, `selection` | `answer`, `tokens` |
| `POST /v1/assist/ask/stream` | Lo mismo | La respuesta a medida que se escribe, un objeto JSON por línea |
| `POST /v1/assist/propose` | `instruction`, `kind`, `files`, `selection`, `history` | `summary`, `changes`, `tokens` |
| `POST /v1/assist/review` | `diff`, `request`, `files` | `summary`, `findings`, `tokens` |
| `POST /v1/jobs` | `prompt`, `languages` | El `id` de la tarea en cola |
| `GET /v1/jobs` | | Tus últimas 50 tareas |
| `GET /v1/jobs/{id}` | | Estado, progreso y resultado |
| `POST /v1/jobs/{id}/cancel` | | La cancela |
| `GET /v1/jobs/{id}/artifacts.zip` | | El resultado |

`kind` es `edit`, `tests`, `fix`, `refactor` o `document`. Cada archivo es
`{"path": "src/Calc.cs", "content": "..."}`, hasta 60 por petición. Un ejemplo, con el servidor en marcha en
tu PC en modo simulado:

```powershell
$body = @{ question = "¿Qué hace?"; files = @(@{ path = "a.py"; content = "print(1)" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:8080/v1/assist/ask -ContentType "application/json; charset=utf-8" -Body $body
```

| Error | Significado |
|---|---|
| 400 | La petición no es válida; el mensaje dice por qué |
| 401 | Falta iniciar sesión, o la sesión caducó o se rechazó |
| 403 | Foundry no deja a ese usuario usar el modelo |
| 413 | La petición es demasiado grande, no cabe en el contexto del modelo o agotó sus tokens |
| 429 | Límite de uso de Foundry, vLLM saturado, o ya hay 20 tareas esperando |
| 502 | El modelo (vLLM o Foundry) falló, no se pudo contactar o su respuesta no se puede usar |
| 503 | Los agentes están apagados o falta un ajuste |

## 10. Operación diaria

Desde `server/deploy`:

| Tarea | Orden |
|---|---|
| Estado | `sudo ./scripts/status.sh` |
| Registros | `sudo docker compose logs -f devfactory` (o `caddy`, `runner`) |
| Actualizar | `sudo ./scripts/update.sh`: hace una copia, descarga el código, reconstruye y reinicia |
| Copia de seguridad | `sudo ./scripts/backup.sh`: la deja en `/var/backups/devfactory` y conserva las 14 últimas |
| Aplicar una configuración nueva | `sudo docker compose up -d` |
| Parada de emergencia | `sudo docker compose stop devfactory` |
| Solo rechazar trabajo nuevo | `DEVFACTORY_ENABLED=false` y `sudo docker compose up -d` |

**Copia diaria.** Añade esta línea con `sudo crontab -e`:

```text
0 2 * * * /opt/devfactory/server/deploy/scripts/backup.sh
```

La copia contiene las tareas, la configuración (con sus secretos) y los certificados de Caddy. Guárdala con
el mismo cuidado que el servidor.

**Restaurar.** Extrae `devfactory-<fecha>.tar`. Después, extrae `data.tgz` en la carpeta de datos y
`config.tgz` en `server/deploy`, y ejecuta `install.sh`. `caddy-data.tgz` va en el volumen
`devfactory_caddy-data`; sin él, Caddy crea una autoridad nueva y hay que volver a instalar su certificado en
los PC.

**Reinicios.** La tarea en marcha se pierde y queda marcada como error. Las que esperaban se conservan,
salvo las de desarrolladores con sesión de Foundry: su token solo estaba en memoria y hay que enviarlas de
nuevo.

**Tareas antiguas.** No se borran solas. Para eliminar, definitivamente, las de más de 60 días:

```bash
sudo find /var/lib/devfactory/jobs -mindepth 1 -maxdepth 1 -mtime +60 -exec rm -rf {} +
```

## 11. Seguridad

| Riesgo | Protección |
|---|---|
| Alguien roba el secreto de Foundry | En modo `user` no existe. En `mixed` está en un único fichero con permisos 600 |
| Alguien de la red usa la API | HTTPS e inicio de sesión de Foundry, o el token de la API |
| Tokens viajando sin cifrar | Solo Caddy abre puertos, y solo para HTTPS |
| Un desarrollador ve el trabajo de otro | Con Foundry, cada uno lista solo sus tareas. **Con vLLM no hay protección**: comparten token |
| Un modelo propone escribir donde no debe | Las rutas se comprueban en el servidor y otra vez en la extensión: nada fuera del repositorio ni en `.git` |
| Instrucciones maliciosas dentro del código | Los agentes no tienen herramientas ni acceso al sistema: solo devuelven texto, que revisa una persona |
| Un workflow llega al secreto de Foundry | El runner recibe solo el token de la API y no tiene acceso a Docker |
| Gasto descontrolado | Tope de tokens por petición, pocas a la vez y una cola de 20 tareas |

El servidor **se niega a arrancar** si escucha en la red sin comprobar quién llama, o con el sandbox `local`.

**Con vLLM** en vuestra red, el código no sale de ella. **Con Foundry, el código que envías sale de la red de la
empresa**, con las condiciones de
vuestro contrato. Consigue el visto bueno de seguridad antes de usarlo con código interno.

## 12. Problemas frecuentes

| Síntoma | Causa probable y solución |
|---|---|
| `install.sh` se para con «Rellena config/devfactory.env» | Faltan la dirección de Foundry o de vLLM, o los modelos |
| `DEVFACTORY_API_TOKEN (24+ characters) is required` | Escucha en la red sin token. Ejecuta otra vez `install.sh` |
| Aviso de certificado en un PC | No tiene instalado el certificado de Caddy ([sección 3.3](#33-el-certificado-en-los-pc)) |
| «El servidor no tiene configurada la aplicación de Foundry» | Falta `DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID` |
| La página de Foundry da un error de redirección | La dirección de vuelta de la aplicación no coincide con `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI` |
| 401 nada más iniciar sesión | Falla la comprobación del token: revisa el permiso `api:admin-read` y `DEVFACTORY_FOUNDRY_WHOAMI_PATH` |
| 403 | El usuario no tiene acceso a ese modelo en Foundry |
| 502 «Foundry could not be reached» | No hay salida a Internet. Revisa el cortafuegos o define `HTTPS_PROXY` |
| 502 «The model server could not be reached» | vLLM está parado o la dirección no es correcta. Desde el servidor: `curl http://<servidor-vllm>:8000/health` |
| 502 «The model server does not have that model» | `DEVFACTORY_MODEL_STRONG` no coincide con `--served-model-name`. La lista está en `/v1/models` de vLLM |
| 502 «The model server rejected this server's key» | `VLLM_API_KEY` no es la clave de `--api-key` |
| 413 «does not fit in the model's context» | Envía menos archivos, baja `DEVFACTORY_MAX_OUTPUT_TOKENS` o sube `--max-model-len` en vLLM |
| La respuesta incluye el razonamiento del modelo | Falta `--reasoning-parser` en vLLM |
| 502 «The model's answer could not be used» | La respuesta se cortó. Envía menos archivos o sube `DEVFACTORY_MAX_OUTPUT_TOKENS` |
| «Install the extra» | Los modelos Claude necesitan el extra `anthropic`: `pip install -e ".[anthropic]"` (la imagen de Docker ya lo trae) |
| El workflow se queda en *Queued* | El runner está parado o le falta la etiqueta `devfactory`: **Settings → Actions → Runners** |

## 13. Qué está probado

| Pieza | Estado |
|---|---|
| API, autenticación, límites y tareas | Tests automáticos con el modelo simulado y un Foundry simulado |
| Revisión y pull request desde GitHub Actions | Tests automáticos contra la API real y un GitHub simulado |
| Ficheros de Docker, workflows y scripts | Comprobadas la coherencia y la sintaxis. **Aún sin ejecutar en una máquina con Docker** |
| vLLM | Tests automáticos contra un servidor simulado con su misma API. **Aún sin probar con un vLLM real** |
| Un Foundry real | **Aún sin probar**: hacen falta las aplicaciones que describe el manual de Palantir Foundry |

Haz la primera instalación en una máquina de pruebas y sigue la [sección 3.4](#34-comprobarlo) antes de
abrirlo al equipo. Para ejecutar los tests: `.\dev.ps1 test server`.
