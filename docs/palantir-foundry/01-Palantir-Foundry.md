# Palantir Foundry: qué es, cómo se usa y un ejemplo aplicado al desarrollo de software

**Versión:** 1.0 · **Fecha:** 2026-12-15 · **Idioma:** español

**Contexto:** la empresa usará los modelos de lenguaje (LLM) de Palantir Foundry como motor de un orquestador de agentes que corre en un servidor local y se lanza desde GitHub Actions.

## 1. Resumen

Palantir Foundry es una plataforma empresarial de datos: conecta las fuentes de información de una organización, las limpia y transforma, las modela como objetos de negocio (la **Ontología**) y construye aplicaciones y automatizaciones encima. Su capa de inteligencia artificial, **AIP**, da acceso gobernado a modelos de lenguaje de varios proveedores.

Para un equipo de desarrollo de software, la pieza que más interesa es el **proxy de modelos de AIP**: una API con la misma forma que las de OpenAI y Anthropic, servida desde la instancia de Foundry de la empresa. Permite que un programa externo, como nuestro orquestador de agentes, use los modelos contratados con las reglas de la empresa (sin retención de datos por el proveedor, georrestricción, límites de consumo y auditoría) sin contratar nada nuevo.

Este documento explica qué es Foundry (sección 2), sus piezas (3), cómo funcionan los modelos dentro de AIP (4), cómo se autentica un programa externo (5), los pasos para empezar a usarlo (6) y un ejemplo completo aplicado al desarrollo: revisar pull requests y proponer tests desde GitHub Actions (7). La sección 9 resume qué es viable y qué no; el análisis detallado de la arquitectura completa está en el documento *Extensiones para Visual Studio y VS Code*.

> Los nombres de menús y pantallas de Foundry cambian entre versiones y cada empresa activa unas funciones u otras. Donde este documento dice "pedir al administrador", es porque depende de la configuración de vuestra instancia.

## 2. Qué es Palantir Foundry

### 2.1 La idea

Foundry parte de una observación: en una empresa grande los datos están repartidos en decenas de sistemas (ERP, CRM, bases de datos, hojas de cálculo, sensores) y cada equipo los copia y transforma a su manera. Foundry los reúne en un único sitio con control de permisos, historial y **linaje** (de dónde viene cada dato y qué se ha hecho con él), y los presenta como objetos que entiende el negocio: un *Pedido*, un *Cliente*, una *Máquina*, una *Incidencia*.

Sobre esos objetos se construyen paneles, aplicaciones operativas, modelos y, con AIP, agentes y funciones que usan modelos de lenguaje con acceso controlado a los datos.

### 2.2 Para qué lo usan las empresas

| Uso típico | Ejemplo |
|---|---|
| Integración de datos | Unificar inventario de varias plantas y sistemas |
| Análisis y paneles | Indicadores de producción, cadena de suministro, finanzas |
| Aplicaciones operativas | Una aplicación para que el equipo de mantenimiento priorice averías y registre acciones |
| Automatización con IA | Clasificar incidencias, resumir informes, proponer acciones sobre objetos de la Ontología |
| Acceso gobernado a modelos de lenguaje | Que cualquier aplicación interna use LLM con las reglas de la empresa |

### 2.3 Cómo se despliega

Foundry es un producto comercial de Palantir. Normalmente lo opera Palantir como servicio en la nube, en una instancia dedicada a la empresa con una dirección propia (por ejemplo `https://<empresa>.palantirfoundry.com`). No se instala en un servidor propio como un programa más. El coste es contractual y se mide en **compute-seconds** (segundos de cómputo) consumidos por cada pieza, incluidos los modelos de lenguaje.

### 2.4 No confundir con Microsoft Foundry

**Microsoft Foundry** (antes Azure AI Foundry) es un producto distinto, de Microsoft, para crear aplicaciones y agentes de IA sobre Azure. Comparten la palabra "Foundry" y nada más. En este documento "Foundry" siempre es **Palantir Foundry**.

## 3. Las piezas de la plataforma

![Figura 1](img/f1-capas.png)

| Pieza | Para qué sirve | Interés para desarrollo de software |
|---|---|---|
| Data Connection | Conectores y sincronizaciones con los sistemas de origen | Bajo: lo gestiona el equipo de datos |
| Pipeline Builder | Transformaciones de datos visuales, sin código | Bajo |
| Code Repositories | Transformaciones en Python, SQL o Java, con control de versiones y ramas dentro de Foundry | Medio: es "programar dentro de Foundry" |
| Ontología | Modelo de objetos de negocio, sus enlaces y las acciones que se pueden hacer sobre ellos | Medio: si los agentes tuvieran que consultar datos de negocio |
| Workshop, Slate, Quiver | Construcción de aplicaciones y paneles | Bajo |
| OSDK (Ontology SDK) | Bibliotecas generadas (TypeScript, Python, Java) para usar la Ontología desde aplicaciones propias | Medio |
| AIP: Model Catalog | Lista de modelos de lenguaje disponibles en la instancia y su identificador (RID) | **Alto** |
| AIP: proxy de modelos | API compatible con OpenAI y Anthropic para usar esos modelos desde fuera | **Alto: es lo que usará el orquestador** |
| AIP Logic, Agent Studio | Funciones y agentes con LLM construidos dentro de Foundry | Medio: alternativa a un orquestador propio, pero vive dentro de Foundry |
| AIP Assist | Asistente dentro de la propia plataforma | Bajo |
| Developer Console | Registro de aplicaciones externas, permisos (*scopes*) y credenciales | **Alto: de aquí sale la credencial del servidor** |
| Control Panel | Administración de la instancia | Lo usa el administrador |
| Resource Management | Consumo de cómputo, incluido el de los modelos | **Alto: para vigilar el gasto** |
| VS Code workspaces y extensión de Palantir para VS Code | Desarrollar transformaciones de Foundry con VS Code, dentro de Foundry o en local | Solo si se programa *para* Foundry |
| Palantir MCP | Servidor MCP para que asistentes de IA del IDE lean datos y metadatos de Foundry | Opcional, ver sección 8 |

## 4. AIP: los modelos de lenguaje dentro de Foundry

### 4.1 Model Catalog y RID

Cada modelo disponible en la instancia aparece en el **Model Catalog** con un identificador de recurso (**RID**), por ejemplo `ri.language-model-service..language-model.anthropic-claude-...` o `ri.language-model-service..language-model.gpt-...`. Al llamar al proxy, el campo `model` lleva ese RID, no el nombre comercial del modelo. Qué modelos aparecen depende de lo que la empresa tenga habilitado y de la región.

### 4.2 El proxy compatible con OpenAI y Anthropic

Foundry expone, bajo su propia dirección, rutas con la misma forma que las APIs de los proveedores. Un programa que ya sabe hablar con OpenAI o con Anthropic solo tiene que cambiar la dirección base, el token y el nombre del modelo.

| API | Ruta en Foundry | Uso |
|---|---|---|
| OpenAI Chat Completions | `POST /api/v2/llm/proxy/openai/v1/chat/completions` | Modelos GPT |
| OpenAI Responses | `POST /api/v2/llm/proxy/openai/v1/responses` | Modelos GPT, API nueva de OpenAI |
| OpenAI Embeddings | `POST /api/v2/llm/proxy/openai/v1/embeddings` | Vectores para búsqueda semántica |
| Anthropic Messages | `POST /api/v2/llm/proxy/anthropic/v1/messages` | Modelos Claude |

Detalles prácticos:

- La autenticación es siempre `Authorization: Bearer <token de Foundry>`. Con el SDK de Anthropic hay que pasar el token como `auth_token` (no como `api_key`), porque Anthropic usa otra cabecera por defecto.
- La cabecera opcional `X-Palantir-session-id` agrupa las llamadas de una misma conversación y mejora el aprovechamiento de la caché de prompts. Conviene enviar el identificador del trabajo del orquestador.
- La documentación de Palantir no detalla qué funciones avanzadas de cada proveedor están soportadas (streaming, llamadas a herramientas). El orquestador no debe depender de ellas sin probarlas antes.

### 4.3 Gobierno: qué garantiza y qué no

| Garantiza (según la documentación de Palantir) | No garantiza |
|---|---|
| Las mismas reglas que el resto de AIP: retención cero por parte del proveedor del modelo y georrestricción, si la empresa las tiene configuradas | Que el código no salga de la red de la empresa: sale hacia Foundry y, desde allí, hacia el proveedor del modelo |
| Límites de uso (*rate limiting*) y registro del consumo en Resource Management | Que un modelo concreto esté disponible: depende del contrato y la región |
| Solo se habilitan las funciones del proveedor compatibles con esas reglas | Un precio público: el coste depende del contrato |

**Consecuencia:** antes de enviar código de la empresa a los modelos de Foundry, seguridad debe aprobar que ese código pueda salir a Foundry. Normalmente es más fácil de aprobar que un proveedor nuevo, porque Foundry ya tiene un contrato y unas reglas de tratamiento de datos.

### 4.4 Coste y límites

- El consumo de los modelos se mide en compute-seconds por cantidad de tokens, con una tarifa distinta para cada modelo. Palantir no publica precios: hay que pedir las tarifas de vuestro contrato.
- La capacidad de modelos se reparte en la instancia y hay límites por minuto. Una cadena de agentes hace decenas de llamadas por tarea: conviene limitar el número de trabajos simultáneos en el orquestador y revisar Resource Management la primera semana.

## 5. Cómo se accede desde un programa externo: autenticación

| Forma | Cómo se obtiene | Actúa en nombre de | Para qué usarla |
|---|---|---|---|
| Token personal | El usuario lo genera desde su cuenta en Foundry | El propio usuario, con todos sus permisos | Solo pruebas manuales. Caduca y depende de una persona |
| OAuth2 *authorization code* | Una aplicación registrada redirige al usuario a iniciar sesión en Foundry | El usuario que inicia sesión | Aplicaciones donde cada persona usa sus propios permisos |
| OAuth2 *client credentials* | Una aplicación registrada en Developer Console recibe `client_id` y `client_secret` | Un **usuario de servicio** propio de la aplicación | **Servidores y automatizaciones: es la opción para el orquestador** |

Con *client credentials*, el servidor pide un token de corta duración así:

```
POST https://<empresa>.palantirfoundry.com/multipass/api/oauth2/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&client_id=...&client_secret=...&scope=api:use-language-models-execute
```

La respuesta trae `access_token`, `token_type` y `expires_in`. El programa reutiliza el token hasta poco antes de que caduque y entonces pide otro.

Tres condiciones que suele hacer falta pedir explícitamente:

1. El permiso (*scope*) `api:use-language-models-execute` en la aplicación.
2. En las aplicaciones de Developer Console creadas desde 2025, cada operación de API que vaya a usar la aplicación se tiene que añadir a su lista de **operaciones permitidas**. Hay que incluir las rutas del proxy de modelos.
3. Que el usuario de servicio de la aplicación tenga acceso a los modelos que se van a usar.

## 6. Cómo se usa, paso a paso

### 6.1 Qué pedir al administrador de Foundry

1. Que AIP esté habilitado y que tu usuario pueda usar las capacidades de AIP para desarrolladores.
2. Los RID de dos modelos: uno potente (análisis, código, tests) y uno rápido (resúmenes, documentación, traducciones). Si son de la misma familia (los dos Claude o los dos GPT), el orquestador usa un único tipo de proxy.
3. Una aplicación en Developer Console de tipo servidor, con *client credentials*, el scope `api:use-language-models-execute` y las rutas del proxy en sus operaciones permitidas.
4. Las tarifas de los modelos y los límites de uso de la instancia.
5. Que el equipo de red permita la salida HTTPS (puerto 443) desde el servidor local hacia la dirección de Foundry, o que indique el proxy corporativo.

### 6.2 Primera llamada desde tu PC

Con un token personal de caducidad corta, en PowerShell 7:

```powershell
$env:FOUNDRY_URL = "https://<empresa>.palantirfoundry.com"
$env:FOUNDRY_TOKEN = Read-Host "Token de Foundry" -MaskInput
$pregunta = @{ role = "user"; content = "Explica en una frase qué es un test unitario" }
$body = @{ model = "<RID del modelo>"; max_tokens = 200; messages = @($pregunta) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/anthropic/v1/messages" `
  -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

Para un modelo GPT, la ruta es `/api/v2/llm/proxy/openai/v1/chat/completions` (y `max_tokens` es opcional).

| Respuesta | Significa |
|---|---|
| JSON con el texto | Funciona |
| 401 | Token caducado o mal copiado |
| 403 | Sin permiso para AIP, para ese modelo o para esa operación |
| 404 | Ruta o RID incorrectos |
| 429 | Límite de uso alcanzado: esperar y reintentar |

### 6.3 Desde Python, con los SDK oficiales de los proveedores

```python
import os
from anthropic import Anthropic
from openai import OpenAI

base = os.environ["FOUNDRY_URL"]
token = os.environ["FOUNDRY_TOKEN"]

claude = Anthropic(base_url=f"{base}/api/v2/llm/proxy/anthropic", auth_token=token)
answer = claude.messages.create(model=os.environ["MODEL_RID"], max_tokens=500,
                                messages=[{"role": "user", "content": "Hola"}])
print(answer.content[0].text)

gpt = OpenAI(base_url=f"{base}/api/v2/llm/proxy/openai/v1", api_key=token)
answer = gpt.chat.completions.create(model=os.environ["MODEL_RID"],
                                     messages=[{"role": "user", "content": "Hola"}])
print(answer.choices[0].message.content)
```

Los marcos de agentes que admiten un cliente OpenAI o Anthropic (Microsoft Agent Framework, LangChain, el SDK de agentes de OpenAI, entre otros) funcionan igual: se les da el cliente configurado con la dirección de Foundry.

### 6.4 Desde el servidor, con client credentials

```python
import os, time, httpx

class FoundryToken:
    """Pide el token con client credentials y lo renueva dos minutos antes de que caduque."""

    def __init__(self) -> None:
        self.url = os.environ["FOUNDRY_URL"] + "/multipass/api/oauth2/token"
        self.value, self.expires = "", 0.0

    def get(self) -> str:
        if time.time() > self.expires - 120:
            r = httpx.post(self.url, timeout=30, data={
                "grant_type": "client_credentials",
                "client_id": os.environ["FOUNDRY_CLIENT_ID"],
                "client_secret": os.environ["FOUNDRY_CLIENT_SECRET"],
                "scope": "api:use-language-models-execute"})
            r.raise_for_status()  # sin imprimir el cuerpo: podría contener datos de la petición
            body = r.json()
            self.value = body["access_token"]
            self.expires = time.time() + int(body.get("expires_in", 3600))
        return self.value
```

El secreto vive solo en el servidor, en un fichero legible únicamente por root (`chmod 600`) que el servicio del orquestador carga al arrancar. Nunca en el repositorio, ni en los secretos de GitHub, ni en los PC.

## 7. Ejemplo aplicado: revisión de pull requests y propuesta de tests

### 7.1 Qué se quiere conseguir

Cada vez que alguien abre o actualiza un pull request en un repositorio privado, un agente lo revisa (errores probables, casos sin test, riesgos de seguridad) y deja un comentario en el propio PR en pocos minutos. Si el revisor humano lo pide, otro agente escribe los tests que faltan y los propone en un PR aparte. El modelo es el de Foundry; nadie tiene que salir de GitHub.

### 7.2 El flujo

![Figura 2](img/f1-ejemplo.png)

1. GitHub registra el evento `pull_request` y deja el trabajo en la cola de Actions. El **runner autoalojado** del servidor local lo recoge: es el runner quien sale a GitHub, GitHub nunca entra en la red de la empresa.
2. El runner descarga el código, calcula el diff del PR y se lo envía al orquestador por HTTPS dentro de la red local.
3. El orquestador prepara los prompts (instrucciones del revisor + diff + ficheros afectados) y llama al proxy de Foundry con su token de servicio.
4. Foundry aplica sus reglas (permisos, límites, registro de consumo), pasa la petición al modelo elegido por su RID y devuelve la respuesta.
5. El orquestador devuelve la revisión como texto Markdown.
6. El runner la publica en el PR con la CLI de GitHub (`gh`) y el token temporal del workflow.

### 7.3 El workflow de GitHub Actions

```yaml
# .github/workflows/revision-agentes.yml
name: Revisión con agentes
on:
  pull_request:
    types: [opened, synchronize, ready_for_review]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    # Solo PR de ramas del propio repositorio (nunca de forks) y que no sean borradores.
    if: >-
      github.event.pull_request.head.repo.full_name == github.repository &&
      !github.event.pull_request.draft
    runs-on: [self-hosted, devfactory]
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Calcular el diff
        env:
          BASE_REF: ${{ github.base_ref }}
        run: git diff --unified=5 "origin/${BASE_REF}...HEAD" > pr.diff

      - name: Pedir la revisión al orquestador
        env:
          ORQ_URL: ${{ vars.ORCHESTRATOR_URL }}
          ORQ_TOKEN: ${{ secrets.ORCHESTRATOR_TOKEN }}
        run: |
          curl -sSf --max-time 1500 -X POST "$ORQ_URL/v1/reviews" \
            -H "Authorization: Bearer $ORQ_TOKEN" -F "diff=@pr.diff" -o review.md

      - name: Publicar la revisión en el PR
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
        run: gh pr review "$PR" --comment --body-file review.md
```

Notas:

- Los secretos de GitHub contienen solo la dirección y el token **del orquestador**, nunca el de Foundry.
- `/v1/reviews` es la operación que el orquestador debe ofrecer para este caso. Es una pieza a construir: el orquestador DevFactory actual genera proyectos nuevos a partir de un prompt, no revisa diffs.
- `gh` (GitHub CLI) y `curl` tienen que estar instalados en la máquina del runner.

### 7.4 El orquestador llamando a Foundry

La parte del orquestador que habla con el modelo es pequeña. Con el cliente de OpenAI (modelos GPT) y la clase de la sección 6.4:

```python
from openai import OpenAI

INSTRUCCIONES = """Eres revisor de código. Recibes un diff unificado.
Devuelve Markdown con tres apartados: Errores probables, Casos sin test, Riesgos de seguridad.
Cita fichero y línea. Si no encuentras nada en un apartado, escribe "Nada relevante".
No inventes código que no esté en el diff."""

token = FoundryToken()

def revisar(diff: str, job_id: str) -> str:
    client = OpenAI(base_url=f"{FOUNDRY_URL}/api/v2/llm/proxy/openai/v1", api_key=token.get(),
                    default_headers={"X-Palantir-session-id": job_id})
    respuesta = client.chat.completions.create(
        model=MODEL_RID_POTENTE,
        messages=[{"role": "system", "content": INSTRUCCIONES},
                  {"role": "user", "content": diff[:200_000]}],  # límite de tamaño propio
    )
    return respuesta.choices[0].message.content
```

### 7.5 Qué ve el desarrollador

Un comentario en el PR, firmado por `github-actions`, parecido a este:

```
Revisión automática (modelo de Foundry, no sustituye a la revisión humana)

Errores probables
- src/facturas/calculo.py:88  `total / lineas` falla si la factura no tiene líneas.

Casos sin test
- calcular_iva() con importe negativo (abonos).

Riesgos de seguridad
- Nada relevante.
```

### 7.6 Qué medir durante el piloto

| Indicador | Cómo |
|---|---|
| Tiempo desde que se abre el PR hasta el comentario | Duración del job en Actions |
| Comentarios útiles frente a ruido | Reacción de pulgar arriba o abajo en cada comentario, revisada cada semana |
| Coste | Resource Management de Foundry, por semana |
| Errores del modelo (429, 5xx) | Registros del orquestador |

## 8. Otros usos de Foundry en el ciclo de desarrollo

| Uso | Qué es | Cuándo merece la pena |
|---|---|---|
| Métricas de ingeniería en la Ontología | Llevar a Foundry PR, builds, despliegues e incidencias como objetos y montar paneles en Workshop | Si la dirección ya consulta indicadores en Foundry |
| Clasificación de incidencias con AIP Logic | Una función con LLM que etiqueta y resume incidencias al entrar | Si las incidencias ya están en Foundry |
| Palantir MCP en el IDE | Asistentes de IA del IDE (Copilot, Claude Code, Cursor) leen datos y metadatos de Foundry | Si se desarrollan aplicaciones que consumen datos de Foundry |
| VS Code workspaces / extensión de Palantir | Programar transformaciones de Foundry con VS Code | Solo para quien programa dentro de Foundry |

Ninguno es necesario para el caso de este documento: aquí Foundry se usa **solo como pasarela gobernada a los modelos**.

## 9. Ventajas, limitaciones y viabilidad

| Aspecto | Valoración |
|---|---|
| Usar los modelos de Foundry desde un programa externo | **Viable.** Hay una API documentada, compatible con los SDK de OpenAI y Anthropic |
| Credencial para un servidor | **Viable** con client credentials. Un token personal no es aceptable en producción |
| Que el código no salga de la empresa | **No se cumple.** Sale a Foundry y al proveedor del modelo, con retención cero. Si fuera un requisito estricto, la alternativa es un modelo abierto en un servidor propio con GPU |
| Coste previsible | **Parcial.** No hay precios públicos; hay que pedir tarifas y medir |
| Funciones avanzadas (streaming, herramientas) | **Sin confirmar.** Diseñar el orquestador para que no dependa de ellas, o probarlas antes |
| Ejecutar el orquestador desde GitHub Actions | **Viable solo con un runner autoalojado** en la red local. Detalle y alternativas en el documento de extensiones |
| Publicar comentarios y crear PR | **Viable**, con dos condiciones de GitHub explicadas en el documento de extensiones |

## 10. Glosario

| Término | Significado |
|---|---|
| AIP | Artificial Intelligence Platform: la capa de IA de Foundry |
| Ontología | Modelo de objetos de negocio de Foundry, con sus enlaces y acciones |
| RID | Resource Identifier: identificador único de cualquier recurso de Foundry, incluidos los modelos |
| Compute-seconds | Unidad de consumo con la que Foundry mide y factura el uso |
| Client credentials | Flujo OAuth2 en el que una aplicación se autentica con su propio identificador y secreto, sin usuario humano |
| Usuario de servicio | Identidad de Foundry asociada a una aplicación, con sus propios permisos |
| Runner autoalojado | Máquina propia que ejecuta los trabajos de GitHub Actions; se conecta a GitHub hacia fuera |
| Proxy de modelos | Las rutas `/api/v2/llm/proxy/...` de Foundry que imitan las APIs de OpenAI y Anthropic |

## 11. Fuentes

- Palantir, Foundry platform overview: https://www.palantir.com/docs/foundry/platform-overview
- Palantir, LLM-provider compatible APIs: https://www.palantir.com/docs/foundry/aip/llm-provider-compatible-apis
- Palantir, OpenAI chat completions proxy: https://palantir.com/docs/foundry/api/v2/llm-apis/models/openai-chat-completions-proxy/
- Palantir, Anthropic messages proxy: https://palantir.com/docs/foundry/api/v2/llm-apis/models/anthropic-messages-proxy/
- Palantir, Writing OAuth2 clients for Foundry: https://palantir.com/docs/foundry/platform-security-third-party/writing-oauth2-clients/
- Palantir, Client credentials applications: https://palantir.com/docs/foundry/consumer-mode/client-credentials-setup/
- Palantir, Third-party application and API guidance: https://palantir.com/docs/foundry/platform-security-third-party/3pa-api-guidance/
- Palantir, AIP compute usage: https://www.palantir.com/docs/foundry/aip/aip-compute-usage
- Palantir, LLM capacity management: https://www.palantir.com/docs/foundry/aip/llm-capacity-management
- Palantir, VS Code workspaces y extensión para VS Code: https://www.palantir.com/docs/foundry/vs-code/overview
- GitHub, Communicating with self-hosted runners: https://docs.github.com/actions/hosting-your-own-runners/managing-self-hosted-runners/communicating-with-self-hosted-runners
