# DevFactory en un servidor local

Una tarea escrita en un prompt entra; salen el documento de la tarea (requisitos y criterios de
aceptación), el código, tests unitarios, de integración y e2e, y la documentación de usuario y
técnica en varios idiomas. Construido con **Microsoft Agent Framework** (Python) y pensado para
un servidor prestado en el trabajo, accesible solo desde la red local.

## Documentos

| Documento | Contenido |
|---|---|
| [01-servidor.md](01-servidor.md) | **Qué pedir**: CPU, RAM, discos (TB), GPU, red, y el texto para enviar a IT |
| [02-modelos-y-costes.md](02-modelos-y-costes.md) | Versión A (modelo gratuito local) y versión B (modelo de pago) |
| [03-instalacion.md](03-instalacion.md) | Instalación paso a paso en el servidor |
| [04-agentes.md](04-agentes.md) | Los ocho agentes, el flujo y la API |
| [05-uso.md](05-uso.md) | Desde Visual Studio, VS Code, GitHub Actions y línea de comandos |
| [06-seguridad-y-operacion.md](06-seguridad-y-operacion.md) | Riesgos, protecciones, copias, problemas habituales |
| [manual/Manual-Instalacion-Gratuita.md](manual/Manual-Instalacion-Gratuita.md) ([PDF](manual/Manual-Instalacion-Gratuita.pdf)) | Manual formal paso a paso para instalarlo en un servidor existente sin coste de licencias, con diagramas de comunicación |
| [07-copilot-agent.md](07-copilot-agent.md) | (English) GitHub Copilot as the agent: coding agent, CLI or SDK, instead of or inside DevFactory |

## Resumen de la decisión

| | Versión A: modelo gratuito local | Versión B: modelo de pago |
|---|---|---|
| El código sale de la empresa | No | Sí, al proveedor del modelo |
| GPU en el servidor | Imprescindible (24 GB mínimo, 96 GB recomendado) | No |
| RAM | 64 a 128 GB | 16 GB |
| Disco | 2 TB NVMe + 4 TB de copias | 500 GB SSD |
| Coste recurrente | Electricidad | Unos céntimos a ~1 USD por tarea |
| Calidad esperada | Buena en tareas acotadas | Mayor, sobre todo en tests y en tareas grandes |

**Recomendación:** empezar pidiendo el servidor que ofrezcan y arrancar con la versión B (se monta
en una tarde y sirve para saber si el flujo aporta valor). Pasar a la versión A cambiando solo el
fichero de configuración cuando haya GPU o si el código no puede salir de la empresa.

## Probarlo ya en tu PC (sin servidor)

```powershell
pip install -e .
```

```powershell
devfactory run "Un conversor de temperaturas por línea de comandos" --languages en,fr
```

Sin configurar nada usa un modelo simulado (`mock`) que siempre genera la misma suma de dos
números: sirve para ver el flujo, no la calidad. Para usar tu Ollama:

```powershell
$env:DEVFACTORY_PROVIDER = "ollama"
```

```powershell
$env:DEVFACTORY_MODEL_STRONG = "qwen3:8b"
```

## Estado de lo que hay

| Pieza | Estado |
|---|---|
| Flujo de agentes, reglas de rutas, límite de tokens, API HTTP | Probado con tests automáticos (`tests/test_devfactory.py`) |
| Script PowerShell y `devfactory submit` | Probados contra un servidor local con el modelo simulado, sin HTTPS |
| Flujo completo con un modelo real | Probado en un PC con `qwen3:8b` (RTX 3060 de 12 GB, contexto de 4.096): termina en 3 a 6 min, pero los tests generados **no pasan** (una vez 17 de 29 fallaron; otra, dos ficheros no se podían importar). Un modelo de 8B no es suficiente |
| Proveedores `anthropic`, `openai`, `azure` | Escritos, **sin probar** |
| Sandbox `docker`, systemd, Caddy, workflow de GitHub Actions | Escritos, **sin probar** |
| Modelos grandes de la versión A | **Sin probar**: no hay hardware |
