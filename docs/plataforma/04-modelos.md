# Alternativas de modelos

El recuadro "Model" del diagrama muestra dos logos (OpenAI y Anthropic): la plataforma debe poder usar
**más de un proveedor**. Este documento propone qué modelo asignar a cada agente y cómo decidirlo sin
adivinar.

> Los nombres y precios de modelos son los de las ramas `alt/*` y [ALTERNATIVAS.md](../ALTERNATIVAS.md)
> (consultados el 10/11/2026). Los modelos cambian cada pocos meses: **la elección vale hasta que la
> batería de evaluación diga otra cosa.** Costes: [02-costes.md](02-costes.md).

## Qué necesita cada agente

| Agente | Qué exige al modelo | Sensibilidad a errores | Nivel recomendado |
| --- | --- | --- | --- |
| Revisar código | Entender intención y detectar bugs sutiles; pocos falsos positivos | Alta (el ruido hace que se ignore) | **Fuerte** |
| Generar tests | Escribir código correcto que compile y pase; cubrir casos límite | Alta | **Fuerte** |
| Revisar tests | Criterio: detectar tests triviales o frágiles | Media | Fuerte o ligero (probar) |
| Revisar resultados de ejecución | Leer un log y clasificar el fallo | Media | **Ligero** |
| Documentación | Escribir con claridad y fidelidad al código | Media | **Fuerte** (ligero para changelog) |
| Análisis de logs | Resumir y agrupar errores; contexto largo | Media | **Ligero** con contexto largo |
| Acceso a base de datos | Generar SQL correcto de un esquema | Alta (la validación es sin LLM) | **Ligero** o fuerte según el esquema |
| Product owner | Razonamiento y redacción; matices | Media (subjetivo) | **Fuerte** |
| Generación de imágenes | Modelo de imagen especializado | Baja | Modelo de imagen |
| Orquestador / enrutado | Clasificar intención | Baja | **Ligero** |

## Catálogo de opciones

| Familia | Modelos (nombres de las ramas `alt/*`) | Fortalezas | Debilidades | Residencia UE |
| --- | --- | --- | --- | --- |
| **OpenAI en Azure** | GPT-5, GPT-5 mini, GPT-5.4 | Una factura con Azure, Data Zone UE, controles de empresa, sin cuenta nueva | Catálogo de Azure con retraso frente a OpenAI; cuotas por suscripción | **Sí** |
| **OpenAI directo** | `gpt-6.1-sol`, `gpt-6-luna`, `gpt-5`, `gpt-5-mini` | Últimos modelos; `gpt-6-luna` muy barato | Residencia UE con +10 % y aprobación | Con condiciones |
| **Anthropic directo** | `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` | Muy buenos con código, ventanas largas, uso de herramientas fiable | Sin opción de región UE | **No** |
| Anthropic en Vertex AI / Bedrock | Mismos modelos de Claude | Facturación en la nube del cliente; algunas regiones UE | Disponibilidad y precios propios de cada nube | Según región |
| **Modelos abiertos propios** | `gpt-oss-20b`, `gpt-oss-120b`, Qwen3 y similares (Ollama o vLLM) | Nada sale de la empresa; coste fijo | Calidad inferior en código y herramientas; hay que operar la GPU | **Sí, total** |
| Otros (Mistral, Gemini, DeepSeek…) | — | Mistral tiene alojamiento europeo; Gemini ventanas muy largas | No probados aquí | Varía |

## Asignaciones propuestas

| Perfil | Fuerte | Ligero | Cuándo |
| --- | --- | --- | --- |
| **A. Todo Azure** | GPT-5 | GPT-5 mini | Hay que mantener datos en la UE y una sola factura |
| **B. Mejor calidad con código** | `claude-sonnet-5-5` | `claude-haiku-5-5` | No hay obligación de región UE y se prioriza calidad en código |
| **C. Calidad máxima** | `claude-opus-5-5` en tests y revisión | `claude-haiku-5-5` | Presupuesto holgado y las evaluaciones lo justifican |
| **D. Más barato** | `gpt-6.1-sol` | `gpt-6-luna` | Prioridad al coste |
| **E. Mixto por agente** | Tests: Sonnet · Revisión: GPT-5 · Docs: GPT-5 | Haiku / GPT-5 mini | Cuando las evaluaciones muestran un ganador distinto por agente |
| **F. Privacidad total** | `gpt-oss-120b` propio | `gpt-oss-20b` propio | El código no puede salir de la empresa |
| **G. Híbrido** | Modelo en la nube para repositorios abiertos o poco sensibles | Modelo propio para repositorios sensibles | Mezcla de sensibilidades; el backend decide por repositorio |

Recomendación de partida: **perfil A en una empresa Microsoft** y **perfil B si no hay restricción de
datos**, y medir.

## Cómo decidir: la batería de evaluación

No elegir modelo por reputación. El procedimiento:

1. Los **20 casos reales** de la [fase 0](01-guia-implementacion.md#fase-0-decisiones-cuentas-y-presupuesto).
2. Para cada agente, ejecutar cada caso con cada modelo candidato (3 ejecuciones, por la variabilidad).
3. Puntuar con criterios objetivos donde se pueda:

| Agente | Métrica objetiva | Métrica humana |
| --- | --- | --- |
| Generar tests | Compilan, pasan, cobertura ganada, mutantes detectados | ¿Prueban algo útil? |
| Revisar código | Bugs conocidos detectados, falsos positivos | ¿Se resolvería el comentario? |
| Documentación | Ejemplos de código ejecutables, enlaces válidos | Claridad |
| Logs | Causa raíz identificada en casos con respuesta conocida | Concisión |
| Base de datos | La consulta devuelve las mismas filas que la correcta | — |

4. Calcular **coste por caso resuelto**, no coste por millón de tokens. Un modelo barato que falla la mitad
   y obliga a repetir puede costar más.
5. Repetir cuando salga un modelo nuevo y en cada cambio importante de prompts.

Ya hay una batería de este tipo para DevAssist en [`evals.py`](../../src/devassist/evals.py) y
[`eval_cases.yaml`](../../src/devassist/eval_cases.yaml) como punto de partida.

## Técnicas para bajar coste sin perder calidad

| Técnica | Qué hace | Ahorro típico | Riesgo |
| --- | --- | --- | --- |
| **Dos niveles de modelo** | Ligero para clasificar, resumir y resultados; fuerte para escribir código | 30-60 % | Elegir mal el nivel de un agente |
| **Caché de prompts** | Las instrucciones y el contexto fijo cuestan una décima parte | Hasta 80-90 % de la parte fija | Hay que mantener el prefijo del prompt estable |
| **Recortar contexto** | Enviar solo el diff y las funciones relacionadas, no ficheros enteros | 30-70 % | Perder contexto necesario |
| **Salidas estructuradas** | Respuesta en JSON con esquema, sin texto de relleno | 10-30 % de salida | Ninguno relevante |
| **API por lotes** | Los proveedores ofrecen ~50 % de descuento si no hace falta respuesta inmediata | 50 % | Respuesta en horas; solo para documentación nocturna o análisis |
| **Enrutado dinámico** | Un modelo ligero decide si la tarea necesita el fuerte | Variable | Complejidad extra; solo con volumen alto |
| **Modelo propio para lo ligero** | Clasificación y enrutado en una GPU pequeña | Coste fijo | Operación |

## Imágenes

| Necesidad | Solución | Coste |
| --- | --- | --- |
| Diagramas de arquitectura, flujos, secuencias | **No usar modelo de imágenes.** Generar Mermaid o PlantUML con el modelo de texto y renderizar | Solo tokens |
| Ilustraciones y portadas de documentación | Modelo de imágenes (OpenAI `gpt-image`, Imagen de Google, FLUX) | ~0,04-0,17 $ por imagen |
| Mockups de interfaz | Generar HTML/CSS con el modelo de texto y hacer captura | Solo tokens |
| Análisis de capturas de pantalla (entrada) | Modelos con visión (GPT-5, Claude) | Tokens de imagen incluidos |

## Cuidados con los modelos

- **Versiones fijadas.** Usar el identificador de modelo exacto, no un alias que cambie por debajo.
- **Retirada de modelos.** Cada proveedor retira modelos con meses de preaviso. Apuntar las fechas.
- **Límites de uso.** Cuotas por minuto y por nivel de cuenta ([límites de OpenAI y Anthropic](https://developers.openai.com/api/docs/guides/rate-limits)).
  Un lote de 50 PR puede toparse con el límite; el backend necesita reintentos con espera creciente.
- **Datos de entrenamiento.** Confirmar por contrato que los datos de la API no se usan para entrenar
  (es lo habitual en API y Azure, no en servicios de consumo).
- **Determinismo.** Temperatura baja (0 a 0,3) para código; los tests de la plataforma no deben depender
  de una respuesta exacta del modelo.
- **Proveedor caído.** Definir un modelo de reserva de otro proveedor para los agentes críticos.
