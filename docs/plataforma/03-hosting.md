# Alternativas de hosting para el backend

El "Shared Backend (Hosting)" del diagrama es **un servicio HTTP en un contenedor** con tres necesidades:
recibir webhooks y mensajes (entrada pública con HTTPS), hacer llamadas largas a modelos y a GitHub
(trabajo en segundo plano de varios minutos) y guardar auditoría y estado. No necesita GPU (salvo con
modelos propios), ni mucha CPU, ni escalar a miles de peticiones.

> Precios de lista de pago por uso, orientativos y a verificar. Mismos supuestos de carga que
> [02-costes.md](02-costes.md): ~20 desarrolladores, ~1.500-2.000 ejecuciones de agente al mes.

## Requisitos que condicionan la elección

| Requisito | Por qué importa |
| --- | --- |
| **HTTPS público estable** | Teams y GitHub necesitan una URL a la que llamar. Teams exige certificado válido |
| **Trabajos de minutos** | Un workflow de tests tarda 3-10 minutos. Las funciones sin servidor con límite de 5-10 min se quedan justas |
| **Respuesta rápida al webhook** | GitHub y Teams esperan una respuesta en 10-15 s. Hay que aceptar y trabajar en segundo plano |
| **Secretos gestionados** | Clave de modelo, clave privada de la GitHub App, secreto de Teams |
| **Identidad gestionada** | Para llamar al modelo y a la base de datos sin claves en el código |
| **Salida a internet controlada** | Para limitar a qué dominios puede llamar el agente (defensa contra exfiltración) |
| **Región** | Si hay obligación de datos en la UE, el backend y el modelo deben estar en la UE |

## Comparativa

| Opción | Esfuerzo de puesta en marcha | Coste mensual (20 devs) | Escala a cero | Trabajos largos | Mejor encaje | Peor encaje |
| --- | --- | --- | --- | --- | --- | --- |
| **Azure Container Apps** | Bajo | ~5-35 $ | Sí | Sí, sin límite práctico | **Recomendado por defecto**; Teams, Entra ID y Key Vault nativos | Si la empresa no usa Azure |
| Azure App Service (Linux, B1) | Bajo | ~13 $ fijo | No | Sí (con *Always On*) | Equipos que ya conocen App Service | No escala a cero ni hay cola nativa |
| Azure Functions (plan Flex / consumo) | Medio | 0-10 $ | Sí | Limitado: usar Durable Functions | Webhooks y trabajos cortos | Workflows largos con estado |
| Azure Kubernetes Service | Alto | ~70+ $ (nodos) | No | Sí | Ya hay clúster y equipo de plataforma | Un solo servicio pequeño |
| **AWS App Runner / ECS Fargate** | Bajo-medio | ~15-40 $ | App Runner: casi (pausa) | Sí (Fargate) | Empresa en AWS | Integración con Teams y Entra ID menos directa |
| AWS Lambda + SQS | Medio | 0-10 $ | Sí | Hasta 15 min por invocación | Trabajos cortos y picos | Workflows de más de 15 min |
| **Google Cloud Run** | Bajo | ~5-30 $ | Sí | Sí (hasta 60 min por petición) | Empresa en GCP; muy simple | Identidad corporativa Microsoft |
| **Kubernetes propio** (EKS, GKE, on-premise) | Alto | Depende | No | Sí | Equipo de plataforma y despliegues ya estandarizados | Equipos pequeños |
| **VPS** (Hetzner, DigitalOcean, OVH) con Docker Compose | Bajo-medio | ~5-15 € | No | Sí | Lo más barato; pilotos; datos en la UE | Alta disponibilidad, identidad gestionada, parches |
| **On-premise** (servidor propio) | Medio-alto | Hardware existente | No | Sí | Código que no puede salir de la empresa | Teams y GitHub necesitan acceso público entrante (túnel o proxy inverso) |
| **GitHub Actions como backend** (sin servicio propio) | Bajo | Minutos de Actions | n/a | Hasta 6 h | **Solo agentes de GitHub**, sin Teams ni VS Code | No hay entrada de Teams ni VS Code |

## Las opciones en detalle

### Azure Container Apps (recomendada)

- **Encaje:** el contenedor se despliega con una imagen del registro, escala de 0 a N réplicas y se
  autentica con identidad administrada ante Key Vault, PostgreSQL y Azure OpenAI.
- **Trabajos largos:** usar *Container Apps Jobs* para los workflows (el backend acepta la petición y lanza
  un trabajo), o mantener una réplica mínima de 1 con tareas en segundo plano.
- **Teams:** el endpoint `/api/messages` es público; Azure Bot Service reenvía mensajes firmados.
- **Pros:** escala a cero, HTTPS y certificados gestionados, un solo proveedor y factura con los modelos de
  Azure OpenAI, ya hay una definición `infra/main.bicep` de DevAssist ([`infra/main.bicep`](../../infra/main.bicep)).
- **Contras:** vinculación a Azure; el arranque en frío de unos segundos molesta si se deja escalar a cero
  y alguien espera una respuesta de Teams (poner réplica mínima de 1 si importa).
- **Cuándo no:** si la empresa es de AWS o GCP y no tiene Azure.

### Azure Functions

- **Encaje:** muy bueno para la parte de **webhooks** (aceptar, validar firma, encolar y devolver 202).
- **Problema:** un workflow que dura minutos choca con los límites de tiempo del plan de consumo. Con
  *Durable Functions* se resuelve, pero el modelo de programación cambia y se aleja de un servicio simple.
- **Patrón útil:** Functions como puerta de entrada y cola + Container Apps Jobs para el trabajo largo.
  Más piezas; solo merece la pena si el volumen crece.

### AWS (App Runner, ECS Fargate, Lambda)

- **App Runner** es lo más parecido a Container Apps: contenedor, HTTPS, escala por peticiones. No escala
  a cero del todo (se pausa y cobra poco).
- **ECS Fargate** da control y trabajos largos con colas SQS; algo más de configuración.
- **Lambda** sirve si el trabajo se divide en pasos cortos; el límite de 15 minutos obliga a diseñar los
  workflows como máquinas de estado (Step Functions).
- **Para usar Teams** hay que registrar igualmente un Azure Bot (gratis) y exponer el endpoint de AWS.
  Autenticar a usuarios de Entra ID desde AWS es posible pero requiere más configuración.

### Google Cloud Run

- La más simple de las tres nubes: sube un contenedor y obtén una URL HTTPS. Escala a cero, hasta 60
  minutos por petición y facturación por uso real.
- **Modelos:** además de OpenAI y Anthropic por API, Vertex AI ofrece modelos de Anthropic y Gemini con
  residencia en la UE.
- **Contra:** Teams y Entra ID no son nativos; mismo caso que en AWS.

### Kubernetes (gestionado o propio)

- **Solo tiene sentido si ya existe** un clúster, un equipo que lo opera y despliegues estandarizados
  (Helm, GitOps). Un clúster nuevo para este servicio cuesta más (nodos, balanceador, operación) que todo
  el resto de la plataforma.
- **Pros:** control total de red (políticas de salida), nada de dependencia de un proveedor, sirve también
  para modelos propios con GPU.
- **Contra:** operación y parches.

### VPS con Docker Compose

- **Pros:** es lo más barato y lo más sencillo de entender. Hetzner CX22 (2 vCPU, 4 GB) cuesta unos
  5-6 €/mes, en la UE. Con Caddy o Traefik delante, HTTPS automático con Let's Encrypt.
- **Contras:** no hay identidad gestionada (los secretos van en ficheros o en un gestor aparte), hay que
  parchear el sistema, hacer copias de seguridad de PostgreSQL y vigilar que no se caiga. Sin alta
  disponibilidad.
- **Buen punto de partida para el piloto**, con la idea de migrar a un servicio gestionado al ampliar.

```yaml
# compose.yaml (ilustrativo)
services:
  backend:
    image: ghcr.io/acme/plataforma:latest
    env_file: .env
    restart: unless-stopped
    depends_on: [db]
  db:
    image: postgres:17
    volumes: [pgdata:/var/lib/postgresql/data]
  caddy:
    image: caddy:2
    ports: ["80:80", "443:443"]
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile"]
volumes:
  pgdata:
```

### On-premise

- **Cuándo:** el código no puede salir de la empresa. Casi siempre va con **modelos propios**
  ([04-modelos.md](04-modelos.md)).
- **Problema de conectividad:** Teams y GitHub.com necesitan llamar al backend desde fuera. Opciones:
  proxy inverso en una zona desmilitarizada (DMZ), un túnel (Cloudflare Tunnel, Azure Relay) o, para
  GitHub, **runners autoalojados** que llaman al backend desde dentro (el backend nunca recibe llamadas
  entrantes de GitHub).
- **GitHub Enterprise Server** en la misma red elimina el problema para GitHub.

### GitHub Actions como backend

- Un workflow de Actions puede ejecutar el agente directamente (Python con Agent Framework dentro del
  runner), sin ningún servicio propio.
- **Pros:** cero infraestructura, cero coste fijo, secretos en GitHub, y el código se ejecuta donde ya está.
- **Contras:** no hay entrada de Teams ni de VS Code (no hay un punto al que llamar), cada ejecución arranca
  en frío (~30-60 s), y no hay estado compartido ni auditoría centralizada.
- **Útil como fase 2 reducida**: un MVP de generación de tests y revisión de PR en una semana, antes de
  construir el backend. Si es lo único que se necesita, quizá no haga falta más.

## Recomendación según la situación

| Situación | Hosting recomendado |
| --- | --- |
| Empresa Microsoft (Azure, Teams, Entra ID) | **Azure Container Apps** |
| Quiero probar rápido y barato, con datos en la UE | **VPS** con Docker Compose, y migrar después |
| Solo me interesa GitHub (PR, tests, docs) | **GitHub Actions** como backend, sin servicio propio |
| Empresa en AWS | App Runner o Fargate |
| Empresa en GCP | Cloud Run |
| Ya hay Kubernetes | Un *deployment* más en ese clúster |
| El código no puede salir | On-premise con modelos propios y runners autoalojados |

## Almacenamiento y colas

| Necesidad | Piloto | Producción |
| --- | --- | --- |
| Auditoría y estado | PostgreSQL en el mismo servidor o SQLite | PostgreSQL gestionado (Azure Database, RDS, Cloud SQL) con copias de seguridad |
| Cola de trabajos | En memoria (`asyncio`) | Azure Service Bus / SQS / Cloud Tasks cuando haya más de ~50 trabajos simultáneos o se necesite reintento fiable tras un reinicio |
| Caché de contexto | Ninguna | Redis solo si se repite mucho contexto entre peticiones |
| Secretos | Variables de entorno de la plataforma | Key Vault / Secrets Manager / Secret Manager con identidad gestionada |
| Registros | Salida estándar | OpenTelemetry hacia el servicio de la nube o Grafana |

## Migración entre opciones

La capa de modelos es una variable de entorno y el backend es un contenedor, así que **cambiar de hosting
es rápido** (un día) si se evita usar servicios propietarios en el código. Reglas para conservar esa
libertad:

1. Todo en un contenedor con configuración por variables de entorno.
2. Ninguna llamada a SDK de nube salvo detrás de una interfaz pequeña (secretos, almacenamiento).
3. PostgreSQL estándar, sin extensiones de un proveedor.
4. Cola detrás de una interfaz: en memoria al principio, Service Bus o SQS después.
