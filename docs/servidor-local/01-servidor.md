# 1. Qué necesita el servidor

El programa en sí es ligero (espera respuestas del modelo). Lo que decide el hardware es **dónde
se ejecuta el modelo**.

## 1.1 Especificaciones

| Componente | A1: local modesto | A2: local recomendado | B: modelo de pago |
|---|---|---|---|
| Para qué modelo | `qwen3.8:27b`, `qwen3-coder:30b`, `gpt-oss:20b` | `qwen3-coder-next`, `gpt-oss:120b` | API externa |
| **GPU** | 1 NVIDIA con **24 a 32 GB** | **96 GB** (1 RTX PRO 6000, o 4 de 24 GB) | Ninguna |
| **RAM** | **64 GB** | **128 GB** (ECC si es posible) | **16 GB** (8 GB como mínimo) |
| CPU | 8 núcleos / 16 hilos | 16 a 32 núcleos | 4 núcleos |
| **Disco principal** | **1 TB NVMe** | **2 TB NVMe** | **500 GB SSD** |
| **Disco de copias** | 2 TB (puede ser NAS) | 4 TB (puede ser NAS) | 500 GB |
| Fuente | 850 W o más | 1200 W o más (1600 W con 4 GPU) | Estándar |
| SAI | Recomendado | Recomendado, 2000 VA o más | Recomendado |

Si el servidor prestado **no tiene GPU**, la única opción razonable es la B. Un modelo grande
sobre CPU responde en decenas de minutos por agente, y una tarea hace al menos 8 llamadas.

## 1.2 En qué se va el disco (versión A2)

| Contenido | Espacio |
|---|---|
| Ubuntu Server, Docker, imágenes del sandbox, logs | 60 GB |
| `qwen3-coder-next:q4_K_M` | 52 GB |
| `qwen3-coder-next:q8_0` (para comparar calidad) | 85 GB |
| `gpt-oss:120b` | 65 GB |
| `gpt-oss:20b`, `qwen3.8:27b`, `qwen3-coder:30b` | 51 GB |
| Sitio para probar modelos nuevos | 500 GB |
| Resultados de trabajos (unos pocos MB cada uno; 10.000 trabajos) | 50 GB |
| Margen (los NVMe rinden peor llenos) | 30 % |
| **Total** | **unos 1,2 TB → pedir 2 TB** |

En la versión B no se descargan modelos: sistema, Docker y resultados caben sobrados en 500 GB.

## 1.3 Por qué esa memoria de GPU

La GPU debe alojar **los pesos del modelo más el contexto** (la conversación que el modelo tiene
delante). Con 32K a 64K tokens de contexto hay que sumar varios GB a los pesos:

| Modelo | Pesos | GPU razonable |
|---|---|---|
| `gpt-oss:20b` | 14 GB | 24 GB |
| `qwen3.8:27b` / `qwen3-coder:30b` | 18 a 19 GB | 24 a 32 GB |
| `qwen3-coder-next:q4_K_M` | 52 GB | 64 GB como mínimo |
| `gpt-oss:120b` | 65 GB | 80 a 96 GB |
| `qwen3-coder-next:q8_0` | 85 GB | Muy justo en 96 GB: contexto reducido |

Tamaños consultados en la biblioteca de Ollama el 2026-12-08.

## 1.4 Precios orientativos de la GPU (si hubiera que comprarla)

Los precios de GPU han subido mucho. Referencias vistas en agregadores europeos entre septiembre y
noviembre de 2026; **pedir presupuesto antes de decidir**:

| Opción | Precio aproximado |
|---|---|
| RTX PRO 6000 Blackwell 96 GB | 16.000 a 17.000 € |
| RTX 5090 32 GB | 6.000 a 9.000 € |
| RTX 3090 24 GB de segunda mano | Preguntar mercado; opción barata para A1 |
| Equipos de memoria unificada de 128 GB | Más baratos que 96 GB de GPU, pero notablemente más lentos |

Las cifras de [02-costes.md](../plataforma/02-costes.md) sobre hardware local son anteriores y
quedan por debajo de estos precios.

## 1.5 Red local

El objetivo: que el servidor se use desde los PCs de desarrollo y desde GitHub Actions **sin
abrir ningún puerto a Internet**.

```mermaid
flowchart LR
    subgraph LAN["Red local de la empresa"]
        VS["PCs: Visual Studio / VS Code"]
        RUN["Runner autoalojado de GitHub<br/>(otra máquina o VM)"]
        subgraph SRV["Servidor"]
            CADDY["Caddy :443 (HTTPS)"] --> API["DevFactory :8080<br/>solo localhost"]
            API --> OLL["Ollama :11434<br/>solo localhost"]
            API --> SBX["Contenedor sandbox<br/>sin red"]
        end
        VS -->|HTTPS + token| CADDY
        RUN -->|HTTPS + token| CADDY
    end
    GH["github.com"]
    RUN -->|"conexión SALIENTE 443"| GH
    API -.->|"solo versión B, saliente 443"| MOD["API del modelo"]
```

**Importante sobre GitHub Actions:** un runner de GitHub en la nube **no puede** ver un servidor
de la red interna. Hace falta un **runner autoalojado** dentro de la red. Es un programa que se
conecta hacia fuera a GitHub y recoge trabajos; no requiere puertos de entrada.

| Requisito de red | Detalle |
|---|---|
| IP fija o reserva DHCP | Para que el nombre no cambie |
| Nombre en el DNS interno | Por ejemplo `devfactory.lan` |
| Cable de 1 GbE | Suficiente; Wi-Fi no |
| Entrada | Solo 443 (la API) y 22 (SSH, solo desde el equipo de administración) |
| Salida durante la instalación | Ubuntu, PyPI, Docker Hub, ollama.com, GitHub |
| Salida en funcionamiento, A | Ninguna para el servidor (el runner necesita github.com) |
| Salida en funcionamiento, B | `api.anthropic.com`, `api.openai.com` o el recurso de Azure |
| Certificado | De la CA interna de la empresa, o la CA propia de Caddy instalada en cada cliente |

El runner conviene ponerlo en **una máquina o VM distinta** (2 núcleos, 4 GB, 50 GB bastan): ejecuta
código definido en los repositorios y no debe compartir equipo con las claves.

## 1.6 Texto para enviar a IT

> Necesitaríamos un servidor (o VM con GPU asignada) para una prueba interna de agentes de
> desarrollo, accesible **solo desde la red local**.
>
> - SO: Ubuntu Server 24.04 LTS o posterior, con acceso SSH por clave y permisos de instalación.
> - Opción con modelo propio (el código no sale de la empresa): GPU NVIDIA de 96 GB (mínimo 24 GB),
>   128 GB de RAM (mínimo 64), 16 núcleos, 2 TB NVMe y 4 TB para copias.
> - Opción con modelo de pago (sin GPU): 4 núcleos, 16 GB de RAM, 500 GB SSD.
> - Red: IP fija, nombre DNS interno, certificado interno, puerto 443 abierto solo desde la red de
>   desarrollo. Ningún puerto publicado a Internet.
> - Una VM pequeña aparte (2 núcleos, 4 GB) para un runner autoalojado de GitHub Actions.
> - Decisiones de seguridad que necesitamos: si se puede enviar código a un proveedor externo de IA,
>   y si se permite un runner autoalojado.

## 1.7 Preguntas para quien te presta el servidor

1. ¿Es físico o una VM? ¿Tiene GPU, cuál y con cuánta memoria?
2. ¿Cuánta RAM y cuánto disco libre?
3. ¿Linux o Windows? ¿Puedo instalar Docker y Ollama?
4. ¿Está encendido 24/7? ¿Quién lo actualiza y hace copias?
5. ¿En qué red está y desde dónde se puede llegar?
6. ¿Hasta cuándo lo prestan?

Si es **Windows**: Ollama y la API funcionan; el sandbox necesita Docker con contenedores Linux
(WSL2) y el fichero de systemd no sirve (habría que registrar un servicio o tarea programada). Los
pasos de [03-instalacion.md](03-instalacion.md) son para Linux.
