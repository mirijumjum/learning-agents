# 8. Arquitectura final: Palantir Foundry, servidor local y extensiones para VS y VS Code

Decisión: los modelos se usan a través de **Palantir Foundry (AIP)**; en un **servidor local**
corren el orquestador de agentes (DevFactory) y un **runner de GitHub Actions**; los desarrolladores
lo usan desde **dos extensiones propias**, una para Visual Studio y otra para VS Code.

Esta guía va en el orden en que conviene hacerlo. Cada fase termina con una comprobación: no pasar
a la siguiente sin que funcione la anterior.

## 8.1 Valoración

**La decisión es buena**, por tres motivos:

1. **El modelo ya está contratado y gobernado.** Foundry ofrece un proxy con la misma forma que las
   APIs de OpenAI y Anthropic, y aplica las reglas de AIP de la empresa (retención cero,
   georrestricción, límites de uso, consumo visible en *Resource Management*). Es más fácil de
   aprobar que abrir una cuenta nueva con un proveedor.
2. **El servidor no necesita GPU.** Es la "versión B" de [02-modelos-y-costes.md](02-modelos-y-costes.md):
   16 GB de RAM y 500 GB de disco bastan.
3. **El código ya existente sirve casi sin cambios.** DevFactory tiene ahora un proveedor `foundry`
   ([src/devfactory/foundry.py](../../src/devfactory/foundry.py)): basta con cambiar el fichero de
   configuración.

**Puntos de atención** (ninguno bloquea, pero hay que resolverlos):

| Punto | Por qué importa | Qué hacer |
|---|---|---|
| La "API key" de Foundry es un *token* | Un token personal caduca y actúa en nombre de quien lo creó: si esa persona se va, el servidor deja de funcionar | Probar con el token personal; en el servidor usar una **aplicación de terceros con client credentials** (8.3) |
| El modelo se elige por su **RID** | No vale `gpt-5` o `claude-...`: hay que copiar el identificador del *Model Catalog* | Pedir al administrador de Foundry qué modelos hay habilitados |
| Límites de uso de AIP | Una cadena de 8 agentes hace decenas de llamadas por tarea | Ver el consumo en *Resource Management* la primera semana |
| El código sale hacia Foundry | Sale de la red, aunque a un proveedor ya contratado | Confirmarlo por escrito con seguridad antes de usar código real |
| Runner y orquestador en la misma máquina | Quien pueda escribir un workflow ejecuta comandos en el servidor que guarda el secreto de Foundry | Usuario separado, sin grupo `docker`, solo repositorios privados (8.5) |
| Dos extensiones | Son dos lenguajes (TypeScript y C#) y dos formas de distribuir | Extensiones **finas**: solo hablan con la API de DevFactory; toda la lógica queda en el servidor |

**Regla de oro de toda la arquitectura:** el secreto de Foundry **solo vive en el servidor**. Las
extensiones y GitHub Actions conocen únicamente la dirección de DevFactory y un token de
DevFactory. Si un portátil se pierde, se cambia un token de DevFactory, no el de Foundry.

## 8.2 Cómo encaja todo

```mermaid
flowchart LR
    subgraph PCs["PCs de desarrollo"]
        VS["Visual Studio<br/>extensión DevFactory"]
        VSC["VS Code<br/>extensión DevFactory"]
    end
    subgraph GH["github.com"]
        WF["Workflow DevFactory<br/>(workflow_dispatch)"]
    end
    subgraph SRV["Servidor local (Ubuntu)"]
        CADDY["Caddy :443<br/>HTTPS"]
        DF["DevFactory :8080<br/>orquestador de agentes"]
        SB["Sandbox Docker<br/>ejecuta los tests"]
        RUN["Runner de GitHub Actions<br/>usuario ghrunner"]
    end
    FOUNDRY["Palantir Foundry<br/>/api/v2/llm/proxy/..."]

    VS -- "HTTPS + token DevFactory" --> CADDY
    VSC -- "HTTPS + token DevFactory" --> CADDY
    CADDY --> DF
    DF --> SB
    DF -- "HTTPS saliente + token Foundry" --> FOUNDRY
    RUN -- "pregunta por trabajos (saliente)" --> WF
    RUN -- "HTTPS + token DevFactory" --> CADDY
```

Conexiones de red que hay que pedir a IT:

| Desde | Hacia | Puerto | Para qué |
|---|---|---|---|
| Red de desarrollo | Servidor | 443 entrante | Extensiones y navegador |
| Servidor | `<empresa>.palantirfoundry.com` | 443 saliente | Modelos |
| Servidor | `github.com`, `*.actions.githubusercontent.com` y dominios del runner | 443 saliente | Runner (no necesita puertos entrantes) |

## 8.3 Fase 1: Foundry (1 a 2 días, casi todo es esperar permisos)

### Lo que hay que pedir al administrador de Foundry

1. Que **AIP esté habilitado** en la instancia y que tu usuario pueda usar las capacidades de AIP
   para desarrolladores.
2. Los **RID** de los modelos permitidos, sacados del *Model Catalog*. Hacen falta dos:
   - uno **potente** para analista, programador y tests (un Claude Sonnet/Opus o un GPT grande);
   - uno **rápido** para documentación y traducción (un Claude Haiku o un GPT pequeño).
   Si los dos son Claude, se usa el proxy `anthropic`; si son GPT, el `openai`. No se pueden mezclar
   en el mismo servidor con la versión actual del código.
3. Una **aplicación de terceros** (*Developer Console*) de tipo servidor, con el flujo
   **client credentials** y el permiso (*scope*) `api:use-language-models-execute`. Te darán un
   `client_id` y un `client_secret`. Su usuario de servicio necesita acceso a los modelos.
4. Los **límites de uso** de la instancia y quién paga el consumo (para la imputación de costes).

Los nombres exactos de los menús de Foundry cambian entre versiones: pedirlo con estas palabras al
administrador funciona mejor que buscarlo uno mismo.

### Prueba 1: Foundry responde (desde tu PC, con un token personal)

En Foundry, crea un token personal desde tu perfil (*Account → Settings → Tokens*), con la caducidad
más corta posible. Después:

```powershell
$env:FOUNDRY_URL = "https://<empresa>.palantirfoundry.com"
```

```powershell
$env:FOUNDRY_TOKEN = Read-Host "Token de Foundry" -MaskInput
```

Si el modelo es GPT (proxy OpenAI):

```powershell
$body = @{ model = "ri.language-model-service..language-model.<rid>"; messages = @(@{ role = "user"; content = "di hola" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/openai/v1/chat/completions" -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

Si el modelo es Claude (proxy Anthropic; `max_tokens` es obligatorio):

```powershell
$body = @{ model = "ri.language-model-service..language-model.<rid>"; max_tokens = 100; messages = @(@{ role = "user"; content = "di hola" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/anthropic/v1/messages" -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

| Respuesta | Significa |
|---|---|
| Un JSON con el texto | Todo bien |
| 401 | Token caducado o mal copiado |
| 403 | Tu usuario no puede usar AIP o ese modelo |
| 404 | La ruta o el RID están mal |
| 429 | Límite de uso alcanzado |

### Prueba 2: DevFactory con Foundry (desde tu PC)

```powershell
pip install -e ".[anthropic]"
```

```powershell
$env:DEVFACTORY_PROVIDER = "foundry"; $env:DEVFACTORY_FOUNDRY_URL = $env:FOUNDRY_URL; $env:DEVFACTORY_FOUNDRY_API = "anthropic"
```

```powershell
$env:DEVFACTORY_MODEL_STRONG = "ri.language-model-service..language-model.<rid-potente>"; $env:DEVFACTORY_MODEL_FAST = "ri.language-model-service..language-model.<rid-rapido>"
```

```powershell
devfactory run "Un conversor de temperaturas por línea de comandos" --languages en
```

(`DEVFACTORY_FOUNDRY_API = "openai"` si los modelos son GPT; entonces el extra `[anthropic]` no hace falta.)

**Comprobación de la fase:** la tarea termina, la carpeta de salida tiene `task.txt`, código, tests y
documentación, y el consumo aparece en *Resource Management*.

> El proveedor `foundry` está probado contra un Foundry simulado (token por client credentials,
> renovación, proxy OpenAI y Anthropic: [tests/test_devfactory_foundry.py](../../tests/test_devfactory_foundry.py)).
> **No está probado contra un Foundry real**: esta prueba 2 es la primera vez.

## 8.4 Fase 2: el servidor (1 día)

Seguir [03-instalacion.md](03-instalacion.md) del 3.1 al 3.7, con dos cambios:

- En 3.2, instalar el extra si los modelos son Claude:
  `sudo /opt/devfactory/.venv/bin/pip install -e "/opt/devfactory/src[anthropic]"`.
- En 3.4, partir de [server.foundry.env](../../deploy/devfactory/server.foundry.env) y rellenar
  `FOUNDRY_CLIENT_ID` y `FOUNDRY_CLIENT_SECRET` (no el token personal):

```bash
sudo cp /opt/devfactory/src/deploy/devfactory/server.foundry.env /etc/devfactory/devfactory.env
sudo nano /etc/devfactory/devfactory.env
sudo chown root:root /etc/devfactory/devfactory.env && sudo chmod 600 /etc/devfactory/devfactory.env
```

Antes de arrancar el servicio, comprobar que el servidor llega a Foundry:

```bash
curl -sS -o /dev/null -w "%{http_code}\n" https://<empresa>.palantirfoundry.com/
```

Si no responde, falta la regla de salida o hay un proxy corporativo: en ese caso, descomentar
`HTTPS_PROXY` y `NO_PROXY` en el fichero de configuración (los clientes de Python los respetan).

**Comprobación de la fase:** el 3.9 de [03-instalacion.md](03-instalacion.md) funciona desde un PC
de desarrollo y `journalctl -u devfactory` no muestra errores de autenticación.

## 8.5 Fase 3: runner de GitHub Actions en el mismo servidor (medio día)

El runner **no necesita puertos de entrada**: pregunta a GitHub por trabajos. El riesgo es otro: los
workflows ejecutan comandos en el servidor. Por eso:

| Medida | Cómo |
|---|---|
| Usuario propio, sin privilegios | `ghrunner`, **fuera** del grupo `docker` (estar en `docker` equivale a ser root y daría acceso al secreto de Foundry) |
| Sin acceso a la configuración | `/etc/devfactory/devfactory.env` ya es `root:root 600`; comprobarlo |
| Solo repositorios privados | Runner registrado en **un** repositorio privado, o en un grupo de runners de la organización limitado a repositorios concretos |
| Solo lanzamiento manual | El workflow usa `workflow_dispatch`; desactivar workflows de *forks* en *Settings → Actions* |
| Pocos con permiso de escritura | Quien puede escribir en el repositorio puede cambiar el workflow |

Pasos en el servidor:

```bash
sudo useradd --create-home --shell /bin/bash ghrunner
id ghrunner                       # no debe aparecer "docker"
sudo snap install powershell --classic   # el workflow usa pwsh
```

Confiar en el certificado de Caddy (si se usa `tls internal`):

```bash
sudo cp /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt /usr/local/share/ca-certificates/devfactory-caddy.crt
sudo update-ca-certificates
```

En GitHub: repositorio privado → *Settings → Actions → Runners → New self-hosted runner → Linux*.
GitHub muestra los comandos de descarga y un token de registro de un solo uso. Ejecutarlos como
`ghrunner` y añadir la etiqueta `devfactory`:

```bash
sudo -iu ghrunner
mkdir actions-runner && cd actions-runner
# ... los comandos curl y tar que muestra GitHub ...
./config.sh --url https://github.com/<org>/<repo> --token <token-de-registro> --labels devfactory --name devfactory-srv --unattended
exit
cd /home/ghrunner/actions-runner && sudo ./svc.sh install ghrunner && sudo ./svc.sh start
```

Después, en el repositorio:

1. Copiar [clients/devfactory.ps1](../../clients/devfactory.ps1) al repositorio y
   [github-actions.yml](../../deploy/devfactory/github-actions.yml) a `.github/workflows/devfactory.yml`.
2. Crear el secreto `DEVFACTORY_API_TOKEN` y la variable `DEVFACTORY_URL` (`https://devfactory.lan`).

**Comprobación de la fase:** *Actions → DevFactory → Run workflow* termina y deja el artefacto
`devfactory-result`. Y, como `ghrunner`, `cat /etc/devfactory/devfactory.env` debe dar
*Permission denied*.

Mejora para más adelante: runners **efímeros** (`--ephemeral`, un registro nuevo por trabajo), que no
arrastran estado de un trabajo a otro. Exigen automatizar el registro con una GitHub App; no merece
la pena en el piloto.

## 8.6 Fase 4: preparar la API para las extensiones (2 a 3 días de servidor)

> **Actualización**: las cuatro cosas de esta tabla ya están hechas: historial, cancelar, identidad de
> cada desarrollador (con su propio login de Foundry, sin token compartido) y trabajo sobre el código
> existente (rutas `/v1/assist/*`). Detalles en [09-extension-visual-studio.md](09-extension-visual-studio.md).

La API actual ([04-agentes.md](04-agentes.md)) ya basta para una primera versión de las extensiones:
enviar una petición, ver el progreso y descargar el resultado. Para que sean cómodas faltaban cuatro
cosas; conviene añadirlas en este orden:

| Cambio | Por qué | Esfuerzo |
|---|---|---|
| `GET /v1/jobs` (los últimos trabajos) | Las extensiones pueden mostrar un historial | Pequeño |
| `POST /v1/jobs/{id}/cancel` | Poder parar una tarea mal pedida sin gastar consumo de Foundry | Pequeño |
| Un token por desarrollador | Saber quién pidió qué, y revocar a una persona sin cambiar el de todos | Medio |
| Campo `context` con ficheros del proyecto | Hoy DevFactory crea proyectos **nuevos**; para trabajar sobre código existente el analista y el programador tienen que verlo | Grande: cambia el flujo de agentes |

Con el campo `context`, el código del proyecto del desarrollador también sale hacia Foundry: es lo
que hay que confirmar con seguridad (8.1).

## 8.7 Fase 5: extensión de VS Code (1 a 2 semanas)

Empezar por VS Code: se desarrolla más rápido, el mismo código funciona en Windows, Linux y macOS, y
sirve de modelo para la de Visual Studio.

### Qué hace la primera versión

- Comando **DevFactory: Guardar token** → pide el token y lo guarda en el almacén cifrado de VS Code
  (`SecretStorage`), nunca en `settings.json`.
- Comando **DevFactory: Generar** → toma como petición la selección (o pregunta), la envía, muestra
  el progreso en una notificación y en el panel *Output*, y descomprime el resultado en
  `devfactory-out/<id>` dentro del proyecto abierto.
- Ajustes `devfactory.url` y `devfactory.languages`.

No usar la API de *chat participants* (`@devfactory` en el chat de Copilot): VS Code la marca como
obsoleta. Si más adelante se quiere que el agente de Copilot llame a DevFactory, la vía actual es
registrarlo como herramienta (*Language Model Tools API*).

### Paso a paso

1. Instalar Node.js 20 o superior y Git.
2. Crear el esqueleto (elegir *New Extension (TypeScript)*, nombre `devfactory`, gestor `npm`):

   ```powershell
   npx --package yo --package generator-code -- yo code
   ```

3. Añadir la librería para descomprimir:

   ```powershell
   npm install adm-zip; npm install --save-dev @types/adm-zip
   ```

4. En `package.json`, sustituir la sección `contributes` por:

   ```json
   "contributes": {
     "commands": [
       { "command": "devfactory.generate", "title": "DevFactory: Generar" },
       { "command": "devfactory.setToken", "title": "DevFactory: Guardar token" }
     ],
     "configuration": {
       "title": "DevFactory",
       "properties": {
         "devfactory.url": { "type": "string", "default": "https://devfactory.lan", "description": "Dirección del servidor DevFactory" },
         "devfactory.languages": { "type": "array", "items": { "type": "string" }, "default": ["en"], "description": "Idiomas a los que traducir la documentación" }
       }
     }
   }
   ```

5. Sustituir `src/extension.ts` por:

   ```ts
   import * as vscode from "vscode";
   import * as fs from "fs";
   import * as path from "path";
   import AdmZip = require("adm-zip");

   const SECRET = "devfactory.token";
   const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

   export function activate(context: vscode.ExtensionContext) {
     const output = vscode.window.createOutputChannel("DevFactory");
     context.subscriptions.push(
       output,
       vscode.commands.registerCommand("devfactory.setToken", async () => {
         const token = await vscode.window.showInputBox({ prompt: "Token de DevFactory", password: true, ignoreFocusOut: true });
         if (token) {
           await context.secrets.store(SECRET, token.trim());
           vscode.window.showInformationMessage("Token guardado.");
         }
       }),
       vscode.commands.registerCommand("devfactory.generate", () => generate(context, output))
     );
   }

   async function generate(context: vscode.ExtensionContext, output: vscode.OutputChannel) {
     const config = vscode.workspace.getConfiguration("devfactory");
     const url = config.get<string>("url", "").replace(/\/+$/, "");
     const languages = config.get<string[]>("languages", ["en"]);
     const token = await context.secrets.get(SECRET);
     const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
     if (!url || !token || !folder) {
       vscode.window.showErrorMessage("Falta la URL, el token (DevFactory: Guardar token) o una carpeta abierta.");
       return;
     }
     const editor = vscode.window.activeTextEditor;
     const selected = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : "";
     const prompt = selected || (await vscode.window.showInputBox({ prompt: "¿Qué hay que construir?", ignoreFocusOut: true }));
     if (!prompt) return;

     const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
     const call = async (route: string, init: RequestInit = {}) => {
       const response = await fetch(url + route, { ...init, headers });
       if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
       return response;
     };

     output.show(true);
     await vscode.window.withProgress(
       { location: vscode.ProgressLocation.Notification, title: "DevFactory", cancellable: true },
       async (progress, cancel) => {
         try {
           const created = await call("/v1/jobs", { method: "POST", body: JSON.stringify({ prompt, languages }) });
           const job = (await created.json()) as { id: string };
           output.appendLine(`Trabajo ${job.id} en cola.`);
           let seen = 0;
           let state: any;
           do {
             await sleep(10_000);
             if (cancel.isCancellationRequested) {
               output.appendLine(`Dejas de esperar; el trabajo ${job.id} sigue en el servidor.`);
               return;
             }
             state = await (await call(`/v1/jobs/${job.id}`)).json();
             for (const line of state.progress.slice(seen)) output.appendLine(line);
             seen = state.progress.length;
             progress.report({ message: state.progress.at(-1) ?? state.status });
           } while (state.status !== "done" && state.status !== "error");

           const zip = Buffer.from(await (await call(`/v1/jobs/${job.id}/artifacts.zip`)).arrayBuffer());
           const target = path.join(folder, "devfactory-out", job.id.slice(0, 8));
           extract(zip, target);
           output.appendLine(`Ficheros en ${target}`);
           if (state.status === "error") vscode.window.showErrorMessage(`DevFactory: ${state.error}`);
           else vscode.window.showInformationMessage(`DevFactory: ${state.result.status}. Lee primero task.txt.`);
           await vscode.window.showTextDocument(vscode.Uri.file(path.join(target, "task.txt")));
         } catch (error) {
           vscode.window.showErrorMessage(`DevFactory: ${error}`);
         }
       }
     );
   }

   // Descomprime sin dejar que una entrada escriba fuera de la carpeta destino.
   function extract(data: Buffer, target: string) {
     const root = path.resolve(target);
     for (const entry of new AdmZip(data).getEntries()) {
       const destination = path.resolve(root, entry.entryName);
       if (!destination.startsWith(root + path.sep)) throw new Error(`Ruta no permitida en el zip: ${entry.entryName}`);
       if (!entry.isDirectory) {
         fs.mkdirSync(path.dirname(destination), { recursive: true });
         fs.writeFileSync(destination, entry.getData());
       }
     }
   }

   export function deactivate() {}
   ```

6. Probar con **F5**: se abre una segunda ventana de VS Code con la extensión cargada. Ejecutar
   *DevFactory: Guardar token* y después *DevFactory: Generar* desde la paleta (`Ctrl+Shift+P`).
7. Empaquetar:

   ```powershell
   npx @vscode/vsce package
   ```

8. Instalar en cada PC (o dejar el `.vsix` en una carpeta compartida):

   ```powershell
   code --install-extension .\devfactory-0.0.1.vsix
   ```

**Errores típicos:** `fetch failed` / `self-signed certificate` → el PC no confía en el certificado
del servidor: instalar el certificado raíz de Caddy (3.7) o, mejor, usar un certificado de la CA de
la empresa. `401` → token mal guardado.

**Comprobación de la fase:** dos compañeros instalan el `.vsix`, generan una tarea cada uno y
encuentran el resultado en su proyecto.

## 8.8 Fase 6: extensión de Visual Studio (2 a 3 semanas)

> **Actualización**: la extensión completa (proponer, aplicar y refinar cambios, pruebas, revisión,
> login de Foundry por desarrollador) está en [`clients/visualstudio`](../../clients/visualstudio) y se
> explica en [09-extension-visual-studio.md](09-extension-visual-studio.md). Esta sección queda como
> referencia de la primera versión, más sencilla.

Usar el modelo nuevo, **VisualStudio.Extensibility** (C#, .NET 8, se ejecuta fuera del proceso de
Visual Studio, así que un fallo de la extensión no tumba el IDE). Necesita Visual Studio 2022 17.9 o
posterior. El modelo antiguo (VSSDK) solo hace falta para cosas que el nuevo aún no ofrece.

### Qué hace la primera versión

Lo mismo que la de VS Code, con dos simplificaciones para no depender de APIs en preview:

- La petición es **la selección**, o el fichero entero si no hay selección (como la herramienta
  externa de [05-uso.md](05-uso.md), que ya conocen).
- La URL y el token se leen de las variables de usuario `DEVFACTORY_URL` y `DEVFACTORY_API_TOKEN`
  (las mismas de [05-uso.md](05-uso.md)). Pasar al Administrador de credenciales de Windows en la
  versión 2.

### Paso a paso

1. En el *Visual Studio Installer*, añadir la carga de trabajo **Desarrollo de extensiones de Visual Studio**.
2. *Crear un proyecto → VisualStudio.Extensibility Extension*, nombre `DevFactory.VisualStudio`.
3. Sustituir el comando de ejemplo (`Command1.cs`) por:

   ```csharp
   using System.IO.Compression;
   using System.Net.Http.Headers;
   using System.Net.Http.Json;
   using System.Text.Json;
   using Microsoft.VisualStudio.Extensibility;
   using Microsoft.VisualStudio.Extensibility.Commands;
   using Microsoft.VisualStudio.Extensibility.Documents;
   using Microsoft.VisualStudio.Extensibility.Shell;

   namespace DevFactory.VisualStudio;

   [VisualStudioContribution]
   internal class GenerateCommand : Command
   {
       private OutputChannel? output;

       public override CommandConfiguration CommandConfiguration => new("DevFactory: generar desde la selección")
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
           var url = Environment.GetEnvironmentVariable("DEVFACTORY_URL")?.TrimEnd('/');
           var token = Environment.GetEnvironmentVariable("DEVFACTORY_API_TOKEN");
           using var view = await context.GetActiveTextViewAsync(ct);
           if (url is null || token is null || view is null)
           {
               await Extensibility.Shell().ShowPromptAsync(
                   "Abre un fichero y define DEVFACTORY_URL y DEVFACTORY_API_TOKEN.", PromptOptions.OK, ct);
               return;
           }
           var selection = view.Selection.Extent.CopyToString();
           var prompt = string.IsNullOrWhiteSpace(selection) ? view.Document.Text.CopyToString() : selection;
           var target = Path.Combine(Path.GetDirectoryName(view.Document.Uri.LocalPath)!, "devfactory-out");

           using var http = new HttpClient { BaseAddress = new Uri(url + "/"), Timeout = TimeSpan.FromMinutes(5) };
           http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
           try
           {
               var created = await http.PostAsJsonAsync("v1/jobs", new { prompt, languages = new[] { "en" } }, ct);
               created.EnsureSuccessStatusCode();
               var id = (await created.Content.ReadFromJsonAsync<JsonElement>(ct)).GetProperty("id").GetString()!;
               await Write($"Trabajo {id} en cola.");

               JsonElement state;
               var seen = 0;
               do
               {
                   await Task.Delay(TimeSpan.FromSeconds(10), ct);
                   state = await http.GetFromJsonAsync<JsonElement>($"v1/jobs/{id}", ct);
                   var lines = state.GetProperty("progress").EnumerateArray().Select(l => l.GetString()).ToList();
                   foreach (var line in lines.Skip(seen)) await Write(line ?? "");
                   seen = lines.Count;
               } while (state.GetProperty("status").GetString() is not ("done" or "error"));

               var folder = Path.Combine(target, id[..8]);
               await using (var zip = await http.GetStreamAsync($"v1/jobs/{id}/artifacts.zip", ct))
               {
                   // ExtractToDirectory rechaza entradas que salgan de la carpeta destino.
                   ZipFile.ExtractToDirectory(zip, folder, overwriteFiles: true);
               }
               await Write($"Ficheros en {folder}. Lee primero task.txt.");
           }
           catch (Exception ex) when (ex is not OperationCanceledException)
           {
               await Write($"Error: {ex.Message}");
           }
       }

       private Task Write(string line) => output?.Writer.WriteLineAsync(line) ?? Task.CompletedTask;
   }
   ```

4. Probar con **F5**: se abre una instancia experimental de Visual Studio. Abrir un fichero `.txt`
   con la petición, seleccionarla y lanzar *Herramientas → DevFactory: generar desde la selección*.
   El progreso sale en la ventana *Salida*, canal *DevFactory*.
5. Al compilar en *Release* se genera el `.vsix` en `bin\Release`. Se instala con doble clic, o
   desde una **galería privada** (un fichero Atom en una carpeta compartida que se añade en
   *Herramientas → Opciones → Entorno → Extensiones*), que además avisa de las actualizaciones.

Las APIs de la ventana *Salida* de VisualStudio.Extensibility están todavía en preview: si la
plantilla trae otra versión y algo no compila, compararlo con el ejemplo `OutputWindowSample` del
repositorio oficial `microsoft/VSExtensibility`.

**Comprobación de la fase:** igual que en VS Code, con dos compañeros que usen Visual Studio.

## 8.9 Fase 7: puesta en marcha y medida (2 semanas de piloto)

1. Repartir los tokens de DevFactory en mano o por un gestor de contraseñas, nunca por chat o correo.
2. Revisar cada semana: consumo en *Resource Management* de Foundry, tareas terminadas frente a
   fallidas (`/var/lib/devfactory/jobs`) y la opinión de quien lo usa.
3. Decidir con los criterios de [06-seguridad-y-operacion.md](06-seguridad-y-operacion.md#66-cómo-saber-si-merece-la-pena).

## 8.10 Calendario orientativo

| Semana | Trabajo | Resultado |
|---|---|---|
| 0 | Pedir permisos de Foundry, servidor, DNS, salida a Internet, aprobación de seguridad | Peticiones enviadas (es lo que más tarda) |
| 1 | Fase 1 y 2: Foundry desde el PC y servidor instalado | Una tarea real hecha con Foundry desde el servidor |
| 1 | Fase 3: runner | El workflow funciona |
| 2 | Fase 4 (historial y cancelar) y fase 5 (VS Code) | `.vsix` de VS Code en manos de dos personas |
| 3-4 | Fase 6 (Visual Studio) | `.vsix` de Visual Studio en manos de dos personas |
| 5-6 | Fase 7: piloto | Decisión de seguir, ajustar o parar |

## 8.11 Lista de comprobación

- [ ] AIP habilitado y RID de los dos modelos
- [ ] Aplicación de terceros con client credentials y `api:use-language-models-execute`
- [ ] Seguridad ha aprobado que el código salga hacia Foundry
- [ ] Prueba 1 (Foundry responde) y prueba 2 (DevFactory con Foundry) desde el PC
- [ ] Servidor instalado con `server.foundry.env`, sin token personal
- [ ] HTTPS con certificado en el que confían los PCs
- [ ] Runner como `ghrunner`, fuera de `docker`, sin poder leer `/etc/devfactory/devfactory.env`
- [ ] Workflow ejecutado con éxito
- [ ] Extensión de VS Code instalada por dos personas
- [ ] Extensión de Visual Studio instalada por dos personas
- [ ] Consumo de Foundry revisado al final de la primera semana

## Fuentes

- Palantir: [LLM-provider compatible APIs](https://www.palantir.com/docs/foundry/aip/llm-provider-compatible-apis),
  [OpenAI chat completions proxy](https://palantir.com/docs/foundry/api/v2/llm-apis/models/openai-chat-completions-proxy/),
  [Anthropic messages proxy](https://palantir.com/docs/foundry/api/v2/llm-apis/models/anthropic-messages-proxy/)
- Visual Studio: [Crear una extensión sencilla](https://learn.microsoft.com/visualstudio/extensibility/visualstudio.extensibility/get-started/tutorial-create-simple-extension),
  [Ventana Salida](https://learn.microsoft.com/visualstudio/extensibility/visualstudio.extensibility/output-window/output-window)
- VS Code: [Chat Participant API (obsoleta)](https://code.visualstudio.com/api/extension-guides/ai/chat),
  [AI extensibility overview](https://code.visualstudio.com/api/extension-guides/ai/ai-extensibility-overview)
- Runners: [OWASP GitHub Actions Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/GitHub_Actions_Security_Cheat_Sheet.html)
