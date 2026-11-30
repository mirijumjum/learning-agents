# Guía de implementación paso a paso

Ocho fases. Cada una termina con algo que se puede enseñar y medir, y ninguna depende de la siguiente
para tener valor. Los tiempos son para **una persona a tiempo completo** que ya conoce Python y Git; con
dos personas se reducen un 30-40 %, no a la mitad.

| Fase | Resultado | Tiempo estimado | Acumulado |
| --- | --- | --- | --- |
| 0 | Decisiones, cuentas y presupuesto | 2-3 días | 3 días |
| 1 | Backend mínimo con un agente | 1 semana | ~1,5 semanas |
| 2 | Workflow de tests con GitHub como entrada y salida | 2 semanas | ~3,5 semanas |
| 3 | Revisión de código y documentación | 1-2 semanas | ~5 semanas |
| 4 | Bot de Teams | 1-2 semanas | ~6,5 semanas |
| 5 | Extensión de VS Code | 2 semanas | ~8,5 semanas |
| 6 | Agentes con datos sensibles (logs, base de datos) | 2 semanas | ~10,5 semanas |
| 7 | Product owner e imágenes | 1 semana | ~11,5 semanas |
| 8 | Producción: observabilidad, costes, evaluaciones | 2 semanas (en paralelo desde la fase 2) | ~12 semanas |

---

## Fase 0: decisiones, cuentas y presupuesto

**Objetivo:** que nadie se quede bloqueado esperando una cuenta o un permiso.

1. **Elegir proveedor de modelos** ([04-modelos.md](04-modelos.md)). Si ya hay suscripción de Azure y se
   quiere residencia de datos en la UE, Azure OpenAI. Si no, API directa de OpenAI o Anthropic.
2. **Elegir hosting** ([03-hosting.md](03-hosting.md)). Por defecto, Azure Container Apps.
3. **Crear una GitHub App** (no un token personal) para la organización:
   - Permisos mínimos: `contents: write`, `pull_requests: write`, `issues: write`, `checks: read`,
     `actions: read`, `metadata: read`.
   - **Sin** permiso de `administration` ni de merge directo a ramas protegidas.
   - Instalarla solo en los repositorios del piloto.
4. **Registrar la aplicación en Entra ID** (para Teams y para autenticar la extensión).
5. **Fijar presupuesto y alertas** en el proveedor de modelos y en la suscripción
   ([02-costes.md](02-costes.md)).
6. **Elegir 2-3 repositorios piloto** con tests existentes, pipeline estable y un equipo dispuesto.
7. **Definir 20 casos de prueba reales** (PR antiguos con su resultado conocido). Serán la batería de
   evaluación de todas las fases siguientes.

**Hecho cuando:** hay GitHub App instalada en el piloto, claves de modelo en un gestor de secretos, un
presupuesto con alertas y los 20 casos guardados en el repositorio.

---

## Fase 1: backend mínimo con un agente

**Objetivo:** un servicio que recibe una petición, ejecuta un agente con un modelo y devuelve la respuesta.
Sin Teams, sin GitHub, sin workflow todavía.

### 1.1 Estructura del repositorio

```text
plataforma/
├── src/platform/
│   ├── api/            # FastAPI: /v1/run, /v1/events/github, /api/messages
│   ├── agents/         # un fichero por agente
│   ├── workflows/      # grafos de Agent Framework
│   ├── tools/          # GitHub, tests, base de datos, logs
│   ├── models/         # fábrica de clientes de chat (proveedor intercambiable)
│   ├── security/       # enmascarado, permisos, validación de firmas
│   └── audit/          # registro de cada petición: quién, qué, tokens, coste
├── instructions/       # prompts de cada agente, en markdown, versionados
├── evals/              # los 20 casos de la fase 0
└── tests/
```

La carpeta `instructions/` fuera del código permite que un revisor no técnico cambie un prompt con un PR.

### 1.2 Capa de modelos intercambiable

Una sola función crea el cliente de chat según una variable de entorno. Así cambiar de proveedor es
configuración, no código. Es el mismo patrón de [`src/agent_lab/providers.py`](../../src/agent_lab/providers.py).

```python
# models/factory.py (ilustrativo)
def chat_client(role: str):
    """role: 'strong' | 'fast' | 'vision'. El proveedor sale de MODEL_PROVIDER."""
    provider = os.environ["MODEL_PROVIDER"]          # azure | openai | anthropic | ollama
    model = os.environ[f"MODEL_{role.upper()}"]      # p. ej. gpt-5, claude-haiku-5-5
    ...
```

### 1.3 API única

Un único endpoint interno que todas las entradas usan:

```http
POST /v1/run
Authorization: Bearer <token de la entrada>
{
  "agent": "tests",                      # o "review", "docs", "logs"...
  "source": "github",                    # github | teams | vscode
  "reply_to": { "repo": "acme/api", "pr": 231 },
  "input": "Genera tests para OrderService"
}
```

Responde `202 Accepted` con un `run_id` y trabaja en segundo plano. Cada entrada decide cómo devolver el
resultado (comentario, mensaje, panel). Esto evita que un workflow de varios minutos agote el tiempo de
espera de Teams (15 s) o de GitHub.

### 1.4 Auditoría desde el primer día

Cada ejecución guarda: `run_id`, usuario, entrada, agente, modelo, tokens de entrada y salida, coste,
duración, resultado y enlaces generados. Sin esto no se puede controlar el coste ni depurar. Ver
[`src/devassist/audit.py`](../../src/devassist/audit.py).

**Hecho cuando:** `curl` a `/v1/run` con el agente de documentación devuelve un texto razonable y la
fila de auditoría muestra tokens y coste.

---

## Fase 2: workflow de tests con GitHub

**Objetivo:** el recuadro amarillo del diagrama, de extremo a extremo, disparado desde un PR.

### 2.1 El grafo

Seis nodos. Los dos de revisión son los que dan calidad; el bucle debe tener tope.

| Nodo | Tipo | Función | Modelo |
| --- | --- | --- | --- |
| Revisar código | Agente | Lee el diff y la zona afectada; decide qué probar y señala riesgos | fuerte |
| Generar tests | Agente | Escribe tests solo con firmas y comportamiento esperado, **sin ver la implementación** si es posible | fuerte |
| Revisar tests | Agente | Rechaza tests triviales, sin aserciones, que dependan del orden o que copien la implementación | ligero o fuerte |
| Ejecutar tests | **Herramienta** (sin LLM) | Lanza un workflow de GitHub Actions con los tests y espera el resultado | no aplica |
| Revisar resultados | Agente | Resume fallos, separa "bug del código" de "bug del test" | ligero |
| Comentar en el PR | **Herramienta** (sin LLM) | Publica un comentario resumido y, si procede, un commit con los tests | no aplica |

El esqueleto es el de [`workflow.py`](../../src/agent_lab/workflow.py), ampliado con el segundo bucle:

```python
# workflows/tests.py (ilustrativo)
workflow = (
    WorkflowBuilder(name="tests-generator", start_executor=review_code)
    .add_chain([review_code, generate_tests, review_tests])
    .add_edge(review_tests, generate_tests)     # tests rechazados: vuelta a generar
    .add_edge(review_tests, execute_tests)      # tests aprobados: a ejecutar
    .add_edge(execute_tests, review_results)
    .add_edge(review_results, generate_tests)   # tests fallidos por culpa del test: vuelta
    .add_edge(review_results, post_comment)     # fin
    .build()
)
```

### 2.2 Reglas del bucle (no negociables)

- **Máximo 3 iteraciones** de generar/revisar y **máximo 2** de ejecutar/corregir. Al agotarlas, el
  workflow termina y comenta lo que falta, en lugar de seguir gastando.
- **Tope de tokens por ejecución** (por ejemplo, 300.000). Si se supera, se aborta y se avisa.
- **Distinguir "el test falla porque el código tiene un bug" de "el test está mal".** Si el código tiene un
  bug real, el agente **lo comenta y no modifica el código** (los agentes no tocan código de producción).
- Los tests generados se escriben **solo** en rutas de tests (`tests/`, `src/test/`, `__tests__/`).

### 2.3 Entrada: GitHub Actions

Un workflow en el repositorio del cliente llama al backend. El secreto es el token de la entrada, no la
clave del modelo.

```yaml
# .github/workflows/ia-tests.yml (ilustrativo)
name: IA - generar tests
on:
  issue_comment:
    types: [created]
jobs:
  call-backend:
    if: github.event.issue.pull_request && startsWith(github.event.comment.body, '/ia tests')
    runs-on: ubuntu-latest
    steps:
      - name: Pedir tests al backend
        run: |
          curl -sS -X POST "$BACKEND_URL/v1/run" \
            -H "Authorization: Bearer $PLATFORM_TOKEN" \
            -H "Content-Type: application/json" \
            -d '{"agent":"tests","source":"github","reply_to":{"repo":"${{ github.repository }}","pr":${{ github.event.issue.number }}},"input":${{ toJSON(github.event.comment.body) }}}'
        env:
          BACKEND_URL: ${{ vars.PLATFORM_URL }}
          PLATFORM_TOKEN: ${{ secrets.PLATFORM_TOKEN }}
```

Dos formas de disparar, y conviene tener las dos:

| Disparador | Cuándo | Ventaja | Riesgo |
| --- | --- | --- | --- |
| Comentario `/ia tests` en el PR | Bajo demanda | Controla el coste: solo se gasta cuando alguien lo pide | Hay que acordarse |
| Evento `pull_request` automático | En cada PR | Cobertura sin esfuerzo | Coste proporcional al número de PR y ruido en PR triviales |

Recomendación: **bajo demanda al principio**, automático solo para PR que toquen rutas críticas.

> **Seguridad con PR de forks:** `issue_comment` y `pull_request_target` se ejecutan con secretos. Un PR
> externo puede intentar inyectar instrucciones en el código o el título. Ver
> [06-seguridad-y-riesgos.md](06-seguridad-y-riesgos.md).

### 2.4 Ejecutar los tests: en GitHub Actions, no en el backend

La herramienta "Ejecutar tests" **no** corre código en el backend. Lanza un workflow en el repositorio con
`workflow_dispatch`, pasándole la rama con los tests generados, y espera a que termine (por sondeo o por
webhook `workflow_run`). Resultado: el código del cliente se ejecuta donde ya se ejecuta, con sus
dependencias, sus secretos de CI y sus límites, y el backend no necesita ser un sandbox.

```yaml
# .github/workflows/ia-run-tests.yml (ilustrativo)
on:
  workflow_dispatch:
    inputs:
      branch: { required: true }
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { ref: "${{ inputs.branch }}" }
      - run: ./scripts/run-tests.sh      # el comando de siempre del proyecto
      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: test-report, path: reports/ }
```

### 2.5 Salida: comentario y commit

1. El agente crea una rama `ia/tests-pr-231` a partir de la del PR.
2. Hace commit **solo** de ficheros de test.
3. Abre un PR hacia la rama del PR original (o añade el commit si se acordó así) y comenta el resumen:
   tests añadidos, resultado, cobertura antes y después, bugs sospechosos.

**Hecho cuando:** sobre 10 de los 20 casos de la fase 0, el flujo produce tests que pasan en al menos 7,
sin que un revisor humano detecte tests triviales en más de 2.

---

## Fase 3: revisión de código y documentación

Dos agentes más, reutilizando la entrada y la salida de GitHub.

### 3.1 Agente de revisión de código

- Disparo: `/ia review` o evento `pull_request`.
- Entrada: diff, ficheros tocados, guías de estilo del repositorio (`CONTRIBUTING.md`, `.editorconfig`).
- Salida: **comentarios en línea** (API de revisiones de GitHub), agrupados en una sola revisión.
- Regla: máximo 10 comentarios por PR y cada uno con severidad (bug, seguridad, mantenibilidad, estilo).
  Más de 10 comentarios se ignoran en la práctica.
- Mide el ruido: guarda cuántos comentarios resuelve el autor frente a cuántos descarta.

### 3.2 Agente de documentación

- Disparo: `/ia docs` o al fusionar un PR a `main` (genera changelog y actualiza README).
- Salida: PR nueva con los cambios de documentación. **Nunca** commit directo a la rama principal.
- Tipos: README, documentación de API (a partir de controladores o esquemas OpenAPI), changelog, guía de
  migración, diagramas Mermaid.

**Hecho cuando:** el 60 % de los comentarios de revisión en el piloto se aceptan o resuelven y la
documentación generada necesita menos de 10 minutos de edición humana por PR.

---

## Fase 4: bot de Teams

El backend ya existe; la parte nueva es el adaptador.

1. **Registrar el bot:** recurso de Azure Bot (tipo *single tenant*) con el canal de Teams. Es gratis.
2. **Servidor del bot:** el mismo contenedor expone `/api/messages` con el SDK de Microsoft 365 Agents.
   Ya hay una implementación, con validación de tenant, en [`src/devassist/server.py`](../../src/devassist/server.py).
3. **Manifiesto de la app de Teams** (`manifest.json`, iconos) y publicación en el catálogo de la
   organización. Ver [`teams_package.py`](../../src/devassist/teams_package.py).
4. **Respuesta asíncrona:** el bot contesta "Trabajando en ello…" al instante y envía el resultado cuando
   termina (mensaje proactivo). Teams corta las respuestas a los 15 segundos.
5. **Tarjetas adaptativas** para resultados con botones (abrir PR, reintentar).
6. **Identidad:** mapear el usuario de Teams (Entra ID) con su usuario de GitHub, para que los permisos del
   agente no superen los del usuario. Tabla `usuarios` con un alta manual al principio.

**Hecho cuando:** un desarrollador del piloto pide en Teams "revisa el PR 231 de `acme/api`" y recibe el
resultado con enlace al comentario en GitHub.

---

## Fase 5: extensión de VS Code (y Visual Studio)

| Opción | Esfuerzo | Cuándo |
| --- | --- | --- |
| **Participante de chat de VS Code** (`vscode.chat.createChatParticipant`) | Bajo | **Empezar aquí.** Aparece en el chat como `@plataforma` |
| Extensión con vista propia y comandos | Medio | Si se quieren diagnósticos, vistas de diff y botones fuera del chat |
| Extensión para Visual Studio (VSIX, modelo de extensibilidad de VS) | Alto | Solo si hay usuarios de Visual Studio que no usan VS Code |
| Servidor MCP del backend | Bajo | Alternativa: el backend expone sus agentes como herramientas MCP y cualquier cliente compatible (VS Code, Copilot, etc.) los usa sin extensión propia |

**Pasos para el participante de chat:**

1. Generar el esqueleto con `yo code` (extensión TypeScript).
2. Autenticar con la cuenta de Microsoft de la organización usando la API de autenticación de VS Code
   (`vscode.authentication.getSession`) y enviar el token al backend.
3. Enviar al backend la petición con el contexto: fichero abierto, selección, rama, repositorio remoto.
4. Mostrar la respuesta en streaming (`response.markdown`) y ofrecer botones con `response.button`.
5. **La salida "????"**: proponer ediciones como vista de diff (`vscode.diff`) y aplicar solo tras
   aceptación explícita mediante `WorkspaceEdit`.
6. Publicar en un Marketplace privado o distribuir el `.vsix` desde un repositorio interno.

> **Alternativa que merece mirarse antes de escribir la extensión:** si el equipo ya usa GitHub Copilot,
> los *custom agents* y los servidores MCP cubren parte de esto sin código de extensión
> ([ALTERNATIVAS.md](../ALTERNATIVAS.md)).

**Hecho cuando:** desde VS Code, seleccionar una función, pedir "genera tests" y ver un diff que se
puede aceptar o descartar.

---

## Fase 6: agentes con datos sensibles

Estos dos agentes son los más peligrosos, por eso van después de tener auditoría, identidad y
enmascarado.

### 6.1 Agente de análisis de logs

- Fuente: Azure Monitor / Log Analytics, Loki, Elastic o CloudWatch, según el cliente.
- **Solo lectura**, con una cuenta de servicio limitada a las consultas necesarias y a los entornos
  permitidos.
- **Enmascarado** antes de enviar nada al modelo: correos, tokens, IBAN, IP, nombres. Reutilizar
  [`masking.py`](../../src/devassist/masking.py).
- Límite de volumen: el agente recibe agregados y una muestra, no todo el log.

### 6.2 Agente de acceso a base de datos

- **Nunca** conectado a producción con escritura. Primera versión: réplica de lectura o base de datos de
  pruebas.
- Genera SQL, pero el SQL pasa por un validador sin LLM: solo `SELECT`, sin `;` múltiples, lista blanca de
  tablas y columnas, `LIMIT` obligatorio, tiempo máximo de consulta.
- Alternativa más segura: el agente **no ejecuta**, solo propone la consulta y el usuario la ejecuta.
- Registrar cada consulta ejecutada en la auditoría.

**Hecho cuando:** hay una prueba automática que intenta que cada agente haga algo prohibido (escribir,
leer una tabla no permitida, exfiltrar un secreto) y falla siempre.

---

## Fase 7: product owner e imágenes

### 7.1 Agente product owner

- Entrada: un issue o una idea en texto libre, el backlog existente, la documentación.
- Salida: historias de usuario con criterios de aceptación, preguntas abiertas, estimación orientativa,
  detección de duplicados. Se publica como **comentario o borrador de issue**, no como issue definitivo.
- Es el agente cuya calidad es más subjetiva: validarlo con el responsable de producto antes de generalizar.

### 7.2 Agente de generación de imágenes

- Casos reales: diagramas de arquitectura (mejor **Mermaid o PlantUML**, que son texto versionable, que
  una imagen generada), capturas de mockups, ilustraciones de documentación.
- Para diagramas técnicos, **no usar un modelo de imágenes**: genera texto de diagrama con el modelo de
  lenguaje y renderízalo. Un modelo de imágenes inventa cajas y flechas.
- Reservar los modelos de imagen para ilustraciones o mockups visuales.

**Hecho cuando:** el responsable de producto acepta sin cambios sustanciales el 50 % de las historias.

---

## Fase 8: producción (en paralelo desde la fase 2)

| Tema | Qué hacer | Cuándo |
| --- | --- | --- |
| **Evaluaciones** | Ejecutar los 20 casos en cada cambio de prompt o de modelo; guardar la tasa de acierto por agente | Desde la fase 2 |
| **Observabilidad** | OpenTelemetry hacia Application Insights, Grafana o similar: latencia, errores, tokens por agente | Desde la fase 1 |
| **Costes** | Presupuesto con alertas al 50, 80 y 100 %; panel de coste por usuario, repositorio y agente | Desde la fase 1 |
| **CI/CD del propio backend** | Imagen de contenedor firmada, despliegue con revisión manual a producción | Fase 2 |
| **Gestión de versiones de prompts** | Prompts en `instructions/`, cambios por PR, evaluación obligatoria en CI | Fase 2 |
| **Plan de cambio de modelo** | Los proveedores retiran modelos; mantener la capacidad de cambiar en un día | Fase 8 |
| **Formación** | Una página con "qué pedirle y qué no", ejemplos reales y cómo reportar un mal resultado | Antes de cada ampliación |
| **Soporte** | Un canal de Teams y un responsable con nombre | Fase 4 |

### Qué medir para decidir si seguir

| Métrica | Cómo | Objetivo razonable a 3 meses |
| --- | --- | --- |
| Tasa de aceptación de comentarios de revisión | Resueltos o aceptados / publicados | > 50 % |
| Tests generados que se conservan | Tests que siguen en el repositorio a los 30 días | > 70 % |
| Tiempo de revisión de PR | Mediana desde la apertura hasta la primera revisión | Reducción del 20 % |
| Coste por PR atendido | Coste de auditoría / PR | < 0,50 $ |
| Incidentes de seguridad | Acciones fuera de política | 0 |
| Satisfacción | Encuesta de una pregunta cada mes | > 7/10 |

Si a los tres meses la aceptación de revisiones queda por debajo del 30 % y los tests conservados por
debajo del 50 %, el problema es de prompts y casos de uso, no de modelo: **no subir a un modelo más
caro antes de revisar eso.**

---

## Lista de comprobación antes de abrir a más equipos

- [ ] GitHub App con permisos mínimos y sin permiso de merge ni de administración
- [ ] Secretos en un gestor de secretos, ninguno en variables de entorno del repositorio de código
- [ ] Auditoría que registra usuario, agente, modelo, tokens y coste de cada ejecución
- [ ] Presupuesto con alertas y topes de tokens por petición y por ejecución
- [ ] Enmascarado de datos personales y secretos antes de llamar al modelo
- [ ] Pruebas automáticas de acciones prohibidas
- [ ] Batería de evaluación en CI
- [ ] Plan de reversión: apagar los disparadores de GitHub con una sola variable
- [ ] Responsable y canal de soporte identificados
- [ ] Revisión de privacidad y de contratos con el proveedor del modelo
