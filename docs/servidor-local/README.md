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
| [08-foundry-y-extensiones.md](08-foundry-y-extensiones.md) | **Arquitectura final**: modelos de Palantir Foundry, runner de GitHub Actions en el servidor y extensiones propias para Visual Studio y VS Code, paso a paso |
| [09-extension-visual-studio.md](09-extension-visual-studio.md) | **Extensión de Visual Studio completa**: preguntar, proponer y aplicar cambios, pruebas, revisión; cada desarrollador inicia sesión en Foundry y no queda ningún secreto en los PC ni en el servidor |
| [modelos-abiertos/Modelos-Abiertos-Servidor.md](modelos-abiertos/Modelos-Abiertos-Servidor.md) ([PDF](modelos-abiertos/Modelos-Abiertos-Servidor.pdf)) · [English](modelos-abiertos/Open-Models-Server.md) ([PDF](modelos-abiertos/Open-Models-Server.pdf)) | **Modelos gratuitos de pesos abiertos**: qué hardware pide cada uno, opciones por presupuesto con pros y contras, licencias, coste por token frente a Palantir Foundry y las tres mejores propuestas |
| [../../deploy/servidor-local](../../deploy/servidor-local/README.md) | **Despliegue en el servidor**: docker compose con la API, HTTPS (Caddy) y el runner de GitHub Actions, workflows de revisión y propuesta, scripts de instalación, actualización y copias |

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
| Proveedor `foundry` (Palantir AIP) | Probado contra un Foundry simulado (`tests/test_devfactory_foundry.py`), **sin probar contra uno real** |
| API del asistente (`/v1/assist/*`) y login de Foundry por desarrollador | Probados con tests automáticos contra un Foundry simulado (`tests/test_devfactory_assist.py`), **sin probar contra uno real** |
| Extensión de Visual Studio ([`clients/visualstudio`](../../clients/visualstudio)) | Compila sin avisos y genera el `.vsix`; 30 tests de la parte que no depende de Visual Studio, uno de ellos contra el servidor real; interfaz dibujada con WPF fuera de Visual Studio. **No probada aún dentro de Visual Studio** |
| Extensión de VS Code | Código de partida en [08-foundry-y-extensiones.md](08-foundry-y-extensiones.md): pasa la comprobación de tipos de TypeScript; no probada en el IDE ni adaptada aún a la API del asistente |
| Sandbox `docker`, systemd, Caddy, workflow de GitHub Actions | Escritos, **sin probar** |
| Despliegue con docker compose ([`deploy/servidor-local`](../../deploy/servidor-local)) | `devfactory-action` probado contra la API real y un GitHub simulado; compose, workflows y plantillas con tests de coherencia; imágenes y arranque **sin probar** (sin Docker en el equipo de desarrollo) |
| Modelos grandes de la versión A | **Sin probar**: no hay hardware |
