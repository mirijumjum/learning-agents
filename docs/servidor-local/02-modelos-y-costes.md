# 2. Las dos versiones: modelo gratuito o de pago

El código es el mismo. Cambia el fichero de configuración:
[server.modelo-local.env](../../deploy/devfactory/server.modelo-local.env) o
[server.modelo-de-pago.env](../../deploy/devfactory/server.modelo-de-pago.env).

## Versión A: modelo gratuito de pesos abiertos, en el servidor

"Gratuito" significa sin coste por uso. El coste está en el hardware, la electricidad y el mantenimiento.

| Modelo (Ollama) | Descarga | Contexto máx. | Cuándo elegirlo |
|---|---|---|---|
| `qwen3-coder-next:q4_K_M` | 52 GB | 256K | **Primera opción con 96 GB**: especializado en código |
| `gpt-oss:120b` | 65 GB | 128K | Alternativa fuerte, licencia Apache 2.0 |
| `qwen3.8:27b` | 18 GB | 256K | **Primera opción con 24 a 32 GB**; el más reciente de la lista |
| `qwen3-coder:30b` | 19 GB | 256K | Alternativa de código para 24 GB |
| `gpt-oss:20b` | 14 GB | 128K | El más pequeño que merece probarse |
| `devstral-2:123b` | 75 GB | 256K | **Cuidado con la licencia**: MIT modificada que excluye a empresas con más de 20 M USD de ingresos mensuales globales sin licencia comercial |

Datos de la biblioteca de Ollama consultados el 2026-12-08. **Ningún modelo de esta tabla se ha
probado con este proyecto**, y salen modelos nuevos cada pocas semanas: elige con una prueba
propia, no por la tabla. Antes de usar uno en la empresa, que alguien revise su licencia.

### El ajuste que no se puede olvidar: el contexto

Ollama usa un contexto muy pequeño por defecto (en la prueba de este proyecto, **4.096 tokens**).
Con eso, el documentador o el corrector no ven todo el código y el resultado empeora mucho sin dar
ningún error. En el servidor:

```
OLLAMA_CONTEXT_LENGTH=65536   # 96 GB de GPU
OLLAMA_CONTEXT_LENGTH=32768   # 24 a 32 GB de GPU
```

Se comprueba con `ollama ps`, columnas `CONTEXT` y `PROCESSOR` (debe decir `100% GPU`).

### Velocidad

Hay un solo trabajo a la vez. Los tres testers se lanzan en paralelo, pero la GPU los atiende según
`OLLAMA_NUM_PARALLEL`, y cada petición paralela multiplica la memoria de contexto. Empezar con
`OLLAMA_NUM_PARALLEL=1`.

## Versión B: modelo de pago

Precios por millón de tokens, de la página oficial de precios de Anthropic (2026-12-08):

| Modelo | Entrada | Salida | Uso en DevFactory |
|---|---|---|---|
| `claude-sonnet-5-5` | 2 USD | 10 USD | `STRONG`: analista, programador, testers |
| `claude-haiku-5-5` | 0,10 USD | 0,50 USD | `FAST`: documentación y traducción (prompts de hasta 100.000 tokens; por encima, 0,50 / 2,50) |
| `claude-opus-5-5` | 4 USD | 20 USD | `STRONG` para tareas difíciles |

También se puede usar OpenAI o Azure OpenAI (Azure si los datos deben quedarse en la UE); sus
precios están en [02-costes.md](../plataforma/02-costes.md).

### Coste estimado por tarea

Es una **estimación**, no una medida. Supone una tarea pequeña, dos idiomas de traducción y una
ronda de corrección:

| Fase | Entrada | Salida | Sonnet + Haiku | Todo Opus |
|---|---|---|---|---|
| Analista, programador, testers | 25.000 | 20.000 | 0,25 USD | 0,50 USD |
| Una ronda de corrección | 20.000 | 8.000 | 0,12 USD | 0,24 USD |
| Documentación y 4 traducciones | 40.000 | 20.000 | 0,01 USD | 0,56 USD |
| **Total** | 85.000 | 48.000 | **~0,40 USD** | **~1,30 USD** |

Con 200 tareas al mes: unos **80 USD** (Sonnet + Haiku). El tope `DEVFACTORY_MAX_TOKENS_PER_JOB`
limita cada trabajo; además conviene poner un límite de gasto mensual en la consola del proveedor.

## Cuándo sale a cuenta comprar GPU

Una GPU de 16.000 € equivale a unas 40.000 tareas de 0,40 €, sin contar electricidad. **Por coste no
se justifica** a esta escala. Se justifica si el código no puede salir de la empresa, o si la GPU ya
existe y está prestada.

## Mixto

`DEVFACTORY_PROVIDER` es uno solo por servidor. Combinar (código con modelo de pago, traducciones en
local) es una ampliación pequeña en `src/devfactory/llm.py`, no implementada.
