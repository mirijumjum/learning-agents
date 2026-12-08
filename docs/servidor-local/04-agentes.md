# 4. Los agentes y el flujo

## 4.1 Flujo

```mermaid
flowchart LR
    P["Prompt"] --> AN["Analista<br/>task.txt"]
    AN --> CO["Programador"]
    CO --> UT["Tests unitarios"]
    CO --> IT["Tests de integración"]
    CO --> E2E["Tests e2e"]
    UT & IT & E2E --> VE["Verificador<br/>(código, sin LLM)"]
    VE -- "fallan (máx. 2 rondas)" --> CO
    VE --> UD["Doc. de usuario"]
    VE --> TD["Doc. técnica"]
    UD & TD --> TR["Traductor"]
    TR --> OUT["Resultado .zip"]
```

Es un `WorkflowBuilder` de Agent Framework ([workflow.py](../../src/devfactory/workflow.py)): aristas
simples, *fan-out* para los testers y los documentadores, *fan-in* para esperar a todos, y un ciclo
acotado desde el verificador.

## 4.2 Qué hace cada uno

| Agente | Recibe | Entrega | Nivel | Instrucciones |
|---|---|---|---|---|
| Analista | El prompt | `task.txt`: descripción, `REQ-n`, `AC-n`, contrato de interfaz, fuera de alcance, supuestos | fuerte | [analyst.md](../../src/devfactory/instructions/analyst.md) |
| Programador | `task.txt` (y los fallos) | `app/` | fuerte | [coder.md](../../src/devfactory/instructions/coder.md) |
| Unitarios | Tarea y **firmas**, no el código | `tests/unit/` | fuerte | [unit_tester.md](../../src/devfactory/instructions/unit_tester.md) |
| Integración | Tarea y firmas | `tests/integration/` | fuerte | [integration_tester.md](../../src/devfactory/instructions/integration_tester.md) |
| E2E | Tarea, firmas y punto de entrada | `tests/e2e/` (ejecutan el programa) | fuerte | [e2e_tester.md](../../src/devfactory/instructions/e2e_tester.md) |
| Doc. de usuario | Tarea y código | `docs/<idioma>/user-guide.md` | rápido | [user_docs.md](../../src/devfactory/instructions/user_docs.md) |
| Doc. técnica | Tarea, código, tests y resultado | `docs/<idioma>/technical.md` | rápido | [tech_docs.md](../../src/devfactory/instructions/tech_docs.md) |
| Traductor | Cada documento | El mismo en cada idioma pedido | rápido | [translator.md](../../src/devfactory/instructions/translator.md) |

El **verificador** no es un agente: es Python. Revisa la sintaxis, ejecuta pytest en el sandbox,
decide si hay otra ronda y lista los criterios de aceptación que ningún test menciona en su nombre.
Esa última comprobación solo mira nombres: no demuestra que el test compruebe bien el criterio.

Para cambiar el comportamiento de un agente se edita su fichero `.md`; no hace falta tocar código.

## 4.3 Reglas impuestas por el código

Un modelo puede ignorar una instrucción; estas no las puede saltar:

- Cada agente solo escribe bajo su carpeta (`app/`, `tests/unit/`, ...). Rutas absolutas, `..` y
  ficheros ocultos se descartan.
- Una respuesta cortada o sin formato se pide una vez más; si sigue mal, el trabajo falla.
- Máximo `DEVFACTORY_MAX_FIX_ROUNDS` rondas. En cada una solo se reescriben los tests de las capas
  que fallaron.
- Tope de tokens por trabajo.
- Si los tests no se ejecutan, el estado es `not_executed`, nunca `passed`.

## 4.4 Resultado

```text
task.txt                 tarea, requisitos y criterios de aceptación
report.txt               estado, rondas, tokens, criterios sin test, salida de pytest
project/
  app/                   código
  tests/unit/  tests/integration/  tests/e2e/
  pytest.ini
  docs/es/  docs/en/ ...  user-guide.md y technical.md
```

| `status` | Significado |
|---|---|
| `passed` | Los tests generados pasan. **Revisar igualmente**: código y tests los escribió un modelo |
| `tests_failed` | Se agotaron las rondas; ver `report.txt`. El fallo puede estar en el código o en el test |
| `not_executed` | Sandbox desactivado |

## 4.5 API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/healthz` | Sin token |
| POST | `/v1/jobs` | `{"prompt": "...", "languages": ["en","fr"]}` → `202 {"id": ...}` |
| GET | `/v1/jobs/{id}` | `queued`, `running`, `done` o `error`, con el progreso |
| GET | `/v1/jobs/{id}/artifacts.zip` | Los ficheros |

Cabecera `Authorization: Bearer <token>`. Idiomas: `es en fr de it pt ca eu gl nl pl ja zh`. El
idioma original de la documentación es `DEVFACTORY_DOC_LANGUAGE`.

## 4.6 Límites de esta base

- Genera **programas nuevos en Python** con la librería estándar. No modifica un repositorio
  existente ni genera C#/.NET.
- E2E significa ejecutar el programa por línea de comandos. No hay navegador (Playwright).
- La tarea es un fichero de texto; no crea incidencias en GitHub, Jira ni Azure DevOps.
- No hay paso de aprobación humana entre la tarea y el código.

Siguientes pasos naturales, por orden: aprobar `task.txt` antes de programar; crear una rama y un PR
con el resultado; trabajar sobre un repositorio existente; soportar .NET (Agent Framework también
existe para .NET).
