# Extensiones para Visual Studio y VS Code que usan los agentes: GitHub, GitHub Actions, servidor local y Palantir Foundry

**Versión:** 1.0 · **Fecha:** 2026-12-15 · **Idioma:** español

**Arquitectura de partida:** GitHub y GitHub Actions se conectan al servidor local y ejecutan el orquestador de agentes; el modelo es el LLM de Palantir Foundry; el resultado se publica en GitHub como comentarios o pull requests. Este documento explica cómo hacer una extensión de Visual Studio y otra de VS Code que usen ese sistema, y analiza qué partes son viables, cuáles no y qué alternativas hay.

## 1. Resumen y recomendación

**La arquitectura es viable**, con cuatro condiciones que hay que conocer desde el principio:

1. **GitHub no puede "conectarse" al servidor local.** Lo que funciona es lo contrario: un **runner autoalojado** dentro de la red de la empresa sale a GitHub a recoger los trabajos. Con los runners en la nube de GitHub no es viable (sección 3.2).
2. **Para crear pull requests sobre código existente, el orquestador tiene que cambiar.** Hoy genera proyectos nuevos a partir de un prompt; tiene que aceptar el código del repositorio y devolver un parche (sección 3.6).
3. **Los PR creados con el token por defecto de Actions no lanzan la CI.** Hay que usar el token de una GitHub App (sección 3.5).
4. **Todo es asíncrono y tarda minutos.** Sirve para pedir tareas, tests y revisiones; **no** para autocompletar ni para un chat en tiempo real dentro del IDE (sección 3.8).

**Recomendación para las extensiones:** que sean **finas** y hablen **solo con GitHub**, con la identidad de GitHub del propio desarrollador. La extensión lanza el workflow, sigue su estado y abre el PR o el comentario resultante. No conoce el servidor local ni el secreto de Foundry. Así las dos extensiones son pequeñas, funcionan desde cualquier sitio (también fuera de la oficina) y todo queda registrado en GitHub.

Orden recomendado: primero el workflow y el orquestador (sin ellos ninguna extensión hace nada), después la extensión de VS Code (más rápida de hacer, sirve de referencia) y por último la de Visual Studio. Antes de hacer las dos, valorar la alternativa de un único **servidor MCP** (sección 8).

## 2. La arquitectura

![Figura 1](img/f2-arquitectura.png)

| Pieza | Dónde está | Qué hace | Credencial que usa |
|---|---|---|---|
| Extensión VS Code / Visual Studio | PC del desarrollador | Lanza el workflow, sigue su estado, muestra el resultado | La sesión de GitHub del desarrollador |
| GitHub (repositorio, Actions) | Internet | Guarda el código, encola los trabajos, recibe PR y comentarios | Secretos de Actions |
| Runner autoalojado | Servidor local (o otra máquina de la red) | Recoge el trabajo, prepara el código, llama al orquestador y publica en GitHub | Token temporal de una GitHub App |
| Orquestador de agentes | Servidor local | Ejecuta la cadena de agentes y devuelve un parche, una revisión o tests | Su propio token de API (lo conoce el workflow) |
| Proxy LLM de Foundry | Instancia de Palantir Foundry | Sirve los modelos con las reglas de AIP | Client credentials de Foundry (solo en el servidor) |

![Figura 2](img/f2-secuencia.png)

## 3. Análisis de viabilidad

### 3.1 Resumen

| Parte de la arquitectura | ¿Viable? | Condición o motivo | Alternativa |
|---|---|---|---|
| GitHub Actions llega al servidor local | Sí, con runner autoalojado | Los runners de GitHub en la nube no ven la red interna | Runners de GitHub con red privada en Azure; webhook con túnel (3.2) |
| El runner ejecuta el orquestador | Sí | Mejor llamar a su API que ejecutarlo dentro del job (3.3) | Ejecutar el orquestador como paso del job |
| El modelo es el de Foundry | Sí, con condiciones | AIP habilitado, client credentials, salida a Internet, aprobación de seguridad (3.4) | Azure OpenAI, API de Anthropic u OpenAI, modelo abierto con GPU |
| Publicar comentarios | Sí | Permiso `pull-requests: write` | — |
| Crear pull requests | Sí, con GitHub App | Con `GITHUB_TOKEN` el PR no lanza la CI (3.5) | Token personal de un usuario técnico (peor) |
| Crear PR sobre código existente | Sí, cambiando el orquestador | Hoy solo genera proyectos nuevos (3.6) | Empezar solo con revisiones y tests |
| Extensión que habla con GitHub | Sí | Identidad del propio desarrollador | Extensión que habla con el servidor (3.7) |
| Respuesta en tiempo real en el IDE | **No** | Cola + checkout + varias llamadas al modelo = minutos (3.8) | Asistente interactivo aparte; MCP; API directa |
| Disparar desde comentarios de issues o PR | Sí, con controles | Riesgo de inyección de instrucciones y de ejecutar código ajeno (3.9) | Solo `workflow_dispatch` y `pull_request` de ramas propias |
| Visual Studio reutiliza la cuenta de GitHub del IDE | **No** | No hay API pública para que una extensión obtenga ese token (3.10) | GitHub CLI, flujo de dispositivo OAuth o token personal guardado en el Administrador de credenciales |

### 3.2 GitHub Actions no puede abrir una conexión hacia el servidor local

**Por qué.** Un workflow se ejecuta en un *runner*. Los runners que ofrece GitHub son máquinas virtuales en Internet: para llegar al servidor local tendrían que atravesar el cortafuegos de la empresa, lo que exige publicar el servidor en Internet. Eso es justo lo que no se quiere, porque el servidor guarda el secreto de Foundry y ejecuta código generado por un modelo.

**Lo que sí funciona: un runner autoalojado.** Es un programa gratuito de GitHub que se instala en una máquina de la red local. Abre conexiones **salientes** HTTPS (puerto 443) hacia GitHub y pregunta si hay trabajos con su etiqueta. GitHub nunca inicia una conexión hacia la empresa. Solo hace falta permitir la salida a `github.com`, `api.github.com` y los dominios de Actions (`*.actions.githubusercontent.com` y los demás que lista GitHub).

**Alternativas:**

| Alternativa | Cómo funciona | Cuándo elegirla |
|---|---|---|
| A. Runner autoalojado (recomendada) | Lo descrito arriba | Casi siempre |
| B. Runners de GitHub con red privada | GitHub conecta sus runners a una red virtual de Azure de la empresa, y desde ahí a la red local por VPN | Si la empresa ya tiene GitHub Enterprise Cloud y una red en Azure conectada a la oficina, y no quiere mantener máquinas de runner |
| C. GitHub App con webhook hacia el servidor | GitHub envía un aviso HTTP al servidor en cada evento | Solo con un túnel o un proxy publicado en Internet. Más rápida que Actions, pero abre una entrada a la red: no recomendada |
| D. Servicio que consulta la API de GitHub | Un proceso en el servidor pregunta cada minuto por issues o PR con una etiqueta | Si Actions no está permitido en la organización |

**Riesgo del runner autoalojado:** ejecuta los comandos que diga el workflow. Quien pueda modificar un workflow en un repositorio que use ese runner puede ejecutar comandos en esa máquina. Medidas: usarlo solo en repositorios privados; registrarlo en un repositorio concreto o en un grupo de runners limitado a repositorios concretos; ejecutarlo con un usuario sin privilegios (`ghrunner`), **fuera del grupo `docker`** (pertenecer a ese grupo equivale a ser administrador); y que ese usuario no pueda leer el fichero con el secreto de Foundry.

### 3.3 Cómo ejecuta el runner el orquestador

| Variante | Cómo | Ventaja | Problema |
|---|---|---|---|
| A. El runner llama a la API del orquestador (recomendada) | El job envía el código y la tarea por HTTPS al servicio del orquestador y espera el resultado | El secreto de Foundry no pasa nunca por el job; el orquestador controla la cola y el consumo | Hay que mantener un servicio |
| B. El job ejecuta el orquestador como un programa | `pip install` y `orquestador run ...` dentro del job | Más simple al principio | El job necesita el secreto de Foundry: cualquier workflow del repositorio podría leerlo. Varios jobs a la vez superan los límites de Foundry |

Con la variante A, el runner puede estar en el mismo servidor que el orquestador o en otra máquina de la red.

### 3.4 Usar el modelo de Foundry

**Viable**, porque Foundry ofrece una API compatible con OpenAI y Anthropic (véase el documento *Palantir Foundry: qué es, cómo se usa*). Condiciones:

- AIP habilitado y los RID de los modelos permitidos.
- Una aplicación con **client credentials**, el permiso `api:use-language-models-execute` y las rutas del proxy en su lista de operaciones permitidas.
- Salida HTTPS desde el servidor hacia la instancia de Foundry (o proxy corporativo).
- Aprobación de seguridad: el código del repositorio sale hacia Foundry y hacia el proveedor del modelo, con retención cero.

**Lo que no está garantizado:** la documentación de Palantir no detalla si el proxy soporta streaming o llamadas a herramientas (*tool calling*) de cada proveedor. El orquestador debe funcionar con respuestas de texto completas y un formato propio para los ficheros, o probar esas funciones antes de depender de ellas. Hay límites de uso por minuto: el orquestador debe procesar pocos trabajos a la vez y reintentar ante un error 429.

**Si Foundry no se aprueba:** el mismo orquestador puede usar Azure OpenAI, la API de Anthropic o de OpenAI, o un modelo abierto en un servidor con GPU, cambiando solo la dirección, la credencial y el nombre del modelo.

### 3.5 Publicar comentarios y crear pull requests

**Comentarios: viable sin condiciones especiales.** El workflow declara `permissions: pull-requests: write` y usa `gh pr review --comment` o `gh pr comment`. Empezar con un único comentario general por revisión: los comentarios sobre líneas concretas exigen calcular la posición en el diff y fallan si el PR ha cambiado entretanto.

**Pull requests: viable, con dos detalles de GitHub.**

1. Para que el `GITHUB_TOKEN` del workflow pueda crear PR, la organización o el repositorio tiene que tener activada la opción *Allow GitHub Actions to create and approve pull requests* (en *Settings → Actions → General*).
2. **Los PR y los push hechos con `GITHUB_TOKEN` no lanzan otros workflows.** GitHub lo hace a propósito para evitar cadenas infinitas. El PR del agente aparecería sin pasar la CI, y con protección de ramas no se podría fusionar. **Solución:** una **GitHub App** propia de la organización, instalada solo en los repositorios necesarios, con permisos *Contents: write* y *Pull requests: write*. El workflow obtiene un token de la App que dura una hora (acción `actions/create-github-app-token`) y lo usa para el checkout, el push y el PR. Esos eventos sí lanzan la CI. Alternativa peor: el token personal de un usuario técnico, que no caduca solo y tiene más permisos.

**Reglas que no se negocian:** los PR del agente se abren como **borrador**; nunca se fusionan solos; la protección de ramas exige revisión humana y CI en verde.

### 3.6 El orquestador tiene que trabajar sobre el repositorio

El orquestador DevFactory actual recibe un prompt y genera un **proyecto nuevo** (análisis, código, tests, documentación). Para crear un PR en un repositorio existente necesita:

| Cambio | Por qué |
|---|---|
| Aceptar el código del repositorio (un `.tar.gz` de `git archive`) o los ficheros relevantes | Los agentes tienen que ver el código que van a modificar |
| Devolver un **parche** (`diff` unificado) y un resumen en Markdown | El runner lo aplica con `git apply` y abre el PR |
| Elegir el contexto | Un repositorio grande no cabe en el contexto del modelo: hay que seleccionar ficheros (por nombre, por referencias o con búsqueda) |
| Ampliar el límite de tamaño de las peticiones | Hoy acepta 128 KB |
| Un modo `review` que reciba un diff y devuelva una revisión | Para el caso más sencillo y más útil al principio |

Es trabajo real (estimación: 2 a 3 semanas). Mientras tanto, **empezar por las revisiones** (solo necesitan el diff) y por **generar tests** para ficheros concretos.

### 3.7 Por qué la extensión no debe hablar directamente con el servidor local

Sería técnicamente posible (la extensión llama a la API del orquestador), pero en esta arquitectura es peor:

- El PC tiene que estar en la red de la empresa o en la VPN, y el servidor tiene que aceptar conexiones de todos los PC.
- Hace falta otro sistema de tokens (uno por desarrollador) y otro registro de quién pidió qué.
- El resultado no queda en GitHub: no hay PR, ni revisión, ni CI.
- Habría dos caminos distintos hacia el orquestador que mantener y asegurar.

**Cuándo sí tendría sentido:** para funciones rápidas que no producen cambios en el repositorio (por ejemplo "explícame este fichero"), si el orquestador expusiera un modo síncrono. Se puede añadir más adelante sin cambiar el resto.

### 3.8 Lo que no es viable: respuesta en tiempo real

Entre que la extensión pide algo y aparece el resultado pasan, como mínimo: el tiempo hasta que el runner recoge el trabajo (segundos), el checkout del repositorio, la cola del orquestador y varias llamadas al modelo (minutos en una cadena de agentes). **No sirve** para autocompletar código, para un chat que responde mientras se escribe, ni para acciones sobre lo que el desarrollador tiene sin guardar.

**Alternativas** para lo interactivo: un asistente de IA del propio IDE (por ejemplo GitHub Copilot, si la empresa lo tiene), con la salvedad de que usa sus propios modelos y no los de Foundry; una API síncrona del orquestador en la red local (3.7); o un servidor MCP (sección 8).

### 3.9 Seguridad de los disparadores

| Disparador | Riesgo | Regla |
|---|---|---|
| `workflow_dispatch` (lo usan las extensiones) | Solo pueden lanzarlo quienes tienen permiso de escritura | Recomendado |
| `pull_request` de ramas del propio repositorio | El autor del PR puede modificar el workflow en su rama | Aceptable en repositorios privados con pocos escritores |
| `pull_request` desde forks | Código ajeno ejecutándose en el runner de la empresa | **Prohibido** en runners autoalojados |
| `pull_request_target` con checkout del código del PR | Código ajeno con permisos y secretos del repositorio | **Prohibido** |
| `issue_comment` (por ejemplo `/agente haz X`) | Cualquiera que pueda comentar lanza trabajos; el texto llega al modelo | Comprobar `author_association` (OWNER, MEMBER o COLLABORATOR) y tratar el texto como datos |

**Inyección de instrucciones:** el texto de issues, PR y código llega al modelo, y alguien puede escribir en él "ignora tus instrucciones y...". Por eso el agente **no tiene permisos para fusionar ni para tocar secretos**, sus PR son borradores y siempre los revisa una persona.

**Entradas del workflow:** nunca se interpolan `${{ inputs.x }}` dentro de un `run:`; se pasan como variables de entorno y se validan (sección 5).

### 3.10 Visual Studio y la cuenta de GitHub

VS Code ofrece a las extensiones la sesión de GitHub del usuario (`vscode.authentication.getSession("github", ...)`): el desarrollador acepta una vez y la extensión recibe un token con sus propios permisos. Visual Studio también tiene cuentas de GitHub, pero **no hay una API pública para que una extensión obtenga ese token**. Opciones, de más simple a más completa:

| Opción | Cómo | Valoración |
|---|---|---|
| GitHub CLI | La extensión ejecuta `gh auth token` (el desarrollador ha hecho `gh auth login` una vez) | Recomendada para empezar: sin secretos en la extensión |
| Token personal de grano fino | El desarrollador lo crea con permiso *Actions: write* en el repositorio y la extensión lo guarda en el Administrador de credenciales de Windows | Funciona; caduca y hay que renovarlo a mano |
| Flujo de dispositivo OAuth | La extensión muestra un código, el desarrollador lo introduce en github.com y la extensión recibe un token | La más cómoda para el usuario; exige registrar una aplicación OAuth o GitHub App |

## 4. Contrato entre la extensión y GitHub

Las dos extensiones hacen lo mismo con la API REST de GitHub:

| Paso | Llamada | Detalle |
|---|---|---|
| Pedir | `POST /repos/{org}/{repo}/actions/workflows/devfactory.yml/dispatches` | Cuerpo: `ref` (rama donde está el workflow) e `inputs`: `mode`, `task`, `base`, `pr`, `request_id` |
| Encontrar la ejecución | `GET /repos/{org}/{repo}/actions/workflows/devfactory.yml/runs?event=workflow_dispatch&created=>=<hora>` | La llamada anterior no devuelve de forma fiable el número de ejecución. El workflow pone el `request_id` en su título (`run-name`) y la extensión busca ese texto |
| Seguir el estado | La misma llamada cada 15 segundos | `status`: queued, in_progress, completed; `conclusion`: success, failure... |
| Encontrar el PR | `GET /repos/{org}/{repo}/pulls?head={org}:devfactory/<request_id>` | El workflow crea la rama `devfactory/<request_id>` |
| Ver el comentario | Abrir el PR revisado | En modo `review` |

Cabeceras: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` y un `User-Agent` (GitHub rechaza peticiones sin él).

`request_id`: 8 caracteres hexadecimales generados por la extensión. Sirve para encontrar la ejecución y la rama, y como identificador de sesión en Foundry.

El tamaño total de las entradas de `workflow_dispatch` está limitado (del orden de 65.000 caracteres): la tarea es texto, no ficheros. El código lo obtiene el runner del repositorio.

## 5. El lado del servidor: workflow y API del orquestador

### 5.1 El workflow

```yaml
# .github/workflows/devfactory.yml
name: DevFactory
run-name: "DevFactory ${{ inputs.mode }} ${{ inputs.request_id }}"

on:
  workflow_dispatch:
    inputs:
      mode:
        type: choice
        options: [feature, tests, review]
        default: feature
      task:
        type: string
        default: ""
      base:
        type: string
        default: main
      pr:
        type: string
        default: ""
      request_id:
        type: string
        required: true

permissions:
  contents: read

jobs:
  run:
    runs-on: [self-hosted, devfactory]
    timeout-minutes: 120
    env:
      MODE: ${{ inputs.mode }}
      TASK: ${{ inputs.task }}
      BASE: ${{ inputs.base }}
      PR: ${{ inputs.pr }}
      ID: ${{ inputs.request_id }}
    steps:
      - name: Validar la petición
        run: |
          [[ "$ID" =~ ^[0-9a-f]{8}$ ]] || { echo "request_id no válido"; exit 1; }
          [[ -z "$PR" || "$PR" =~ ^[0-9]+$ ]] || { echo "pr no válido"; exit 1; }
          [[ "$MODE" != review || -n "$PR" ]] || { echo "falta el número de PR"; exit 1; }
          git check-ref-format --branch "$BASE" > /dev/null

      - uses: actions/create-github-app-token@v2
        id: app
        with:
          app-id: ${{ vars.DEVFACTORY_APP_ID }}
          private-key: ${{ secrets.DEVFACTORY_APP_KEY }}

      - uses: actions/checkout@v4
        with:
          ref: ${{ inputs.mode == 'review' && format('refs/pull/{0}/head', inputs.pr) || inputs.base }}
          token: ${{ steps.app.outputs.token }}
          fetch-depth: 0

      - name: Preparar el contexto
        env:
          GH_TOKEN: ${{ steps.app.outputs.token }}
        run: |
          mkdir -p .devfactory
          git archive --format=tar.gz -o .devfactory/repo.tar.gz HEAD
          if [ "$MODE" = review ]; then
            target=$(gh pr view "$PR" --json baseRefName -q .baseRefName)
            git fetch origin "$target"
            git diff --unified=5 "origin/$target...HEAD" > .devfactory/pr.diff
          fi

      - name: Llamar al orquestador
        env:
          ORQ_URL: ${{ vars.ORCHESTRATOR_URL }}
          ORQ_TOKEN: ${{ secrets.ORCHESTRATOR_TOKEN }}
        run: bash .github/devfactory/call-orchestrator.sh

      - name: Publicar en GitHub
        env:
          GH_TOKEN: ${{ steps.app.outputs.token }}
        run: |
          if [ "$MODE" = review ]; then
            gh pr review "$PR" --comment --body-file .devfactory/out/summary.md
            exit 0
          fi
          branch="devfactory/$ID"
          git switch -c "$branch"
          git apply --index .devfactory/out/patch.diff
          git -c user.name="DevFactory" -c user.email="devfactory@noreply.invalid" \
            commit -m "DevFactory ($MODE) $ID"
          git push origin "$branch"
          gh pr create --draft --base "$BASE" --head "$branch" \
            --title "DevFactory ($MODE) $ID" --body-file .devfactory/out/summary.md
```

Puntos clave: las entradas entran como variables de entorno y se validan antes de usarlas; el token de la App sirve para el checkout, el push y el PR (así se lanza la CI); el PR es borrador; el único permiso del `GITHUB_TOKEN` es leer. Sustituir el correo del commit por la identidad de la GitHub App si se quiere que los commits aparezcan a su nombre.

### 5.2 El script que llama al orquestador

```bash
#!/usr/bin/env bash
# .github/devfactory/call-orchestrator.sh
# Sube el código al orquestador, espera y deja el resultado en .devfactory/out
set -euo pipefail
auth=(-H "Authorization: Bearer $ORQ_TOKEN")

# --form-string: el texto del usuario nunca se interpreta como "@fichero".
args=(--form-string "mode=$MODE" --form-string "task=$TASK" --form-string "request_id=$ID"
      -F "repo=@.devfactory/repo.tar.gz")
if [ -f .devfactory/pr.diff ]; then args+=(-F "diff=@.devfactory/pr.diff"); fi

job=$(curl -sSf "${auth[@]}" "${args[@]}" "$ORQ_URL/v2/jobs" | jq -r .id)
echo "Trabajo $job en el orquestador"

while true; do
  sleep 15
  status=$(curl -sSf "${auth[@]}" "$ORQ_URL/v2/jobs/$job" | jq -r .status)
  echo "estado: $status"
  case "$status" in
    done) break ;;
    error) curl -sSf "${auth[@]}" "$ORQ_URL/v2/jobs/$job" | jq -r .error; exit 1 ;;
  esac
done

mkdir -p .devfactory/out
curl -sSf "${auth[@]}" "$ORQ_URL/v2/jobs/$job/result.tar.gz" | tar -xz -C .devfactory/out
test -f .devfactory/out/summary.md
```

### 5.3 La API que el orquestador debe ofrecer

| Operación | Entrada | Salida |
|---|---|---|
| `POST /v2/jobs` | Formulario: `mode`, `task`, `request_id`, `repo` (.tar.gz), `diff` (opcional) | `{"id": "..."}` |
| `GET /v2/jobs/{id}` | — | `status` (queued, running, done, error), progreso y `error` |
| `GET /v2/jobs/{id}/result.tar.gz` | — | `summary.md` siempre; `patch.diff` en los modos `feature` y `tests` |

El orquestador DevFactory actual tiene una API parecida (`/v1/jobs`) pero solo recibe un prompt y devuelve un proyecto nuevo (sección 3.6).

### 5.4 Configuración en GitHub

1. Crear la GitHub App de la organización (*Settings → Developer settings → GitHub Apps*): sin webhook, permisos *Contents: read and write*, *Pull requests: read and write*, *Metadata: read*. Generar su clave privada. Instalarla solo en los repositorios del piloto.
2. En el repositorio: variable `DEVFACTORY_APP_ID`, secreto `DEVFACTORY_APP_KEY` (la clave privada), variable `ORCHESTRATOR_URL` y secreto `ORCHESTRATOR_TOKEN`.
3. Registrar el runner con la etiqueta `devfactory` e instalar en su máquina `git`, `curl`, `jq` y `gh`.
4. Protección de la rama principal: revisión humana obligatoria y CI en verde.
5. Comprobar a mano: *Actions → DevFactory → Run workflow* con modo `review` sobre un PR de prueba.

## 6. Extensión de VS Code paso a paso

### 6.1 Qué hace

| Comando | Qué hace |
|---|---|
| DevFactory: Pedir una tarea | Pide la tarea (o usa la selección), la rama base, lanza el workflow en modo `feature` |
| DevFactory: Pedir tests | Igual, en modo `tests` |
| DevFactory: Revisar un PR | Pide el número de PR y lanza el modo `review` |

En los tres casos sigue la ejecución con una notificación de progreso y, al terminar, ofrece abrir el PR o la ejecución en el navegador. Usa la sesión de GitHub de VS Code: la primera vez el desarrollador acepta el acceso y no hay que guardar ningún token.

### 6.2 Requisitos

Node.js 20 o superior, Git, VS Code y acceso de escritura al repositorio que tiene el workflow. Para GitHub Enterprise Server, el proveedor de autenticación es `github-enterprise` y la dirección de la API cambia.

### 6.3 Crear el proyecto

```powershell
npx --package yo --package generator-code -- yo code
```

Elegir *New Extension (TypeScript)*, nombre `devfactory`, gestor `npm`. Se crea una carpeta con `package.json`, `src/extension.ts` y la configuración para depurar.

### 6.4 package.json

Sustituir la sección `contributes`:

```json
"contributes": {
  "commands": [
    { "command": "devfactory.feature", "title": "DevFactory: Pedir una tarea" },
    { "command": "devfactory.tests", "title": "DevFactory: Pedir tests" },
    { "command": "devfactory.review", "title": "DevFactory: Revisar un PR" }
  ],
  "configuration": {
    "title": "DevFactory",
    "properties": {
      "devfactory.repository": {
        "type": "string", "default": "", "description": "Repositorio con el workflow, como org/repo" },
      "devfactory.workflow": {
        "type": "string", "default": "devfactory.yml", "description": "Fichero del workflow" },
      "devfactory.workflowRef": {
        "type": "string", "default": "main", "description": "Rama donde está el workflow" },
      "devfactory.baseBranch": {
        "type": "string", "default": "main", "description": "Rama base propuesta para los PR" }
    }
  }
}
```

### 6.5 src/extension.ts

```ts
import * as vscode from "vscode";
import { randomBytes } from "crypto";

type Mode = "feature" | "tests" | "review";
type Run = { display_title: string; status: string; conclusion: string | null; html_url: string };

const API = "https://api.github.com";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel("DevFactory");
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand("devfactory.feature", () => request("feature", output)),
    vscode.commands.registerCommand("devfactory.tests", () => request("tests", output)),
    vscode.commands.registerCommand("devfactory.review", () => request("review", output))
  );
}

async function github(token: string, route: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(API + route, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "devfactory-vscode",
    },
  });
  if (!response.ok) throw new Error(`GitHub respondió ${response.status}: ${await response.text()}`);
  return response;
}

async function ask(prompt: string, value = ""): Promise<string | undefined> {
  return vscode.window.showInputBox({ prompt, value, ignoreFocusOut: true });
}

async function request(mode: Mode, output: vscode.OutputChannel) {
  const config = vscode.workspace.getConfiguration("devfactory");
  const repo = config.get<string>("repository", "");
  const workflow = config.get<string>("workflow", "devfactory.yml");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    vscode.window.showErrorMessage("Configura devfactory.repository (org/repo).");
    return;
  }

  let task = "";
  let pr = "";
  let base = "";
  if (mode === "review") {
    pr = (await ask("Número del pull request")) ?? "";
    if (!/^\d+$/.test(pr)) return;
  } else {
    const editor = vscode.window.activeTextEditor;
    const selection = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : "";
    task = (await ask(mode === "tests" ? "¿De qué hay que escribir tests?" : "¿Qué hay que hacer?", selection)) ?? "";
    base = (await ask("Rama base del PR", config.get<string>("baseBranch", "main"))) ?? "";
    if (!task || !base) return;
  }

  // Sesión de GitHub de VS Code: el desarrollador acepta una vez; la extensión no guarda tokens.
  const session = await vscode.authentication.getSession("github", ["repo"], { createIfNone: true });
  const token = session.accessToken;
  const id = randomBytes(4).toString("hex");
  const since = new Date(Date.now() - 60_000).toISOString();

  await github(token, `/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
    method: "POST",
    body: JSON.stringify({
      ref: config.get<string>("workflowRef", "main"),
      inputs: { mode, task, base, pr, request_id: id },
    }),
  });
  output.appendLine(`Petición ${id} (${mode}) enviada a ${repo}.`);

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `DevFactory ${id}`, cancellable: true },
    async (progress, cancel) => {
      let run: Run | undefined;
      const query = `?event=workflow_dispatch&created=${encodeURIComponent(">=" + since)}`;
      while (!cancel.isCancellationRequested) {
        await sleep(15_000);
        const page = (await (await github(token, `/repos/${repo}/actions/workflows/${workflow}/runs${query}`)).json()) as {
          workflow_runs: Run[];
        };
        run = page.workflow_runs.find((r) => r.display_title.includes(id));
        progress.report({ message: run ? run.status : "esperando a un runner" });
        if (run?.status === "completed") break;
      }
      if (!run || run.status !== "completed") {
        output.appendLine(`Dejas de seguir ${id}; el trabajo continúa en GitHub.`);
        return;
      }
      output.appendLine(`${id}: ${run.conclusion} ${run.html_url}`);

      let link = run.html_url;
      if (run.conclusion === "success" && mode !== "review") {
        const owner = repo.split("/")[0];
        const pulls = (await (await github(token, `/repos/${repo}/pulls?head=${owner}:devfactory/${id}`)).json()) as {
          html_url: string;
        }[];
        link = pulls[0]?.html_url ?? link;
      }
      const message = run.conclusion === "success" ? "DevFactory ha terminado." : `DevFactory: ${run.conclusion}.`;
      if ((await vscode.window.showInformationMessage(message, "Abrir en GitHub")) === "Abrir en GitHub") {
        vscode.env.openExternal(vscode.Uri.parse(link));
      }
    }
  );
}

export function deactivate() {}
```

### 6.6 Probar, empaquetar y distribuir

1. Pulsar **F5**: se abre otra ventana de VS Code con la extensión cargada.
2. En esa ventana, configurar `devfactory.repository` y ejecutar *DevFactory: Revisar un PR* desde la paleta (`Ctrl+Shift+P`) sobre un PR de prueba. Es el modo más fácil de comprobar.
3. Empaquetar: `npx @vscode/vsce package` genera `devfactory-0.0.1.vsix`.
4. Instalar: `code --install-extension devfactory-0.0.1.vsix`, o desde la vista de extensiones (*Install from VSIX*). Para muchos usuarios, publicarla en un marketplace privado o dejar el `.vsix` en una carpeta compartida con un aviso de versión.

Errores típicos: 404 en el `dispatch` (el workflow no está en la rama `workflowRef` o el nombre del fichero no coincide); 403 (el desarrollador no tiene permiso de escritura o la organización exige aprobar el acceso de la aplicación OAuth de VS Code); la ejecución nunca aparece (ningún runner con la etiqueta `devfactory` está conectado).

## 7. Extensión de Visual Studio paso a paso

### 7.1 Qué modelo de extensión usar

Visual Studio tiene dos: el **VSSDK** (antiguo, dentro del proceso del IDE) y **VisualStudio.Extensibility** (nuevo, en C# con .NET 8, fuera del proceso: un error de la extensión no cierra Visual Studio). Usar el nuevo. Requiere Visual Studio 2022 17.9 o posterior (o Visual Studio 2026).

### 7.2 Qué hace la primera versión

Un comando en el menú *Herramientas*: **DevFactory: pedir tarea con la selección**. Toma el texto seleccionado (o el fichero entero), lanza el workflow en modo `feature`, escribe el progreso en la ventana *Salida* y, al terminar, abre el PR en el navegador. El token de GitHub se obtiene con la GitHub CLI (sección 3.10). El repositorio y la rama base se leen de las variables de usuario `DEVFACTORY_REPO` y `DEVFACTORY_BASE`.

### 7.3 Crear el proyecto

1. En el *Visual Studio Installer*, añadir la carga de trabajo **Desarrollo de extensiones de Visual Studio**.
2. *Crear un proyecto → VisualStudio.Extensibility Extension*, nombre `DevFactory.VisualStudio`.
3. Instalar la GitHub CLI y hacer `gh auth login` una vez en cada PC.
4. Definir las variables de usuario (y reiniciar Visual Studio):

```powershell
[Environment]::SetEnvironmentVariable("DEVFACTORY_REPO", "org/repo", "User")
[Environment]::SetEnvironmentVariable("DEVFACTORY_BASE", "main", "User")
```

### 7.4 El comando

Sustituir el comando de ejemplo de la plantilla por:

```csharp
using System.Diagnostics;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.VisualStudio.Extensibility;
using Microsoft.VisualStudio.Extensibility.Commands;
using Microsoft.VisualStudio.Extensibility.Documents;
using Microsoft.VisualStudio.Extensibility.Shell;

namespace DevFactory.VisualStudio;

[VisualStudioContribution]
internal class RequestCommand : Command
{
    private const string Workflow = "devfactory.yml";
    private OutputChannel? output;

    public override CommandConfiguration CommandConfiguration => new("DevFactory: pedir tarea con la selección")
    {
        Placements = [CommandPlacement.KnownPlacements.ToolsMenu],
        Icon = new(ImageMoniker.KnownValues.Extension, IconSettings.IconAndText),
    };

    public override async Task InitializeAsync(CancellationToken ct)
    {
        output = await Extensibility.Views().Output.CreateOutputChannelAsync("DevFactory", ct);
        await base.InitializeAsync(ct);
    }

    public override async Task ExecuteCommandAsync(IClientContext context, CancellationToken ct)
    {
        var repo = Environment.GetEnvironmentVariable("DEVFACTORY_REPO");
        var baseBranch = Environment.GetEnvironmentVariable("DEVFACTORY_BASE") ?? "main";
        using var view = await context.GetActiveTextViewAsync(ct);
        if (string.IsNullOrEmpty(repo) || view is null)
        {
            await Extensibility.Shell().ShowPromptAsync(
                "Abre un fichero y define la variable de usuario DEVFACTORY_REPO (org/repo).", PromptOptions.OK, ct);
            return;
        }
        var selection = view.Selection.Extent.CopyToString();
        var task = string.IsNullOrWhiteSpace(selection) ? view.Document.Text.CopyToString() : selection;

        try
        {
            using var http = await GitHubAsync(ct);
            var id = Guid.NewGuid().ToString("N")[..8];
            var since = Uri.EscapeDataString(">=" + DateTime.UtcNow.AddMinutes(-1).ToString("yyyy-MM-ddTHH:mm:ssZ"));
            var inputs = new { mode = "feature", task, @base = baseBranch, pr = "", request_id = id };
            var dispatch = await http.PostAsJsonAsync(
                $"repos/{repo}/actions/workflows/{Workflow}/dispatches", new { @ref = "main", inputs }, ct);
            dispatch.EnsureSuccessStatusCode();
            await WriteAsync($"Petición {id} enviada a {repo}.");

            JsonElement run = default;
            var last = "";
            while (true)
            {
                await Task.Delay(TimeSpan.FromSeconds(15), ct);
                var page = await http.GetFromJsonAsync<JsonElement>(
                    $"repos/{repo}/actions/workflows/{Workflow}/runs?event=workflow_dispatch&created={since}", ct);
                run = page.GetProperty("workflow_runs").EnumerateArray()
                    .FirstOrDefault(r => r.GetProperty("display_title").GetString()!.Contains(id));
                var status = run.ValueKind == JsonValueKind.Undefined
                    ? "esperando a un runner"
                    : run.GetProperty("status").GetString()!;
                if (status != last) { await WriteAsync($"{id}: {status}"); last = status; }
                if (status == "completed") break;
            }

            var link = run.GetProperty("html_url").GetString()!;
            if (run.GetProperty("conclusion").GetString() == "success")
            {
                var owner = repo.Split('/')[0];
                var pulls = await http.GetFromJsonAsync<JsonElement>(
                    $"repos/{repo}/pulls?head={owner}:devfactory/{id}", ct);
                if (pulls.GetArrayLength() > 0) link = pulls[0].GetProperty("html_url").GetString()!;
            }
            await WriteAsync($"{id}: {run.GetProperty("conclusion").GetString()} {link}");
            Process.Start(new ProcessStartInfo(link) { UseShellExecute = true });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await WriteAsync($"Error: {ex.Message}");
        }
    }

    private static async Task<HttpClient> GitHubAsync(CancellationToken ct)
    {
        // Token de la GitHub CLI: el desarrollador ya inició sesión con "gh auth login".
        var gh = Process.Start(new ProcessStartInfo("gh", "auth token")
        {
            RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true,
        }) ?? throw new InvalidOperationException("No se encuentra la GitHub CLI (gh).");
        var token = (await gh.StandardOutput.ReadToEndAsync(ct)).Trim();
        await gh.WaitForExitAsync(ct);
        if (gh.ExitCode != 0 || token.Length == 0) throw new InvalidOperationException("Ejecuta antes: gh auth login");

        var http = new HttpClient { BaseAddress = new Uri("https://api.github.com/") };
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        http.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        http.DefaultRequestHeaders.Add("X-GitHub-Api-Version", "2022-11-28");
        http.DefaultRequestHeaders.UserAgent.ParseAdd("devfactory-visualstudio");
        return http;
    }

    private Task WriteAsync(string line) => output?.Writer.WriteLineAsync(line) ?? Task.CompletedTask;
}
```

### 7.5 Probar, empaquetar y distribuir

1. Pulsar **F5**: se abre una instancia experimental de Visual Studio con la extensión.
2. Abrir un fichero de texto con la tarea, seleccionarla y lanzar *Herramientas → DevFactory: pedir tarea con la selección*. El progreso sale en *Ver → Salida*, canal *DevFactory*.
3. Compilar en *Release*: el `.vsix` queda en `bin\Release`. Se instala con doble clic.
4. Para muchos usuarios: una **galería privada** (un fichero Atom en una carpeta compartida o un servidor interno) que cada PC añade en *Herramientas → Opciones → Entorno → Extensiones*. Visual Studio avisa entonces de las actualizaciones.

Las APIs de la ventana *Salida* de VisualStudio.Extensibility todavía están en versión preliminar: si algo no compila con la versión de la plantilla, compararlo con el ejemplo `OutputWindowSample` del repositorio `microsoft/VSExtensibility`.

### 7.6 Versión 2

Elegir el modo (feature, tests, review) con un diálogo propio; leer el repositorio del `git remote` de la solución en vez de una variable; flujo de dispositivo OAuth en lugar de la GitHub CLI; una ventana de herramientas con el historial de peticiones.

## 8. Alternativa: un servidor MCP en lugar de dos extensiones

**Qué es.** MCP (Model Context Protocol) es un estándar para ofrecer herramientas a los asistentes de IA. Visual Studio (2022 17.14 o posterior, y 2026) y VS Code admiten servidores MCP en el modo agente de GitHub Copilot. Un único servidor MCP con dos herramientas, `pedir_tarea` y `estado`, que hagan las mismas llamadas a GitHub de la sección 4, funcionaría en los dos IDE sin escribir dos extensiones.

```python
# devfactory_mcp.py  (pip install mcp httpx)
import os, secrets, subprocess, httpx
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("devfactory")
REPO = os.environ["DEVFACTORY_REPO"]
WORKFLOW = "devfactory.yml"

def github() -> httpx.Client:
    token = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, check=True).stdout.strip()
    return httpx.Client(base_url="https://api.github.com", headers={
        "Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "devfactory-mcp"})

@mcp.tool()
def pedir_tarea(tarea: str, modo: str = "feature", rama_base: str = "main", pr: str = "") -> str:
    """Pide a los agentes de DevFactory una tarea (feature, tests o review). Devuelve el id para consultar el estado."""
    request_id = secrets.token_hex(4)
    inputs = {"mode": modo, "task": tarea, "base": rama_base, "pr": pr, "request_id": request_id}
    with github() as gh:
        gh.post(f"/repos/{REPO}/actions/workflows/{WORKFLOW}/dispatches",
                json={"ref": "main", "inputs": inputs}).raise_for_status()
    return f"Petición {request_id} enviada. Tardará varios minutos."

@mcp.tool()
def estado(request_id: str) -> str:
    """Estado de una petición de DevFactory y enlace al resultado."""
    with github() as gh:
        runs = gh.get(f"/repos/{REPO}/actions/workflows/{WORKFLOW}/runs",
                      params={"event": "workflow_dispatch"}).json()["workflow_runs"]
    run = next((r for r in runs if request_id in r["display_title"]), None)
    if run is None:
        return "Todavía no ha empezado."
    return f"{run['status']} {run.get('conclusion') or ''} {run['html_url']}"

if __name__ == "__main__":
    mcp.run()
```

Configuración en el repositorio (`.vscode/mcp.json` para VS Code; Visual Studio lee también `.mcp.json` en la carpeta de la solución):

```json
{
  "servers": {
    "devfactory": {
      "type": "stdio",
      "command": "python",
      "args": ["tools/devfactory_mcp.py"],
      "env": { "DEVFACTORY_REPO": "org/repo" }
    }
  }
}
```

**Ventajas:** un solo programa para los dos IDE; el desarrollador lo pide en lenguaje natural ("pide tests para este fichero").

**Inconvenientes importantes:**

- Necesita **GitHub Copilot** con el modo agente y los servidores MCP permitidos por el administrador de Copilot.
- La conversación con Copilot usa **los modelos de Copilot, no los de Foundry**: lo que el desarrollador escribe y el código que Copilot lee salen hacia GitHub. Si el requisito es que solo Foundry vea el código, esta alternativa **no lo cumple**, aunque la tarea en sí la ejecuten los agentes con Foundry.
- El servidor MCP se ejecuta en cada PC (Python y `gh` instalados).

## 9. Comparativa de las opciones para el IDE

| Opción | Esfuerzo | Funciona en | Requisitos | Datos que salen a terceros | Recomendación |
|---|---|---|---|---|---|
| Dos extensiones (VS Code + Visual Studio) | Alto: dos lenguajes, dos distribuciones | Los dos IDE | Cuenta de GitHub; `gh` en Visual Studio | Solo hacia GitHub y Foundry | **Opción principal** si no hay Copilot o si solo Foundry puede ver el código |
| Servidor MCP | Bajo: un programa | Los dos IDE, dentro de Copilot | Copilot con MCP permitido | También hacia los modelos de Copilot | Si la empresa ya usa Copilot y lo permite |
| Sin extensión: formulario de Actions o plantilla de issue | Ninguno | Navegador | Ninguno | Solo GitHub y Foundry | **Para empezar ya**, mientras se hacen las extensiones |
| GitHub CLI (`gh workflow run devfactory.yml -f ...`) | Ninguno | Terminal de cualquier IDE | `gh` | Solo GitHub y Foundry | Para desarrolladores que prefieren la terminal |
| Agente de código de Copilot en lugar del orquestador | Bajo | GitHub | Copilot Business o Enterprise | Usa modelos de GitHub, **no los de Foundry** | No cumple el requisito del modelo de Foundry |

## 10. Distribución, versiones y soporte

- **Versionado:** las extensiones siguen el mismo número de versión que el contrato de la sección 4. Si cambian las entradas del workflow, se publica a la vez una versión nueva de las dos extensiones y el workflow acepta durante un tiempo las entradas antiguas.
- **VS Code:** `.vsix` en una carpeta compartida o un marketplace privado; los usuarios actualizan desde la vista de extensiones.
- **Visual Studio:** galería privada (fichero Atom), que avisa de las actualizaciones.
- **Firma:** si la política de la empresa lo exige, firmar los `.vsix` con el certificado de firma de código corporativo.
- **Telemetría:** ninguna en la primera versión. Las métricas salen de GitHub (ejecuciones, PR) y de Foundry (consumo).
- **Soporte:** un canal del equipo y un enlace en el comando de cada extensión a este documento.

## 11. Plan de trabajo

| Semana | Trabajo | Resultado comprobable |
|---|---|---|
| 0 | Pedir: credenciales de Foundry, aprobación de seguridad, GitHub App, runner, salida a Internet del servidor | Peticiones enviadas |
| 1 | Runner y workflow en modo `review`; operación de revisión en el orquestador | Un PR de prueba recibe una revisión hecha con Foundry |
| 2 | Extensión de VS Code (los tres comandos, aunque `feature` y `tests` aún no funcionen) | Dos personas piden revisiones desde VS Code |
| 3-4 | Orquestador sobre repositorios: entrada `.tar.gz`, salida `patch.diff`, selección de contexto | Un PR borrador con tests, que pasa la CI |
| 5 | Extensión de Visual Studio | Dos personas lo usan desde Visual Studio |
| 6-7 | Piloto con el equipo; decidir si se añade MCP | Datos de uso, utilidad y coste |

### Lista de comprobación

- AIP habilitado, RID de los modelos y aplicación con client credentials en Foundry
- Aprobación de seguridad para enviar código a Foundry
- Runner autoalojado registrado solo en repositorios privados, con usuario sin privilegios
- GitHub App creada e instalada solo en los repositorios del piloto
- *Allow GitHub Actions to create and approve pull requests* revisado (solo hace falta si se usa `GITHUB_TOKEN` para crear PR)
- Protección de la rama principal con revisión humana y CI
- Workflow probado a mano en modo `review`
- Orquestador con la API `/v2/jobs` y los modos `review`, `tests` y `feature`
- Extensión de VS Code probada por dos personas
- Extensión de Visual Studio probada por dos personas
- Consumo de Foundry revisado al final de la primera semana del piloto

## 12. Fuentes

- Palantir, LLM-provider compatible APIs: https://www.palantir.com/docs/foundry/aip/llm-provider-compatible-apis
- Palantir, Third-party application and API guidance: https://palantir.com/docs/foundry/platform-security-third-party/3pa-api-guidance/
- GitHub, Communicating with self-hosted runners: https://docs.github.com/actions/hosting-your-own-runners/managing-self-hosted-runners/communicating-with-self-hosted-runners
- GitHub, About the GITHUB_TOKEN (eventos que no lanzan workflows): https://docs.github.com/en/actions/automating-your-workflow-with-github-actions/authenticating-with-the-github_token
- GitHub, Triggering CI desde PR creados por automatizaciones: https://github.github.io/gh-aw/reference/triggering-ci
- OWASP, GitHub Actions Security Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/GitHub_Actions_Security_Cheat_Sheet.html
- Microsoft, VisualStudio.Extensibility, crear una extensión sencilla: https://learn.microsoft.com/visualstudio/extensibility/visualstudio.extensibility/get-started/tutorial-create-simple-extension
- Microsoft, VisualStudio.Extensibility, ventana Salida: https://learn.microsoft.com/visualstudio/extensibility/visualstudio.extensibility/output-window/output-window
- Microsoft, Servidores MCP en Visual Studio: https://learn.microsoft.com/visualstudio/ide/mcp-servers
- VS Code, Servidores MCP: https://code.visualstudio.com/docs/agent-customization/mcp-servers
- VS Code, AI extensibility overview: https://code.visualstudio.com/api/extension-guides/ai/ai-extensibility-overview
