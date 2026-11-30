# Costes

Todo lo de este documento es una **estimación con supuestos explícitos**, no una medición. Los precios de
modelos son los de [ALTERNATIVAS.md](../ALTERNATIVAS.md) y de las ramas `alt/*` (consultados el
10/11/2026). Los de infraestructura son precios de lista de pago por uso y varían por región, acuerdo y
divisa. **Revisar todos antes de presupuestar.** Para convertir a euros, dividir aproximadamente por 1,1.

## Índice

- [Supuestos de carga](#supuestos-de-carga)
- [Precios de modelos](#precios-de-modelos)
- [Coste de tokens por escenario](#coste-de-tokens-por-escenario)
- [Infraestructura](#infraestructura)
- [Coste total mensual](#coste-total-mensual)
- [Sensibilidad: si se usa más de lo previsto](#sensibilidad-si-se-usa-más-de-lo-previsto)
- [Comparación con licencias por usuario](#comparación-con-licencias-por-usuario)
- [Costes que suelen olvidarse](#costes-que-suelen-olvidarse)
- [Cómo controlar el gasto](#cómo-controlar-el-gasto)

## Supuestos de carga

Carga mensual de un equipo de **20 desarrolladores** (cifras nuestras, a validar con el piloto). "Fuerte" y
"ligero" son los dos niveles de modelo ([04-modelos.md](04-modelos.md)).

| Agente / flujo | Ejecuciones al mes | Tokens de entrada por ejecución | Tokens de salida por ejecución | Nivel |
| --- | --- | --- | --- | --- |
| Workflow de tests (todos los nodos, con ~1,5 iteraciones) | 200 | 49.000 | 8.500 | Fuerte |
| Revisión de código de PR | 300 | 12.000 | 1.500 | Fuerte |
| Documentación | 100 | 25.000 | 4.000 | Fuerte |
| Product owner | 60 | 10.000 | 3.000 | Fuerte |
| Análisis de logs | 300 | 15.000 | 1.500 | Ligero |
| Acceso a base de datos | 200 | 6.000 | 800 | Ligero |
| Imágenes (texto de petición) | 40 | 2.000 | 300 | Ligero |
| Enrutado y charla (Teams, VS Code) | 1.200 | 1.500 | 200 | Ligero |

**Total mensual:** ~16,5 M tokens de entrada y ~2,7 M de salida en nivel fuerte; ~7,6 M de entrada y
~0,9 M de salida en nivel ligero. La guía original de DevAssist ([Foundry](../../Teams-AI-Agents-Microsoft-Foundry.md))
suponía 53 M y 9 M, porque incluía más revisiones automáticas. Si se activa la revisión en cada PR, se
acerca a esa cifra: ver la [sensibilidad](#sensibilidad-si-se-usa-más-de-lo-previsto).

Los otros tamaños se escalan: 5 desarrolladores ≈ 25 % de la carga, 60 ≈ 300 %.

## Precios de modelos

USD por millón de tokens. Entrada en caché: lectura de la caché de prompts, que aplica a las
instrucciones fijas de cada agente (un buen ahorro, no incluido en las tablas siguientes).

| Proveedor | Modelo | Nivel | Entrada | Entrada en caché | Salida | Residencia en la UE |
| --- | --- | --- | --- | --- | --- | --- |
| Azure OpenAI (Data Zone UE) | GPT-5 | Fuerte | 1,375 | n/d | 11,00 | Sí |
| Azure OpenAI (Data Zone UE) | GPT-5 mini | Ligero | 0,275 | n/d | 2,20 | Sí |
| OpenAI directo | `gpt-5` | Fuerte | 1,25 | n/d | 10,00 | +10 % y aprobación comercial |
| OpenAI directo | `gpt-5-mini` | Ligero | 0,25 | n/d | 2,00 | ídem |
| OpenAI directo | `gpt-6.1-sol` | Fuerte | 2,00 | 0,10 | 10,00 | ídem |
| OpenAI directo | `gpt-6-luna` | Ligero | 0,10 | 0,01 | 0,50 | ídem |
| Anthropic directo | `claude-opus-5-5` | Fuerte+ | 4,00 | 0,20 | 20,00 | No |
| Anthropic directo | `claude-sonnet-5-5` | Fuerte | 2,00 | 0,10 | 10,00 | No |
| Anthropic directo | `claude-haiku-5-5` | Ligero | 0,10 | 0,01 | 0,50 | No |
| Modelos abiertos propios | `gpt-oss-20b`, `gpt-oss-120b` | Ligero / fuerte | Coste fijo de GPU | | | Sí, nada sale de casa |

Imágenes: los modelos de imagen cobran por imagen, no por token. Orden de magnitud de **0,04 a 0,17 $
por imagen** según calidad y tamaño. Con 40 imágenes al mes, **~3 $**. Es despreciable; no justifica
elegir proveedor por esto.

## Coste de tokens por escenario

Con la carga de 20 desarrolladores de arriba, **sin** contar el ahorro por caché de prompts:

| Combinación (fuerte + ligero) | Tokens al mes, 5 devs | 20 devs | 60 devs |
| --- | --- | --- | --- |
| **Azure** GPT-5 + GPT-5 mini (UE) | ~14 $ | **~57 $** | ~170 $ |
| OpenAI `gpt-5` + `gpt-5-mini` | ~13 $ | ~52 $ | ~155 $ |
| OpenAI `gpt-6.1-sol` + `gpt-6-luna` | ~15 $ | ~62 $ | ~185 $ |
| Anthropic Sonnet 5.5 + Haiku 5.5 | ~15 $ | ~62 $ | ~185 $ |
| Anthropic Opus 5.5 + Haiku 5.5 | ~30 $ | ~122 $ | ~365 $ |
| Todo en un modelo fuerte (Azure GPT-5) | ~18 $ | ~73 $ | ~220 $ |
| Modelos propios (GPU alquilada) | Fijo, ver [Infraestructura](#infraestructura) | | |

Conclusión: **a este volumen el modelo es una parte pequeña del coste total.** La diferencia entre las
combinaciones razonables es de decenas de dólares al mes; la diferencia de calidad entre ellas puede valer
mucho más. Elegir por resultados en la batería de evaluación, no por precio.

## Infraestructura

| Componente | Opción | Coste mensual (USD) | Nota |
| --- | --- | --- | --- |
| Backend (contenedor) | Azure Container Apps, 0,5 vCPU / 1 GiB siempre encendido | ~35 | |
| Backend (contenedor) | Azure Container Apps, escala a cero | ~5-10 | Primer mensaje tras inactividad tarda unos segundos (arranque en frío) |
| Registro de imágenes | Azure Container Registry Básico | ~5 | |
| Base de datos de auditoría y estado | Azure Database for PostgreSQL, Flexible Server B1ms | ~13-15 | O PostgreSQL en el mismo contenedor para el piloto (0 $, sin copias de seguridad) |
| Secretos | Key Vault | ~1 | |
| Telemetría | Application Insights / Log Analytics | 0-10 | 5 GB gratis; ~2,30 $ por GB adicional |
| Azure Bot Service | Canal de Teams | 0 | Mensajes ilimitados |
| Minutos de GitHub Actions para ejecutar tests | GitHub Team: 3.000 min incluidos; después ~0,006 $/min en Linux | 0-15 | 200 workflows de tests × ~6 min ≈ 1.200 min: caben en lo incluido |
| Base de datos de lectura para el agente de BD | Réplica de lectura o base de pruebas | 0-50 | Depende de si ya existe |
| Extensión de VS Code | Marketplace privado o `.vsix` | 0 | |
| Dominio y certificado | Dominio propio | ~1 | Certificado gestionado gratis en Container Apps |

**Infraestructura típica del piloto:** ~25-35 $ al mes. **Producción de 20 desarrolladores:** ~55-75 $.

### Alternativa de modelos propios (coste fijo)

| Opción | Coste mensual | Qué da |
| --- | --- | --- |
| GPU de 12 GB que ya existe | ~10-15 € de electricidad | Calidad justa, una petición a la vez. Solo para experimentar |
| Hetzner GEX45 (24 GB) con `gpt-oss-20b` | **214 €** + 209 € de alta | Nivel ligero con garantías de privacidad |
| Hetzner GEX63 (96 GB) con `gpt-oss-120b` | **999 €** + 999 € de alta | Nivel fuerte propio |
| Comprar RTX 5090 (~6.500 €) | ~210 € (amortización a 3 años + luz) | Igual que la GEX45, sin alquiler |

Solo compensa económicamente por encima de unos 1.000-1.500 $ al mes de API, o cuando **el código no
puede salir de la empresa**. Detalle en [`alt/self-hosted`](https://github.com/mirijumjum/learning-agents/tree/alt/self-hosted).

## Coste total mensual

Modelos en Azure (GPT-5 + GPT-5 mini, UE) y hosting en Azure Container Apps.

| Concepto | Piloto, 5 devs | Equipo, 20 devs | Departamento, 60 devs |
| --- | --- | --- | --- |
| Tokens de modelos | ~14 $ | ~57 $ | ~170 $ |
| Imágenes | ~1 $ | ~3 $ | ~9 $ |
| Contenedor | ~8 $ (escala a cero) | ~35 $ | ~70 $ (2 réplicas) |
| Registro, secretos, telemetría | ~8 $ | ~15 $ | ~30 $ |
| Base de datos (PostgreSQL) | 0 $ (en contenedor) | ~15 $ | ~30 $ |
| Minutos de GitHub Actions | 0 $ | 0-5 $ | ~25 $ |
| **Total** | **~30-40 $** | **~125-150 $** | **~330-370 $** |
| **Por desarrollador** | ~7 $ | ~6-7 $ | ~6 $ |

Mismo cálculo con otras alternativas de hosting y modelos, para 20 desarrolladores:

| Combinación | Total mensual aproximado | Comentario |
| --- | --- | --- |
| Azure Container Apps + Azure OpenAI | ~125-150 $ | Referencia. Todo en una factura, datos en la UE |
| Azure Container Apps + Anthropic Sonnet/Haiku | ~130-155 $ | Sin residencia en la UE |
| Azure Container Apps + Anthropic Opus/Haiku | ~190-215 $ | Si las evaluaciones piden el mejor modelo |
| VPS (Hetzner CX22) + API directa | ~70-100 $ | Lo más barato; más trabajo de operación (ver [03-hosting.md](03-hosting.md)) |
| Kubernetes gestionado + API directa | ~190-300 $ | Solo si ya existe un clúster; el clúster en sí cuesta más que el modelo |
| Modelos propios (GEX45) + VPS | ~230-260 € | Coste fijo; sin sorpresas de factura |

## Sensibilidad: si se usa más de lo previsto

La carga es la variable que más mueve el coste. Tokens de modelos al mes con 20 desarrolladores y Azure
GPT-5 + GPT-5 mini:

| Escenario | Multiplicador de carga | Tokens al mes | Cuándo ocurre |
| --- | --- | --- | --- |
| Base | ×1 | ~57 $ | Cifras de arriba |
| Revisión automática en todos los PR | ×2 | ~115 $ | Se activa el evento `pull_request` en vez del comentario manual |
| Uso intensivo | ×3 | ~170 $ | Todo el equipo lo usa a diario y hay repositorios grandes |
| Bucle descontrolado sin topes | ×10 o más | ~570 $+ | Falta tope de iteraciones o de tokens. **Es el riesgo real** |

El último caso no es teórico: un agente que reintenta sin límite, o que vuelve a leer un diff enorme en
cada iteración, multiplica el gasto sin que nadie lo note. Los topes de [06-seguridad-y-riesgos.md](06-seguridad-y-riesgos.md)
valen más que cualquier optimización de precios.

## Comparación con licencias por usuario

Referencia de [ALTERNATIVAS.md](../ALTERNATIVAS.md). Las licencias dan el producto ya hecho; construir da
control.

| Opción | 5 devs | 20 devs | Qué hay que construir | Cubre el diagrama completo |
| --- | --- | --- | --- | --- |
| **Esta plataforma (Azure)** | ~30-40 $ | ~125-150 $ | Todo, ~12 semanas | Sí |
| GitHub Copilot Business (19 $ por usuario) + créditos del agente | ~150-245 $ | ~630-1.005 $ | Poco: configuración en el repositorio | Parcial: sin Teams ni base de datos ni logs |
| Copilot Studio | ~75 $ | ~246 $ | Mucho menos | Parcial |
| Microsoft 365 Copilot (30 $ por usuario) | ~150 $ | ~600 $ | Solo acciones | Parcial |
| GitLab Duo | ~331-888 $ | ~1.323-3.554 $ | Poco | Parcial; para GitLab |

**Punto de equilibrio:** construir cuesta unas 12 semanas de una persona (en euros, del orden de 15.000-25.000 €
según el coste interno). Frente a GitHub Copilot, el ahorro es de unos 500-850 $ al mes con 20
desarrolladores, así que **se amortiza en 2-4 años** salvo que se valore el control (datos, flujo propio,
Teams, integración con la base de datos), que es la verdadera razón para construir. Si el único objetivo
es revisar PR y generar tests en GitHub, las licencias ganan.

## Costes que suelen olvidarse

| Concepto | Orden de magnitud | Nota |
| --- | --- | --- |
| Tiempo de ingeniería | 12 semanas la primera vez, luego ~1 día por semana de mantenimiento | Es el mayor coste con diferencia |
| Evaluaciones | ~5-15 $ por pasada completa de la batería con modelos fuertes | Se ejecutan en cada cambio de prompt o de modelo |
| Revisión humana | Tiempo de revisar lo que genera el agente | Si cuesta más que escribirlo, el agente no ayuda |
| Cambio de modelo | 1-3 días cada vez que un proveedor retira uno | Obliga a repasar prompts y evaluaciones |
| Datos de salida de la nube | Despreciable a este volumen | |
| Revisión legal y de privacidad | Una vez, antes de abrir a más equipos | |
| Formación y soporte | ~2 horas por desarrollador la primera vez | |

## Cómo controlar el gasto

| Control | Dónde | Efecto |
| --- | --- | --- |
| Presupuesto con alertas al 50, 80 y 100 % | Proveedor de modelos y suscripción de Azure | Aviso temprano |
| Tope de tokens por ejecución (p. ej. 300.000) | Backend, en cada workflow | Corta bucles |
| Tope de iteraciones | Workflow (3 generar/revisar, 2 ejecutar) | Corta bucles |
| Tamaño máximo de diff y de contexto | Backend | Evita enviar un monorepo entero |
| Caché de prompts | Cliente de modelo | Hasta un 90 % menos en la parte fija del prompt |
| Modelo ligero para tareas simples | Fábrica de modelos | 5-20 veces más barato por token |
| Disparo bajo demanda en lugar de automático | GitHub Actions | Gasto proporcional al interés real |
| Límite diario por usuario | Backend | Evita abusos y errores en scripts |
| Panel de coste por usuario, repositorio y agente | Auditoría | Detecta qué agente no compensa |
| Interruptor general | Variable de entorno | Apagar todo en un minuto |
