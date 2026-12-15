# Plataforma de agentes para código, tests y documentación

Guía para implementar, paso a paso, la plataforma del diagrama de arquitectura: **tres puntos de entrada**
(VS Code / Visual Studio, Teams, GitHub), **un backend compartido** con Microsoft Agent Framework y
**varios agentes especializados** que comparten uno o más modelos.

> Estado: **documentación de planificación.** No hay código nuevo en esta rama. Las cifras de coste son
> estimaciones con supuestos explícitos; los precios se tomaron de las páginas oficiales citadas en
> [../ALTERNATIVAS.md](../ALTERNATIVAS.md) (10/11/2026) y hay que **revisarlos antes de comprometer
> presupuesto**. Nada se ha probado en un tenant, una suscripción o una organización de GitHub reales.

## Índice de documentos

| Documento | Para qué sirve |
| --- | --- |
| **Este README** | Arquitectura, decisiones clave y cómo leer el resto |
| [01-guia-implementacion.md](01-guia-implementacion.md) | **Paso a paso** en 8 fases, con entregables y criterio de "hecho" de cada una |
| [02-costes.md](02-costes.md) | Tablas de coste: modelos, infraestructura, escenarios de 5, 20 y 60 desarrolladores |
| [03-hosting.md](03-hosting.md) | Dónde ejecutar el backend: Azure, AWS, GCP, Kubernetes, VPS, on-premise |
| [04-modelos.md](04-modelos.md) | Qué modelo para cada agente: OpenAI, Anthropic, abiertos, enrutado por coste |
| [05-casos-de-uso.md](05-casos-de-uso.md) | Casos de uso reales con entrada, flujo, salida y métrica de éxito |
| [06-seguridad-y-riesgos.md](06-seguridad-y-riesgos.md) | Permisos, datos, inyección de prompts, auditoría, riesgos del proyecto |
| [MVP-Local-Server.md](MVP-Local-Server.md) | **(English)** Definición del MVP y plan de 5 semanas con el backend en un servidor local |

## El diagrama, en una tabla

| Capa | Elemento del diagrama | Qué es en la práctica |
| --- | --- | --- |
| Entrada | Visual Studio / VS Code | Extensión que habla con el backend (participante de chat de VS Code, o extensión VSIX para Visual Studio) |
| Entrada | Teams | Bot de Microsoft 365 (Bot Service + Teams SDK) con chat y canales |
| Entrada | GitHub | Workflows de GitHub Actions que se disparan con PR, issues o comentarios (`@bot`) |
| Backend | Shared Backend (Hosting) | Un servicio HTTP (contenedor) con una API única; autentica, registra y enruta |
| Backend | Microsoft Agent Framework | Biblioteca de agentes y workflows (Python o .NET) dentro de ese servicio |
| Backend | Tests generator Workflow | Grafo con bucle: revisar código → generar tests ⇄ revisar tests → ejecutar → revisar resultados → comentar en PR |
| Backend | Agentes sueltos | Documentación, análisis de logs, acceso a base de datos, product owner, generación de imágenes |
| Modelo | Model | Uno o varios modelos (OpenAI, Anthropic, abiertos) tras una capa de abstracción |
| Salida | Teams Chat | Respuesta en el mismo hilo, con tarjetas adaptativas y enlaces |
| Salida | GitHub | Ficheros generados (commits), comentarios en PR, issues y PR nuevas |
| Salida | **"????"** (VS Code) | Sin definir en el diagrama. **Propuesta abajo** |

### La salida pendiente ("????"): qué debería ser

El diagrama deja sin rellenar la salida de VS Code. Propuesta, de menor a mayor esfuerzo:

1. **Respuesta en el panel de chat** con markdown, enlaces a ficheros y botones ("Aplicar", "Descartar").
2. **Vista de diferencias** (diff) con los tests o la documentación propuestos, que el desarrollador
   acepta o rechaza antes de escribir nada en disco.
3. **Diagnósticos en el panel Problemas** para los hallazgos de la revisión de código.
4. **Terminal o tarea** que ejecuta los tests generados en local y devuelve el resultado al agente.

Recomendación: empezar por 1 y 2. Son lo que hace útil la extensión y no requieren más backend.

## Arquitectura

```mermaid
flowchart TB
    subgraph IN["Puntos de entrada"]
        VS["VS Code / Visual Studio<br/>extensión"]
        TM["Teams<br/>bot"]
        GH["GitHub<br/>Actions"]
    end

    subgraph BE["Backend compartido (un contenedor)"]
        API["API única<br/>autenticación · cola · auditoría"]
        subgraph MAF["Microsoft Agent Framework"]
            subgraph WF["Workflow de tests"]
                RC["Revisar código"] --> GT["Generar tests"]
                GT --> RT["Revisar tests"]
                RT -- "rechazados" --> GT
                RT -- "aprobados" --> EX["Ejecutar tests (herramienta)"]
                EX --> RR["Revisar resultados"]
                RR -- "fallan" --> GT
                RR --> PC["Comentar en el PR"]
            end
            AG["Agentes sueltos<br/>docs · logs · base de datos<br/>product owner · imágenes"]
        end
        API --> MAF
    end

    MD["Modelos<br/>OpenAI · Anthropic · abiertos"]
    VS --> API
    TM --> API
    GH --> API
    MAF --> MD

    API --> O1["VS Code<br/>chat · diff · problemas"]
    API --> O2["Teams<br/>chat y tarjetas"]
    API --> O3["GitHub<br/>commits · comentarios<br/>issues · PR"]
```

## Decisiones clave

Cada una tiene su documento; aquí el resumen y la recomendación por defecto.

| Decisión | Opciones | Recomendación por defecto | Documento |
| --- | --- | --- | --- |
| Lenguaje del backend | Python, .NET | **Python** si el equipo ya lo usa; **.NET** si todo el stack es Microsoft. Agent Framework soporta ambos | 01 |
| Hosting | Azure Container Apps, AWS, GCP, Kubernetes, VPS | **Azure Container Apps** (escala a cero, encaja con Teams y Entra ID) | 03 |
| Modelo para trabajo pesado | GPT-5, `gpt-6.1-sol`, Claude Sonnet 5.5, Opus 5.5 | **Sonnet 5.5 o GPT-5**; subir a Opus solo donde las evaluaciones lo justifiquen | 04 |
| Modelo para trabajo ligero | GPT-5 mini, `gpt-6-luna`, Haiku 5.5, abiertos | **Haiku 5.5 o GPT-5 mini** | 04 |
| Enrutado | Un modelo para todo, dos niveles, enrutado dinámico | **Dos niveles** (fuerte/ligero) fijados por agente | 04 |
| Ejecución de tests | En el backend, en GitHub Actions, en contenedor aislado | **En GitHub Actions** (código del cliente nunca se ejecuta en el backend) | 01, 06 |
| Estado y colas | En memoria, Redis, Postgres, Service Bus | **Postgres** para auditoría y estado; cola solo si hay más de unos 50 trabajos simultáneos | 01 |
| Autonomía | Solo comenta, abre PR, hace merge | **Solo comenta y abre PR.** Nunca fusiona ni borra | 06 |

## Orden de implementación recomendado

El valor llega pronto si se avanza por el **flujo de GitHub primero**, porque no necesita interfaz propia
y se puede medir con PR reales:

1. Backend mínimo + un agente + un modelo, probado desde línea de comandos.
2. Workflow de tests con GitHub Actions como entrada y comentarios en PR como salida.
3. Agente de revisión de código y de documentación (misma entrada).
4. Bot de Teams.
5. Extensión de VS Code.
6. Agentes que necesitan acceso a datos delicados (base de datos, logs).
7. Product owner e imágenes, que son los de menor retorno.

El detalle, con tiempos y criterios de salida, está en [01-guia-implementacion.md](01-guia-implementacion.md).

## Relación con el resto del repositorio

| Parte | Qué reutilizar |
| --- | --- |
| [`src/agent_lab/`](../../src/agent_lab) | El patrón de workflow con bucle (`WorkflowBuilder`, ejecutores, puerta de calidad). Es el esqueleto del workflow de tests |
| [`src/devassist/`](../../src/devassist) | Orquestador, servidor de Teams, enmascarado de datos, auditoría y baterías de evaluación. Hoy habla con GitLab; habría que añadir un cliente de GitHub equivalente |
| [DEVASSIST.md](../DEVASSIST.md) | Garantías de seguridad y control de costes ya diseñados |
| [ALTERNATIVAS.md](../ALTERNATIVAS.md) | Comparativa de plataformas de pago (Copilot Studio, GitHub Copilot, GitLab Duo…) frente a construir |
