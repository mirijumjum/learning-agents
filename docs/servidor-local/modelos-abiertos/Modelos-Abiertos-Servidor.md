# Modelos de pesos abiertos para el servidor de trabajo

Qué modelos gratuitos se pueden instalar, qué hardware necesitan y qué opciones hay con cada presupuesto, con la comparación de coste por token frente a Palantir Foundry

Fecha: 20 de diciembre de 2026 · Versión 1.0

Estado: documento de decisión. Ningún modelo ni equipo de este informe se ha probado todavía en el servidor de la empresa.

## 1. Resumen ejecutivo

Este informe responde a tres preguntas: **qué modelos gratuitos de pesos abiertos existen hoy** que sirvan para DevFactory (código, tests, documentación y agentes), **qué hardware hay que pedir** para cada uno, y **cuánto cuesta cada token** en un servidor propio frente a los modelos que ya usamos a través de Palantir Foundry.

Lo esencial, en seis puntos:

- **Lo que decide el hardware es la memoria de la GPU.** El modelo entero (pesos más contexto) debe caber en ella. Con 32 GB caben modelos de 20 a 30 mil millones de parámetros; con 96 GB, los de 80 a 120 mil millones, que hoy son los mejores para programar en una sola máquina; por encima de 300 GB empiezan los modelos grandes que se acercan a los comerciales.
- **El punto óptimo para un equipo es una GPU de 96 GB** (NVIDIA RTX PRO 6000 Blackwell) con **Qwen3-Coder-Next** (Apache 2.0, 80B con 3B activos, 256K de contexto) o **gpt-oss-120b** (Apache 2.0). Un servidor así cuesta unos **22.500 €** y atiende a 5-15 personas.
- **Para empezar con poco**, una RTX 5090 de 32 GB con **Qwen3.8-27B** o **Devstral Small 2** (ambos Apache 2.0) cuesta unos 12.000 € el equipo entero y sirve a 1-3 personas.
- **La calidad máxima local** (GLM-5.3-Flash, DeepSeek V4-Flash, MiMo-V2.6-Flash, todos MIT) pide 4 GPU de 96 GB: unos 80.000 €.
- **Ningún modelo abierto que quepa en un solo servidor iguala a Claude Opus 5.5 o Sonnet 5.5.** Los mejores locales rinden de forma parecida a los modelos comerciales de hace uno o dos años. Para tareas acotadas (tests, documentación, revisión) suelen bastar; para tareas largas y difíciles, se nota.
- **Por coste puro, un servidor propio rara vez gana.** Foundry ya ofrece modelos abiertos (gpt-oss-120b, Qwen3 235B, DeepSeek V4.1 Flash) a 0,04-0,12 USD por tarea DevFactory. Frente a Claude Sonnet 5.5 en Foundry (unos 0,65 USD por tarea), el servidor de 96 GB se amortiza a partir de unas **1.560 tareas al mes**, pero con un modelo menos capaz. El argumento fuerte para el servidor propio no es el precio: es que **el código no sale de la empresa** y que el gasto es fijo y previsible.

Las tres propuestas finales (sección 11) son:

| Puesto | Para qué | Hardware | Modelo principal | Inversión aproximada |
|---|---|---|---|---|
| **TOP 1** | Equipo de 5 a 15 personas, mejor equilibrio | 1x RTX PRO 6000 96 GB | Qwen3-Coder-Next (y gpt-oss-120b) | ~22.500 € |
| **TOP 2** | Piloto o 1 a 3 personas, mínima inversión | 1x RTX 5090 32 GB (o mini PC de 128 GB) | Qwen3.8-27B o Devstral Small 2 | ~12.000 € (3.000-5.000 € el mini PC) |
| **TOP 3** | Más de 15-20 personas o máxima calidad local | 4x RTX PRO 6000 Max-Q (384 GB) | GLM-5.3-Flash o DeepSeek V4-Flash | ~80.000 € |

## 2. Alcance, supuestos y cómo leer el informe

**Qué entra.** Modelos de lenguaje con los pesos publicados y descargables gratis, que se puedan ejecutar en un servidor de la empresa sin pagar por uso. "Gratuito" no significa "sin coste": se paga el hardware, la electricidad y las horas de quien lo mantiene, y algunas licencias ponen condiciones (sección 6).

**Qué no entra.** Entrenar modelos propios. El ajuste fino (*fine-tuning*) se menciona solo como posibilidad futura.

**Fechas y fuentes.** Los datos de modelos se tomaron de las fichas de Hugging Face, de la biblioteca de Ollama y de cuatro guías comparativas actualizadas entre noviembre y diciembre de 2026 (anexo 12.2). Las tarifas de Foundry son las de la documentación oficial de Palantir consultada el 20 de diciembre de 2026. Salen modelos nuevos cada pocas semanas: **la tabla de modelos caduca rápido; la forma de razonar no**.

**Cifras.** Las puntuaciones de los modelos (SWE-bench y similares) son casi siempre **del propio fabricante**, con herramientas de prueba distintas: sirven para ordenar, no para comparar al decimal. Las velocidades son **estimaciones** a partir del ancho de banda de memoria, no medidas nuestras. Los precios de hardware son orientativos y han subido mucho en 2026; hay que **pedir presupuesto** antes de decidir.

**Cómo leerlo.** Si hay poco tiempo: secciones 1, 9.10 y 11. Para pedir el servidor: secciones 3, 4 y 10.2. Para elegir modelo: secciones 5 y 6. Para el coste: sección 9.

## 3. Conceptos para dimensionar el servidor

Cinco ideas bastan para entender por qué un modelo necesita un hardware concreto y no otro.

### 3.1 Parámetros: modelos densos y modelos MoE

El tamaño de un modelo se mide en **parámetros** (los números que aprendió). "27B" son 27.000 millones. Hay dos arquitecturas:

- **Densos.** Cada token que se genera usa todos los parámetros. Ejemplos: Qwen3.8-27B, Devstral Small 2 (24B), Devstral 2 (123B).
- **Mezcla de expertos (MoE).** El modelo tiene muchos parámetros, pero para cada token solo activa una parte. Se escribe "80B-A3B": 80.000 millones en total, 3.000 millones activos. Ejemplos: Qwen3-Coder-Next (80B-A3B), gpt-oss-120b (117B-A5,1B), GLM-5.3-Flash (320B-A18B).

**Consecuencia práctica:** la **memoria** necesaria depende del total (hay que cargar todos los expertos), pero la **velocidad** depende de los activos. Por eso un MoE de 80B puede ir más rápido que un denso de 27B, siempre que quepa en memoria. Casi todos los modelos buenos de 2026 son MoE.

### 3.2 Cuantización: cuántos bytes ocupa cada parámetro

Los pesos se pueden guardar con más o menos precisión. Menos precisión ocupa menos memoria y va más rápido, a cambio de algo de calidad.

| Formato | Bytes por parámetro | Un modelo de 30B ocupa | Pérdida de calidad típica | Comentario |
|---|---|---|---|---|
| BF16 / FP16 | 2 | ~60 GB | Ninguna (referencia) | Formato original de casi todos |
| FP8 / Q8_0 | ~1 | ~32 GB | Inapreciable | Buen formato para servidores con GPU recientes |
| Q6_K | ~0,8 | ~25 GB | Muy pequeña | Buen compromiso si sobra memoria |
| Q4_K_M / MXFP4 / NVFP4 | ~0,55 | ~17 GB | Pequeña; algo mayor en tareas largas de código | El más usado en local; gpt-oss se publica ya en MXFP4 |
| Q2 / Q3 | ~0,3-0,4 | ~10-12 GB | Notable | Solo para probar un modelo que no cabe de otra forma |

**Regla:** para código y agentes, no bajar de 4 bits. Si un modelo solo cabe a 2-3 bits, es mejor un modelo más pequeño a 4-8 bits.

### 3.3 Contexto y caché KV: la memoria que se olvida

El **contexto** es todo lo que el modelo tiene delante: instrucciones, ficheros de código, historial de la conversación. Para cada token del contexto el modelo guarda una **caché KV** en la memoria de la GPU. Esa memoria se suma a la de los pesos y **se multiplica por el número de peticiones simultáneas**.

Ejemplos (de las fichas de los modelos, a 16 bits):

| Modelo | Caché KV con 64K tokens | Por qué |
|---|---|---|
| Qwen3.8-27B | ~4,3 GB | Solo 16 de sus 64 capas usan atención completa |
| Qwen3-Coder-30B-A3B | ~6,4 GB | 48 capas, 4 cabezas KV |
| Devstral Small 2 (24B) | ~10,7 GB (21,5 GB con 128K) | Atención clásica en todas las capas |
| Qwen3-Coder-Next | ~1,6 GB (12,9 GB para cuatro sesiones de 128K) | Atención lineal en 36 de 48 capas |

DevFactory manda tareas de 20.000 a 85.000 tokens de entrada. **Hay que reservar memoria para 32K-64K de contexto por petición como mínimo.** La caché se puede guardar en 8 bits (`OLLAMA_KV_CACHE_TYPE=q8_0` o `--kv-cache-dtype fp8` en vLLM) y ocupa la mitad.

> **Aviso importante:** Ollama usa por defecto un contexto pequeño (4.096 tokens con menos de 24 GB de GPU). Con eso el modelo no ve el código entero y la calidad cae sin dar ningún error. Siempre fijar `OLLAMA_CONTEXT_LENGTH` (sección 7).

### 3.4 Velocidad: ancho de banda, *prefill* y *decode*

Un modelo trabaja en dos fases:

- **Prefill (leer la entrada).** Procesa todos los tokens de entrada de golpe. Depende de la **potencia de cálculo** de la GPU. En una GPU moderna son miles de tokens por segundo; en equipos de memoria unificada, cientos.
- **Decode (escribir la respuesta).** Genera un token tras otro. Cada token obliga a leer de memoria todos los pesos activos. Depende del **ancho de banda de memoria**.

Estimación sencilla de la velocidad de escritura de una petición:

```
tokens/s ≈ ancho de banda (GB/s) × 0,7 ÷ GB de pesos activos por token
```

Ejemplo: Devstral 2 (denso, 62 GB a 4 bits) en una RTX PRO 6000 (1.790 GB/s) → 1.790 × 0,7 ÷ 62 ≈ **20 tokens/s**. El mismo modelo en un equipo de 273 GB/s (DGX Spark) → **~3 tokens/s**: inservible para agentes. En cambio, un MoE con 3B activos (unos 1,7 GB por token) va muchísimo más rápido en ambos.

Para DevFactory importan las dos fases: los agentes leen mucho código (prefill) y escriben bastante (decode). Una tarea típica lee 85.000 tokens y escribe 48.000.

### 3.5 Concurrencia: varias personas a la vez

Con un motor de inferencia de servidor (vLLM, SGLang) la GPU atiende **varias peticiones a la vez** agrupándolas (*continuous batching*). Cada petición individual va algo más lenta, pero el total de tokens por segundo se multiplica por 3 a 10. El límite lo pone la memoria libre para la caché KV. Ollama también admite peticiones paralelas (`OLLAMA_NUM_PARALLEL`), pero rinde mucho menos con muchas a la vez.

### 3.6 Regla rápida de dimensionado

```
memoria GPU necesaria ≈ pesos cuantizados + caché KV × peticiones simultáneas + 10-20 % de margen
pesos a 4 bits ≈ parámetros totales × 0,55 bytes
RAM del servidor ≥ memoria total de las GPU (mejor 1,5 a 2 veces)
disco ≥ 3 veces lo que ocupen los modelos que se quieran tener (versiones, pruebas)
```

## 4. Hardware: niveles y opciones

### 4.1 El mapa de opciones

![Hardware: memoria frente a ancho de banda](img/fig2-hardware-es.png)

Cada equipo ocupa un sitio en dos ejes. **A la derecha** (más memoria): caben modelos más grandes. **Arriba** (más ancho de banda): el mismo modelo escribe más rápido. Las GPU de NVIDIA están arriba; los equipos de memoria unificada (Ryzen AI Max+ 395, DGX Spark) están a la derecha pero abajo: tienen memoria barata y lenta.

Precios orientativos vistos entre septiembre y diciembre de 2026 (en euros, agregadores europeos; en dólares, guías de EE. UU.). Los precios de GPU y de memoria RAM han subido mucho este año: tomarlos como orden de magnitud.

### 4.2 Nivel 0: servidor sin GPU

| Aspecto | Detalle |
|---|---|
| **Qué es** | Usar el servidor que ya exista, solo con CPU y RAM |
| **Qué modelos** | Hasta gpt-oss-20b o Qwen3-Coder-30B-A3B (MoE con 3B activos) a 4 bits |
| **Velocidad** | Escritura de 5 a 20 tokens/s con un MoE pequeño y RAM DDR5 de varios canales. Lectura de la entrada muy lenta: 85.000 tokens pueden tardar de 5 a 20 minutos |
| **Coste** | 0 € si el servidor ya existe |
| **Pros** | Sin compra; sirve para probar la instalación y el flujo |
| **Contras** | Una tarea DevFactory hace al menos 8 llamadas al modelo: **de decenas de minutos a horas por tarea**. No es usable para trabajo real |

**Veredicto:** solo para comprobar que todo funciona. Si el servidor no tiene GPU, la opción razonable es seguir con Foundry.

### 4.3 Nivel 1: una GPU de 24 a 32 GB

| Opción | Memoria | Ancho de banda | Consumo | Precio orientativo | Notas |
|---|---|---|---|---|---|
| **RTX 5090** | 32 GB GDDR7 | 1.790 GB/s | 575 W | 6.000-9.000 € (UE); 2.000-4.000 USD (EE. UU.) | La más rápida de su clase; consumo alto |
| RTX 3090 / 4090 de segunda mano | 24 GB | 936 / 1.008 GB/s | 350 / 450 W | Mercado de segunda mano | Barata; sin garantía; la 3090 no tiene FP8 |
| Radeon AI PRO R9700 (AMD) | 32 GB | ~640 GB/s | 300 W | ~1.300 USD en su lanzamiento (2025); comprobar | Más barata; software (ROCm) menos maduro que CUDA |

**Qué modelos caben:** Qwen3.8-27B, Devstral Small 2 (24B), Gemma 4 31B, Qwen3-Coder-30B-A3B, gpt-oss-20b, todos a 4 bits con 32K-64K de contexto.

**Velocidad estimada:** 60-90 tokens/s con Qwen3-Coder-30B-A3B en una RTX 5090; 25-35 con Devstral Small 2 en una 4090; ~80 con Qwen3.8-27B en una 5090.

**Pros:** precio contenido; modelos de 2026 de este tamaño son sorprendentemente buenos (Devstral Small 2: 68 % en SWE-bench Verified, según Mistral); instalación sencilla con Ollama.

**Contras:** solo un modelo cargado a la vez; poco margen para varios usuarios con contexto largo; la RTX 5090 es una tarjeta de consumo: **la licencia del controlador GeForce no permite su uso en centros de datos** (un servidor en una sala de la oficina es una zona gris: consultar con IT o compras); refrigeración de tres ranuras, difícil de meter en un servidor de rack.

### 4.4 Nivel 2: equipos de memoria unificada de 128 GB

En estos equipos la CPU y la GPU comparten una memoria grande. Mucha capacidad por poco dinero, pero lenta.

| Opción | Memoria útil para el modelo | Ancho de banda | Software | Precio orientativo |
|---|---|---|---|---|
| **NVIDIA DGX Spark** (GB10) | 128 GB | 273 GB/s | CUDA, DGX OS (Ubuntu); se pueden unir dos | 4.000-4.700 USD |
| **AMD Ryzen AI Max+ 395** ("Strix Halo"; Corsair, Beelink, AMD Ryzen AI Halo...) | Hasta ~96 GB en Windows, algo más en Linux | 256 GB/s | ROCm o Vulkan con llama.cpp; vLLM limitado | 2.700-4.000 USD |
| Apple Mac Studio M3 Ultra | Hasta 96 GB en la configuración actual | 819 GB/s | MLX, llama.cpp; macOS no es un sistema de servidor | ~5.000 USD |

**Qué modelos caben:** gpt-oss-120b (65 GB), Qwen3-Coder-Next (46-52 GB), Nemotron 3 Super (~60 GB). Con 128 GB no caben bien los de 300B.

**Velocidad estimada:** con gpt-oss-120b, 30-50 tokens/s de escritura. **La lectura de la entrada es el punto débil**: con 85.000 tokens de entrada, un agente puede esperar uno o varios minutos antes de empezar a escribir. El DGX Spark tiene bastante más cálculo que el Ryzen AI Max+ y lee la entrada más rápido. Un modelo denso grande (Devstral 2) va a 3-5 tokens/s: inservible.

**Pros:** barato, silencioso, consume 150-250 W; permite usar modelos de 120B que no caben en una GPU de 32 GB; buena opción de escritorio para una o dos personas.

**Contras:** lento con varias personas y con contexto largo; no es hardware de servidor (sin gestión remota, sin ECC en la mayoría, sin rack); el Ryzen depende de un software menos maduro.

**DGX Spark frente a Ryzen AI Max+ 395:** misma memoria y ancho de banda parecido. El DGX Spark cuesta más, pero tiene CUDA (todo el software funciona igual que en las GPU grandes), más potencia para leer la entrada y una red de 200 GbE para unir dos. El Ryzen es más barato y es un PC normal (Windows o Linux), pero con soporte de software menos completo. **Para DevFactory, DGX Spark** si se elige esta categoría.

### 4.5 Nivel 3: una GPU de 96 GB (el punto óptimo)

| Opción | Memoria | Ancho de banda | Consumo | Formato | Precio orientativo |
|---|---|---|---|---|---|
| **RTX PRO 6000 Blackwell Workstation** | 96 GB GDDR7 ECC | 1.790 GB/s | 600 W | Ventilación abierta, para torre | 16.000-17.000 € (UE); 8.500-14.500 USD (EE. UU.) |
| **RTX PRO 6000 Blackwell Max-Q** | 96 GB | 1.790 GB/s | 300 W | Turbina (expulsa el aire fuera); para varias GPU juntas | Similar |
| **RTX PRO 6000 Blackwell Server Edition** | 96 GB | 1.790 GB/s | Hasta 600 W | Pasiva, para servidores de rack con flujo de aire | Similar, vía integrador |

**Qué modelos caben:** Qwen3-Coder-Next (Q4, 52 GB, con sitio para varias sesiones de 128K), gpt-oss-120b (65 GB), Nemotron 3 Super (NVFP4), Devstral 2 (62-75 GB, justo de contexto), y cualquiera del nivel 1 con mucho margen.

**Velocidad estimada:** Qwen3-Coder-Next 60-150 tokens/s por petición; con vLLM y varias peticiones, varios cientos de tokens/s en total. gpt-oss-120b, 100-200 por petición. Devstral 2, unos 20.

**Pros:** cabe la mejor generación de modelos para un solo equipo; memoria ECC; controladores profesionales sin restricción de uso en centros de datos; deja espacio para varias personas a la vez; se puede añadir una segunda GPU más adelante.

**Contras:** precio alto y volátil; un solo modelo grande cargado a la vez (Qwen3-Coder-Next más gpt-oss-120b no caben juntos).

**RTX PRO 6000 frente a RTX 5090:** mismo chip y **mismo ancho de banda**, es decir, la misma velocidad con un modelo que quepa en las dos. La diferencia es la **memoria (96 frente a 32 GB)**, la ECC, la licencia de uso y las versiones de 300 W para servidor. Pagar el triple solo tiene sentido si se quieren los modelos de 80-120B o atender a varias personas.

### 4.6 Nivel 4: dos a cuatro GPU de 96 GB

| Configuración | Memoria | Qué permite | Precio orientativo (servidor completo) |
|---|---|---|---|
| **2x RTX PRO 6000** | 192 GB | Dos modelos grandes a la vez (p. ej., Qwen3-Coder-Next para código y gpt-oss-120b para documentación), o el doble de usuarios con el mismo modelo | ~41.000 € |
| **4x RTX PRO 6000 Max-Q** | 384 GB | Modelos MoE de 280-320B a 4 bits: GLM-5.3-Flash, DeepSeek V4-Flash, MiMo-V2.6-Flash; o 4 modelos medianos a la vez | ~80.000 € |

**Requisitos extra:** CPU con muchas líneas PCIe 5.0 (AMD EPYC, Threadripper PRO o Intel Xeon), placa con 4 ranuras x16, 256-512 GB de RAM, fuentes redundantes de 2.000 W o más, chasis de 4U con buen flujo de aire, y un enchufe y una línea eléctrica preparados (unos 2 kW continuos). Para repartir un modelo entre GPU se usa **paralelismo de tensores** de vLLM o SGLang. Sin NVLink en esta familia, la comunicación va por PCIe: funciona bien para inferencia.

**Pros:** calidad cercana a los mejores modelos abiertos; muchas personas a la vez; flexibilidad.

**Contras:** inversión grande; ruido y calor (necesita sala técnica); más complejidad de administración.

### 4.7 Nivel 5: nodo de centro de datos (8 GPU)

Ocho H200 (141 GB cada una, 4.800 GB/s), B200 o B300. Es lo que piden los modelos de frontera abiertos: Kimi K3.1 Pro (2,8 billones de parámetros, 1,56 TB en MXFP4), GLM-5.3 (744B), DeepSeek V4.1-Flash (552B, ~510 GB). Un clúster de cuatro H200 ya supera los 100.000 USD; un nodo de ocho, varios cientos de miles de euros, además de un centro de datos con refrigeración adecuada.

**Veredicto:** fuera de proporción para un equipo de desarrollo. Se incluye solo para explicar por qué no se proponen esos modelos. Si alguna vez hicieran falta, se pueden usar a través de Foundry (que ya ofrece Kimi K3.1 Pro, GLM 5.3 y DeepSeek V4.1 Flash) o alquilando GPU por horas.

### 4.8 Opciones parecidas: en qué se diferencian

| Comparación | Lo que es igual | Lo que cambia | Cuándo elegir cada una |
|---|---|---|---|
| RTX 5090 frente a RTX PRO 6000 | Chip y velocidad | 32 frente a 96 GB, ECC, licencia, formatos de servidor, precio x2-3 | 5090 para modelos de ~30B y pocas personas; PRO 6000 para modelos de 80-120B o equipo |
| 1x PRO 6000 frente a 4x RTX 3090 de segunda mano (96 GB) | Memoria total | Las 3090 reparten el modelo por PCIe (más lento), consumen ~1.400 W, sin garantía ni FP8 | PRO 6000 salvo que el presupuesto sea mínimo y haya alguien que disfrute montando hardware |
| PRO 6000 Workstation frente a Max-Q | Memoria y chip | 600 frente a 300 W; la Max-Q rinde algo menos (~10-15 %) pero cabe de dos en dos y expulsa el calor | Workstation para una GPU en torre; Max-Q para 2-4 GPU |
| DGX Spark frente a PRO 6000 | Ambos ejecutan gpt-oss-120b | La PRO 6000 escribe ~6 veces más rápido y lee la entrada mucho más rápido | Spark para una persona en su mesa; PRO 6000 para un servicio compartido |
| Comprar frente a alquilar GPU por horas | Mismo hardware | Alquilar no tiene inversión, pero el código sale a otro proveedor y el coste mensual a jornada completa supera pronto la amortización | Alquilar para **probar** modelos antes de comprar |

### 4.9 El resto del servidor

El modelo vive en la GPU, pero el resto del equipo también cuenta. Para el nivel 3 (TOP 1) y como referencia para los demás:

| Componente | Nivel 1 (32 GB) | Nivel 3 (96 GB) | Nivel 4 (384 GB) | Por qué |
|---|---|---|---|---|
| CPU | 8-16 núcleos | 16-24 núcleos (Threadripper, EPYC o Xeon W) | EPYC o Xeon con 128 líneas PCIe | Prepara las peticiones, ejecuta DevFactory y los tests en contenedores |
| RAM | 64 GB | 128 GB ECC | 512 GB ECC | Debe poder cargar el modelo antes de pasarlo a la GPU; ayuda si algo se desborda |
| Disco principal | 1 TB NVMe | 2 TB NVMe | 4 TB NVMe | Modelos (cada uno de 15 a 200 GB), varias versiones, imágenes Docker |
| Disco de copias | 2 TB | 4 TB (puede ser NAS) | 8 TB | Copias de configuración, resultados y auditoría |
| Fuente | 1.000 W | 1.200 W (1.600 W si se prevé una segunda GPU) | 2x 2.000 W redundantes | Picos de consumo de las GPU |
| Red | 1 GbE | 10 GbE recomendado | 10-25 GbE | Descarga de modelos de 50-500 GB; acceso de los PC |
| SAI | Recomendado | 2.000 VA o más | 3.000 VA o más | Un corte durante una carga corrompe poco, pero tumba el servicio |
| Sistema | Ubuntu Server LTS | Ubuntu Server LTS | Ubuntu Server LTS | Controlador NVIDIA, CUDA, NVIDIA Container Toolkit, Docker |
| Gestión remota | Opcional | IPMI / BMC | IPMI / BMC | Reiniciar y diagnosticar sin ir a la sala |

**Espacio en disco del nivel 3, en detalle:** sistema y Docker 60 GB; Qwen3-Coder-Next Q4 52 GB y Q8 85 GB (para comparar); gpt-oss-120b 65 GB; tres modelos pequeños unos 50 GB; sitio para probar modelos nuevos 500 GB; resultados de 10.000 tareas unos 50 GB; 30 % de margen. Total cercano a 1,2 TB: **pedir 2 TB**.

## 5. Catálogo de modelos

### 5.1 Tabla general

![Memoria necesaria por modelo](img/fig1-memoria-es.png)

La tabla recoge los modelos abiertos relevantes para programar y para agentes a fecha de diciembre de 2026, ordenados por la memoria que piden. "SWE-bench V." es SWE-bench Verified (resolver incidencias reales de GitHub), dato del fabricante salvo que se indique.

| Modelo | Fabricante | Parámetros (total / activos) | Contexto | Licencia | Memoria (4 bits + contexto) | Nivel mínimo | SWE-bench V. |
|---|---|---|---|---|---|---|---|
| gpt-oss-20b | OpenAI | 21B / 3,6B | 128K | Apache 2.0 | ~17 GB | 1 | 62 (variante no indicada; también la del 120b) |
| Qwen3.8-27B | Alibaba | 27B denso | 262K | Apache 2.0 | ~23 GB | 1 | Sin dato; SWE-bench Pro 61,7 |
| Gemma 4 31B | Google | 31B denso | 256K | Apache 2.0 | ~25 GB | 1 | Sin dato; LiveCodeBench 80 |
| Devstral Small 2 | Mistral | 24B denso | 256K | Apache 2.0 | ~26 GB | 1 | 68,0 |
| Qwen3-Coder-30B-A3B | Alibaba | 30,5B / 3,3B | 256K | Apache 2.0 | ~26 GB | 1 | ~64 (aproximado) |
| Inkling 2 Mini | Thinking Machines | 26,4B / 3,4B | Ventana deslizante | Apache 2.0 | ~20-28 GB | 1 | 79,2 (solo bash, ficha del fabricante) |
| Nanbeige4.3-33B | Nanbeige | 33B denso | 512K | Apache 2.0 | ~21 GB + 14 GB de KV a 64K | 1 | Sin dato; SWE-bench Pro 60,3 |
| Qwen3-Coder-Next | Alibaba | 80B / 3B | 256K | Apache 2.0 | ~65 GB | 3 | 70,6 |
| Nemotron 3 Super | NVIDIA | 120B / 12B | 1M | NVIDIA Open Model License | ~70 GB | 3 | 60,5 |
| gpt-oss-120b | OpenAI | 117B / 5,1B | 128K | Apache 2.0 | ~72 GB | 3 (o 2) | 62,4 (variante no indicada) |
| Devstral 2 | Mistral | 123B denso | 256K | MIT modificada (límite de ingresos) | ~90 GB | 3 (justo) | 72,2 |
| Mistral Medium 3.5 | Mistral | 128B denso | 256K | MIT modificada (límite de ingresos) | ~92 GB | 3 (justo) | 77,6 |
| DeepSeek V4-Flash | DeepSeek | 284B / 13B | 1M | MIT | ~185 GB | 4 (4 GPU) | 79,0 (máximo razonamiento, versión preliminar) |
| MiMo-V2.6-Flash | Xiaomi | 309B / 15B | 1M | MIT | ~195 GB | 4 (4 GPU) | Sin dato |
| GLM-5.3-Flash | Z.ai | 320B / 18B | 1M | MIT | ~195 GB | 4 (4 GPU) | Sin dato; Terminal-Bench 4.1 32,8 % |
| MiniMax-M3.1-Flash | MiniMax | 428B / 23B | 1M | Licencia comunitaria (base no comercial) | ~255 GB | 4 | Sin dato; DeepSWE 73,7 |
| GLM-5.3 | Z.ai | 744B / 40B | 1M | Licencia GLM-5.3 (tipo MIT con cláusula) | ~450 GB | 5 | Sin dato; Terminal-Bench 4.1 40,9 % |
| DeepSeek V4.1-Flash | DeepSeek | 552B / 8-16B | 1M | MIT | ~545 GB | 5 | Sin dato; DeepSWE 74-77 |
| Kimi K3.1 Pro | Moonshot | 2,8T / 104B | 1M | Kimi K3.1-Pro (MIT con condiciones) | ~1,6 TB | 5 (8 GPU B300) | Sin dato; el abierto más cercano a Opus 5.5 |

Referencia comercial (no abierto): Claude Opus 5.5 obtiene un 46,9 % en FrontierCode-AA frente al 31,2 % del mejor abierto (Tencent Hy4), y un 59,1 % en Terminal-Bench 4.1, superado solo por Kimi K3.1 Pro (68,2 %), según los datos de Artificial Analysis recogidos por Pinggy (noviembre de 2026).

### 5.2 Familia Qwen (Alibaba)

La familia más completa para programar en local, casi toda con licencia **Apache 2.0** (uso comercial libre).

**Qwen3-Coder-Next (80B-A3B, febrero de 2026).** El mejor modelo de código para una sola GPU de 96 GB.
- Pros: 70,6 % en SWE-bench Verified con solo 3B activos, así que es rápido; contexto de 256K; atención lineal en la mayoría de capas (la caché KV ocupa muy poco y caben varias sesiones largas); pensado para agentes y llamadas a herramientas; Apache 2.0.
- Contras: solo modo sin razonamiento explícito (no "piensa" antes de responder), lo que se nota en tareas de diseño; necesita vLLM 0.15 o superior (o SGLang 0.5.8) con el analizador `qwen3_coder` para las llamadas a herramientas; 52 GB a 4 bits, así que no cabe en el nivel 1.

**Qwen3.8-27B (agosto de 2026).** El generalista denso más reciente de tamaño medio.
- Pros: multimodal (lee capturas de pantalla y diagramas); 262K de contexto ampliable a 1M; LiveCodeBench 90,3 y Terminal-Bench 2.1 73,0 (fabricante); caché KV pequeña; cabe en 24-32 GB.
- Contras: razona por defecto y escribe mucho antes de responder (más lento por tarea; se puede desactivar); al ser denso es más lento que los MoE de su memoria; en pruebas de agentes independientes queda por debajo de los modelos de 96 GB (índice de Artificial Analysis 20).

**Qwen3-Coder-30B-A3B (julio de 2025).** El veterano.
- Pros: muy rápido (60-90 tokens/s en una RTX 5090); estable y bien soportado en Ollama, llama.cpp y vLLM.
- Contras: superado por Qwen3.8-27B y Devstral Small 2 en calidad; tiene más de un año.

**Qwen4-35B-A3B (3 de diciembre de 2026).** Recién publicado, Apache 2.0, 1M de contexto, con visión. **Sin evaluaciones independientes todavía**: vigilarlo y probarlo en enero.

### 5.3 gpt-oss (OpenAI)

**gpt-oss-120b (117B-A5,1B) y gpt-oss-20b (21B-A3,6B), agosto de 2025.**
- Pros: Apache 2.0 con una política de uso; se publican ya en MXFP4 (65 y 14 GB), sin necesidad de cuantizar; muy rápidos por los pocos parámetros activos; buen razonamiento (GPQA 80,1); niveles de razonamiento ajustables (bajo, medio, alto); el 120b cabe en una GPU de 80-96 GB o en un equipo de 128 GB; Foundry también lo ofrece, así que se puede probar allí antes de comprar.
- Contras: contexto de 128K (la mitad que Qwen3-Coder-Next); exige el formato de respuesta "harmony" (los motores recientes lo traen; versiones antiguas fallan con las herramientas); en código agéntico queda por debajo de Qwen3-Coder-Next; tiene ya más de un año.

### 5.4 Mistral: Devstral y compañía

**Devstral Small 2 (24B denso, diciembre de 2025, Apache 2.0).** El mejor modelo de código para 32 GB según SWE-bench Verified (68,0 %).
- Pros: especializado en agentes de programación; 256K de contexto; licencia Apache 2.0; funciona en un Mac de 32 GB.
- Contras: denso, así que más lento que un MoE (25-35 tokens/s en una 4090); su caché KV es grande (21,5 GB con 128K de contexto), por lo que en 32 GB hay que limitarse a 32K-64K.

**Devstral 2 (123B denso, diciembre de 2025) y Mistral Medium 3.5 (128B denso, abril de 2026).** Más calidad (72,2 % y 77,6 % en SWE-bench Verified), pero:
- **Licencia MIT modificada que excluye a empresas con más de 20 millones de USD de ingresos mensuales** sin un acuerdo comercial. Si la empresa supera ese umbral, no son gratuitos.
- Densos de 123-128B: unos 20 tokens/s en una RTX PRO 6000 y apenas sitio para contexto en 96 GB.

**Mistral Small 4 (119B-A6,5B, marzo de 2026, Apache 2.0).** MoE de uso general; ~75 GB a 4 bits. Sin puntuaciones oficiales comparables; alternativa a gpt-oss-120b.

**Codestral 22B:** licencia de no producción. **No usar en la empresa.**

### 5.5 Gemma 4 (Google)

**Gemma 4 31B (denso) y Gemma 4 26B-A4B (MoE), abril de 2026, Apache 2.0.**
- Pros: licencia Apache 2.0 (las versiones anteriores tenían licencia propia); 256K de contexto; LiveCodeBench 80; buen multilingüe (útil para las traducciones de la documentación); la versión MoE cabe en 16 GB.
- Contras: menos orientado a agentes de programación que Qwen o Devstral; sin puntuación SWE-bench publicada.

### 5.6 Nemotron (NVIDIA)

**Nemotron 3 Super (120B-A12B, marzo de 2026).** Híbrido Mamba-Transformer, 1M de contexto, formato NVFP4 que cabe en una RTX PRO 6000. SWE-bench 60,5 %.
- Pros: contexto enorme con poca memoria (las capas Mamba no tienen caché KV); muy optimizado para GPU NVIDIA.
- Contras: **NVIDIA Open Model License** (permite uso comercial, pero es una licencia propia: revisar); en código queda por debajo de Qwen3-Coder-Next.

**Nemotron 3.5 Lightning (31,6B-A3,6B)** y **Nemotron 3.5 Super VL (120B-A12B, octubre de 2026):** licencia OpenMDW-1.1, muy rápidos (~314 tokens/s alojado), pero con índices de calidad bajos en agentes (6 y 14).

### 5.7 Otros modelos de 2026 para un solo equipo

| Modelo | Licencia | Tamaño | Punto fuerte | Punto débil |
|---|---|---|---|---|
| Inkling 2 Mini (Thinking Machines) | Apache 2.0 | 26,4B-A3,4B, 18-20 GB | 79,2 % SWE-bench V. solo bash (ficha); rápido por tarea | Resultados muy dispares entre pruebas (Terminal-Bench 4.1 5,6 %) |
| Nanbeige4.3-33B | Apache 2.0 | 33B denso, 21 GB | El mejor de 32 GB en Terminal-Bench 4.1 (29,3 %); 512K de contexto | No está en Ollama (usar llama.cpp); caché KV grande |
| Arete-27B (Nous Research) | Apache 2.0 | 27B, ~15 GB | Ajuste de Qwen3.8-27B para terminal (70 % frente a 67 %) | Ajuste de un tercero, poco probado |
| Muse Glimmer 30B (Meta) | Apache 2.0 | 29,6B denso | Multimodal; muy rápido con decodificación especulativa | Poca calidad en agentes (índice 6) |
| Granite 4.2 30B (IBM) | Apache 2.0 | 30B denso | 57 % SWE-bench V.; empresa conservadora con buena documentación de datos | Por debajo de los anteriores |
| Mellum2.1 Thinking (JetBrains) | Apache 2.0 | 12B-A2,5B, ~8 GB | Ligero, para autocompletado | No para agentes |

### 5.8 Modelos MoE grandes (nivel 4)

**DeepSeek V4-Flash (284B-A13B, abril de 2026, MIT).** 167 GB tal como se publica (FP4 + FP8). La versión preliminar obtuvo 79,0 % en SWE-bench Verified con razonamiento máximo. 1M de contexto. Pros: licencia MIT, calidad muy alta, pocos parámetros activos. Contras: se publica sin plantilla de chat lista (hay que configurarla); con 4 GPU de 96 GB queda poco sitio para muchas sesiones de 1M.

**GLM-5.3-Flash (320B-A18B, agosto de 2026, MIT).** Multimodal, 1M de contexto, atención híbrida con caché KV 4,4 veces más pequeña que GLM-5.3. Unos 176 GB a 4 bits. Índice de Artificial Analysis 28 y Terminal-Bench 4.1 32,8 %. Pros: MIT; soportado en llama.cpp y vLLM; buen equilibrio. Contras: en Ollama solo hay versión en la nube.

**MiMo-V2.6-Flash (309B-A15B, septiembre de 2026, MIT).** De Xiaomi; ~178 GB a 4 bits; texto, imagen, vídeo y audio; índice 27. Alternativa a los dos anteriores.

**MiniMax-M3.1-Flash (428B-A23B, octubre de 2026).** Buena calidad (DeepSWE 73,7 %), pero **licencia comunitaria con concesión base no comercial**: el uso comercial exige mostrar un aviso, avisar por correo a MiniMax y, por encima de 20 millones de USD de ingresos anuales, autorización escrita. Desaconsejado.

**Diferencias entre DeepSeek V4-Flash, GLM-5.3-Flash y MiMo-V2.6-Flash:** los tres son MIT, con 1M de contexto y caben en 4x96 GB. DeepSeek tiene el mejor dato de SWE-bench publicado y menos parámetros activos (más rápido); GLM-5.3-Flash tiene mejor soporte en llama.cpp y una caché KV más pequeña (más sesiones a la vez); MiMo es el más multimodal. **Elegir con una prueba propia** sobre 20 tareas reales.

### 5.9 Modelos de frontera abiertos (fuera de alcance local)

| Modelo | Por qué destaca | Por qué no se propone en local |
|---|---|---|
| Kimi K3.1 Pro (Moonshot, noviembre de 2026) | El abierto más cercano a Claude Opus 5.5; Terminal-Bench 4.1 68,2 % | 1,56 TB; un nodo de 8 GPU B300; licencia con condiciones por encima de 20 M USD |
| GLM-5.3 (Z.ai, agosto de 2026) | Índice 32; Terminal-Bench 4.1 40,9 % | 756 GB en FP8; 8 H200 |
| DeepSeek V4.1-Flash (septiembre-octubre de 2026) | Índice 32; muy barato por tarea alojado | ~510 GB; 4 H200 como mínimo |
| Tencent Hy4 (770B-A49B) | Índice 35; el mejor abierto en FrontierCode-AA (31,2 %) | 786 GB en FP8; licencia propia |
| Mistral Large 4 (~1T-A49B, octubre de 2026) | Base de la herramienta Vibe de Mistral | ~550 GB a 4 bits; licencia con restricciones para servicios de modelos |

Varios de ellos (Kimi K3.1 Pro, GLM 5.3, DeepSeek V4.1 Flash) **están disponibles en Foundry**, así que se pueden usar sin comprar nada.

### 5.10 Modelos auxiliares: búsqueda semántica

Si DevFactory acaba buscando en la documentación o en el código (RAG), harán falta modelos de *embeddings*, que son pequeños y van en la misma GPU o en CPU:

| Modelo | Licencia | Tamaño | Comentario |
|---|---|---|---|
| Qwen3-Embedding (0,6B / 4B / 8B) | Apache 2.0 | 1-16 GB | Multilingüe, buen rendimiento en código |
| BGE-M3 | MIT | ~2 GB | Multilingüe, muy usado, funciona en CPU |
| nomic-embed-text | Apache 2.0 | <1 GB | Disponible directamente en Ollama |

### 5.11 Modelos parecidos: en qué se diferencian

**Para 24-32 GB (nivel 1):**

| | Qwen3.8-27B | Devstral Small 2 | Qwen3-Coder-30B-A3B | Gemma 4 31B | gpt-oss-20b |
|---|---|---|---|---|---|
| Arquitectura | Denso | Denso | MoE (3,3B activos) | Denso | MoE (3,6B activos) |
| Velocidad | Media | Media-baja | Alta | Media | Muy alta |
| Agentes de código | Buena | **La mejor** (68 % SWE-V) | Correcta | Correcta | Correcta |
| Razonamiento | **Alto** (piensa antes) | Medio | Medio | Medio | Ajustable |
| Contexto útil en 32 GB | **El más largo** (caché pequeña) | Corto (caché grande) | Medio | Medio | Medio |
| Imágenes | Sí | No | No | Sí | No |
| Elegir si... | Se quiere un solo modelo para todo | Lo principal es programar con agentes | Importa la velocidad | Importa el multilingüe | Hay 16-24 GB o se quiere el más rápido |

**Para 96 GB (nivel 3):**

| | Qwen3-Coder-Next | gpt-oss-120b | Nemotron 3 Super | Devstral 2 |
|---|---|---|---|---|
| Arquitectura | MoE, 3B activos | MoE, 5,1B activos | Híbrido Mamba MoE, 12B activos | Denso 123B |
| Memoria | 52 GB (Q4) | 65 GB (MXFP4) | ~60 GB (NVFP4) | 62-75 GB |
| SWE-bench V. | **70,6** | ~62 | 60,5 | 72,2 |
| Contexto | 256K | 128K | **1M** | 256K |
| Velocidad | **Muy alta** | **Muy alta** | Alta | Baja (~20 tokens/s) |
| Usuarios a la vez en 96 GB | **Muchos** (caché mínima) | Varios | Varios | Uno o dos |
| Licencia | Apache 2.0 | Apache 2.0 | NVIDIA (propia) | MIT modificada con límite de ingresos |
| Elegir si... | **Opción por defecto para código** | Más razonamiento general, documentación, o probar antes en Foundry | Contextos muy largos (repositorios enteros) | La empresa está por debajo del umbral y prima la calidad sobre la velocidad |

## 6. Licencias: qué significa "gratuito"

"Pesos abiertos" no siempre es "libre". Antes de instalar un modelo en la empresa, **alguien debe leer su licencia** en la ficha de Hugging Face. Esto no es asesoramiento jurídico.

| Tipo | Modelos | Uso comercial | Condiciones |
|---|---|---|---|
| **Apache 2.0** | Qwen3.8, Qwen3-Coder(-Next), Qwen4-35B, Devstral Small 2, Gemma 4, Mistral Small 4, Inkling 2, Nanbeige, Granite, Muse Glimmer | Libre | Conservar avisos de licencia. gpt-oss añade una política de uso aceptable |
| **MIT** | DeepSeek V4 / V4.1, GLM-5.3-Flash, GLM-5.2, MiMo-V2.6 | Libre | Conservar el aviso de copyright |
| **MIT modificada con umbral** | Devstral 2, Mistral Medium 3.5 | Libre por debajo de 20 M USD de ingresos mensuales | Por encima, licencia comercial |
| **MIT con condiciones** | Kimi K3.1 Pro, GLM-5.3 | Libre para uso interno | Condiciones para quien venda el modelo como servicio o tenga productos muy grandes |
| **Licencias propias permisivas** | Nemotron (NVIDIA Open Model License, OpenMDW) | Permitido | Revisar cláusulas de atribución y uso |
| **Licencias restrictivas** | MiniMax M3 / M3.1 (base no comercial), Muse Spark Open (usos prohibidos, atribución), LFM Open License (excluye empresas de más de 10 M USD anuales), Codestral (no producción) | Limitado o prohibido | **Evitar** salvo acuerdo |

**Recomendación:** quedarse en **Apache 2.0 y MIT**. Todas las propuestas finales cumplen esa regla.

## 7. Software para servir los modelos

### 7.1 Comparativa de motores de inferencia

| Motor | Para qué es | Varios usuarios | Hardware | Pros | Contras |
|---|---|---|---|---|---|
| **Ollama** | Arrancar en minutos | Básico (`OLLAMA_NUM_PARALLEL`) | NVIDIA, AMD, Apple, CPU | Instalación trivial; descarga de modelos con un comando; DevFactory ya lo soporta | Contexto por defecto pequeño; rinde poco con muchas peticiones; algunos modelos nuevos tardan en llegar |
| **llama.cpp** (`llama-server`) | Control fino en un equipo | Moderado | Todo, incluidos Vulkan y ROCm | El que antes soporta modelos nuevos; reparte entre GPU y CPU; caché KV en 8 bits | Muchos parámetros; menos rendimiento total que vLLM |
| **vLLM** | Servicio compartido en producción | **Excelente** (agrupación continua, PagedAttention) | NVIDIA y AMD de centro de datos | El estándar para servir a un equipo; paralelismo entre GPU; recetas oficiales de los fabricantes | Reserva casi toda la memoria de la GPU; configuración exigente; cada modelo necesita su analizador de herramientas |
| **SGLang** | Como vLLM, fuerte en agentes | **Excelente** (reutiliza prefijos comunes) | NVIDIA, AMD | Muy eficiente cuando muchas peticiones comparten las mismas instrucciones (caso DevFactory) | Comunidad algo menor; cambia rápido |
| **LM Studio** | Escritorio con interfaz | Básico | NVIDIA, AMD, Apple | Interfaz gráfica; modo servidor sin ventana | Pensado para un puesto; revisar condiciones de uso en empresa |

**Formatos y API.** Ollama, llama.cpp y LM Studio usan ficheros GGUF (LM Studio también MLX en Mac) y ofrecen API compatibles con OpenAI y con Anthropic. vLLM y SGLang cargan los pesos originales (safetensors) y los formatos de GPU FP8, NVFP4, MXFP4, AWQ y GPTQ, con API compatible con OpenAI.

### 7.2 Ollama frente a vLLM: la decisión que importa

| | Ollama | vLLM |
|---|---|---|
| Tiempo de instalación | Minutos | Una tarde |
| Cambiar de modelo | Un comando; carga y descarga sola | Reiniciar el servicio con otros parámetros |
| Una persona | Igual de bien | Igual de bien |
| 5-15 personas a la vez | Se degrada: cada petición paralela multiplica la memoria y no se agrupan bien | Diseñado para esto: varias veces más tokens por segundo en total |
| Formatos | Cuantizaciones GGUF (4-8 bits) | FP8 y NVFP4 nativos de las GPU Blackwell (más calidad a igual memoria) |
| Recomendación | **TOP 2** y pruebas | **TOP 1 y TOP 3** |

Ambos ofrecen una API compatible con OpenAI, así que DevFactory puede cambiar de uno a otro tocando solo la dirección del servidor.

### 7.3 Piezas alrededor

- **Pasarela (LiteLLM o similar):** un único punto de entrada que reparte entre el modelo local y Foundry, lleva la cuenta de tokens por usuario y aplica límites. Útil para el modo mixto.
- **Interfaz de chat (Open WebUI):** si además se quiere que la gente pregunte al modelo desde el navegador.
- **Monitorización:** vLLM publica métricas para Prometheus y Grafana (tokens por segundo, cola, uso de memoria). `nvidia-smi` para temperatura y consumo.

### 7.4 Encaje con DevFactory

DevFactory ya admite un proveedor local por Ollama (`server.modelo-local.env`) y el proveedor `foundry`. Para vLLM basta apuntar el proveedor compatible con OpenAI a `http://localhost:8000/v1`. Ajustes obligatorios:

```
# Ollama
OLLAMA_CONTEXT_LENGTH=65536      # 96 GB; 32768 con 24-32 GB
OLLAMA_KV_CACHE_TYPE=q8_0        # la caché ocupa la mitad
OLLAMA_NUM_PARALLEL=2            # subir con cuidado: multiplica la memoria

# vLLM (ejemplo para Qwen3-Coder-Next en una RTX PRO 6000)
vllm serve Qwen/Qwen3-Coder-Next-FP8 --max-model-len 131072 --kv-cache-dtype fp8 \
  --enable-auto-tool-choice --tool-call-parser qwen3_coder --gpu-memory-utilization 0.92
```

El nombre exacto del repositorio del modelo y de su versión FP8 se comprueba en Hugging Face antes de instalar.

## 8. Opciones completas: hardware, modelo y software

Cada opción combina un hardware, uno o varios modelos y un motor. Las capacidades son estimaciones con supuestos prudentes (sección 9.5).

### Opción A: servidor existente sin GPU

- **Modelo:** gpt-oss-20b o Qwen3-Coder-30B-A3B con llama.cpp.
- **Coste:** 0 €. **Capacidad:** una tarea cada varias decenas de minutos.
- **Pros:** sin compra; valida instalación y flujo. **Contras:** inservible para uso diario.

### Opción B: mini PC de 128 GB (DGX Spark o Ryzen AI Max+ 395)

- **Modelo:** gpt-oss-120b (principal), Qwen3-Coder-Next como alternativa; Ollama o llama.cpp.
- **Coste:** 3.000-5.000 €; unos 230 USD al mes con amortización, luz y mantenimiento. **Capacidad:** ~500 tareas al mes, 1-2 personas.
- **Pros:** el modelo de 120B por muy poco dinero; consumo mínimo. **Contras:** lento con contexto largo; no es hardware de servidor; no escala.

### Opción C: una RTX 5090 de 32 GB (TOP 2)

- **Modelo:** Qwen3.8-27B (general) y Devstral Small 2 (código), gpt-oss-20b para tareas rápidas; Ollama.
- **Coste:** ~12.000 € el equipo; unos 610 USD al mes. **Capacidad:** ~3.300 tareas al mes con modelos de 30B; cómodo para 1-3 personas.
- **Pros:** rápido; económico; sencillo. **Contras:** modelos de 30B (calidad media); licencia GeForce; poco margen para crecer.

### Opción D: una RTX PRO 6000 de 96 GB (TOP 1)

- **Modelo:** Qwen3-Coder-Next (principal) en vLLM; gpt-oss-120b como segundo modelo (en lugar del primero, o en Foundry); Qwen3.8-27B para tareas rápidas si queda memoria.
- **Coste:** ~22.500 €; unos 1.015 USD al mes. **Capacidad:** ~4.100 tareas al mes; 5-15 personas.
- **Pros:** los mejores modelos para una GPU; rápido; muchas sesiones a la vez; crece a dos GPU. **Contras:** inversión media-alta; calidad aún por debajo de Sonnet 5.5.

### Opción E: dos RTX PRO 6000 (192 GB)

- **Modelo:** Qwen3-Coder-Next y gpt-oss-120b cargados a la vez (uno por GPU), o un solo modelo con el doble de usuarios.
- **Coste:** ~41.000 €; unos 1.700 USD al mes. **Capacidad:** ~8.000 tareas al mes.
- **Pros:** dos especialistas sin esperas; redundancia (si una GPU falla, sigue la otra). **Contras:** no da acceso a modelos mejores que la opción D; solo más capacidad.

### Opción F: cuatro RTX PRO 6000 Max-Q (384 GB) (TOP 3)

- **Modelo:** GLM-5.3-Flash, DeepSeek V4-Flash o MiMo-V2.6-Flash (MIT) en vLLM con paralelismo de 4.
- **Coste:** ~80.000 €; unos 3.040 USD al mes. **Capacidad:** ~5.000 tareas al mes con un modelo grande.
- **Pros:** la mejor calidad posible sin centro de datos; 1M de contexto. **Contras:** inversión alta; sala técnica; más administración.

### Opción G: alquiler de GPU por horas

- **Modelo:** cualquiera, incluidos los de nivel 5.
- **Coste:** por hora; sin inversión. **Pros:** ideal para **probar** modelos antes de comprar. **Contras:** el código sale a otro proveedor (mismo problema que Foundry, con menos garantías contractuales); a jornada completa se encarece.

### Opción H: mixta (local + Foundry)

- **Cómo:** tareas rutinarias (tests, documentación, traducciones) al modelo local; tareas difíciles o que fallan dos veces, a Claude Sonnet 5.5 u Opus 5.5 en Foundry. Requiere una pequeña ampliación en `src/devfactory/llm.py` (hoy el proveedor es uno por servidor) o una pasarela.
- **Pros:** coste bajo y calidad alta cuando hace falta. **Contras:** parte del código sigue saliendo; dos sistemas que mantener.

### Resumen de opciones

| Opción | Inversión | USD/mes total | Tareas/mes (capacidad) | Personas | Calidad relativa | El código sale |
|---|---|---|---|---|---|---|
| A. Sin GPU | 0 € | ~100 (administración) | <100 | Pruebas | Baja | No |
| B. Mini PC 128 GB | 3-5 k€ | ~230 | ~500 | 1-2 | Media-alta, lenta | No |
| C. RTX 5090 (TOP 2) | ~12 k€ | ~610 | ~3.300 | 1-3 | Media | No |
| D. RTX PRO 6000 (TOP 1) | ~22,5 k€ | ~1.015 | ~4.100 | 5-15 | Media-alta | No |
| E. 2x RTX PRO 6000 | ~41 k€ | ~1.700 | ~8.000 | 15-30 | Media-alta | No |
| F. 4x RTX PRO 6000 (TOP 3) | ~80 k€ | ~3.040 | ~5.000 | 15-30 | Alta | No |
| G. Alquiler | 0 € | Por horas | Ilimitada | Cualquiera | Cualquiera | Sí, al proveedor de GPU |
| H. Mixta | Como C o D | C o D + Foundry | Ilimitada | Cualquiera | Alta | En parte |
| Referencia: solo Foundry | 0 € | Por uso | Ilimitada | Cualquiera | Muy alta (Opus/Sonnet) | Sí, a Foundry |

## 9. Coste por token: Palantir Foundry frente a servidor propio

### 9.1 Cómo cobra Foundry

Foundry no cobra en dólares por token, sino en **compute-seconds**. La documentación oficial de Palantir (*Compute usage with AIP*) fija, para cada modelo, cuántos compute-seconds cuestan **10.000 tokens de entrada** y **10.000 de salida**:

```
compute-seconds = tokens × tarifa ÷ 10.000
```

Detalles que cambian la factura:

- **Tres regiones de tarifa:** Norteamérica, UE / Reino Unido, y Sudamérica / Asia-Pacífico / Oriente Medio. Las cifras en compute-seconds de la UE son algo menores que las de Norteamérica (Sonnet 5.5: 30,8 frente a 36,4 por 10.000 de entrada); el valor de cada compute-second también puede variar según el contrato.
- **Tramos por tamaño:** varios modelos cuestan el doble por encima de un umbral de contexto (por ejemplo, Claude 5.5 Haiku por encima de 100.000 tokens, GPT-5.x por encima de 272.000).
- **Recargo regional desde el 1 de noviembre de 2026:** si la inscripción de Foundry obliga a que la inferencia se haga en una región concreta (por ejemplo, la UE), los modelos de Anthropic, OpenAI y Google cuestan **1,1 veces**, y los modelos abiertos servidos por Fireworks **1,5 veces**.
- **Sin descuentos publicados** por caché de prompts ni por lotes.
- **Las tarifas son las condiciones por defecto** de inscripciones alojadas en AWS; **no se aplican a todos los clientes**. Quien tenga contrato debe confirmar las suyas con su representante de Palantir.
- El consumo se puede exportar desde Control Panel como el conjunto de datos *AIP Token Usage* (en compute-seconds y en moneda).

### 9.2 De compute-seconds a dólares

**Palantir no publica cuánto vale un compute-second**: depende del contrato. Para poder comparar hay que deducir un valor. Si se compara la tarifa de Claude 5.5 Sonnet en Foundry con su precio de lista en Anthropic:

| | Entrada (por millón) | Salida (por millón) |
|---|---|---|
| Foundry, Norteamérica | 36,4 × 100 = 3.640 compute-seconds | 181,8 × 100 = 18.180 compute-seconds |
| Anthropic, precio de lista | 2 USD | 10 USD |
| Valor implícito | 2 ÷ 3.640 = **0,00055 USD** | 10 ÷ 18.180 = **0,00055 USD** |

La misma relación sale con Opus 5.5 y Haiku 5.5. Es decir, **con 0,00055 USD por compute-second las tarifas de Foundry equivalen al precio de lista de cada fabricante**. Este informe usa ese valor. **Si el contrato de la empresa tiene otro precio por compute-second, todas las cifras de Foundry se escalan en proporción** (por ejemplo, con un descuento del 20 %, multiplicar por 0,8).

### 9.3 Precio por millón de tokens en Foundry

Tarifas de Norteamérica, a 0,00055 USD por compute-second, sin recargo regional:

| Modelo en Foundry | Compute-s por 10K entrada / salida | USD por millón de entrada | USD por millón de salida | Tipo |
|---|---|---|---|---|
| Claude 5.5 Opus | 72,7 / 363,6 | 4,00 | 20,00 | Comercial |
| Kimi K3.1 Pro (alta velocidad) | 50,2 / 250,9 | 2,76 | 13,80 | Abierto (alojado) |
| Claude 5.5 Sonnet | 36,4 / 181,8 | 2,00 | 10,00 | Comercial |
| GPT-6.1 Sol | 32,7 / 163,6 | 1,80 | 9,00 | Comercial |
| GLM 5.3 | 25,5 / 80,0 | 1,40 | 4,40 | Abierto (alojado) |
| DeepSeek V4.1 Flash | 8,2 / 32,7 | 0,45 | 1,80 | Abierto (alojado) |
| Qwen3 235B A22B | 3,4 / 13,3 | 0,19 | 0,73 | Abierto (alojado) |
| GPT-OSS-120B | 2,5 / 9,8 | 0,14 | 0,54 | Abierto (alojado) |
| Claude 5.5 Haiku (hasta 100K) | 1,8 / 9,1 | 0,10 | 0,50 | Comercial |
| GPT-6 Luna | 1,6 / 8,2 | 0,09 | 0,45 | Comercial |
| GPT-OSS-20B | 1,1 / 4,9 | 0,06 | 0,27 | Abierto (alojado) |

Dato llamativo: **Foundry ya sirve los mismos modelos abiertos que pondríamos en local** (gpt-oss-120b, familia Qwen3, DeepSeek), y a precios muy bajos.

### 9.4 Coste de una tarea DevFactory en Foundry

Tarea tipo (de `docs/servidor-local/02-modelos-y-costes.md`): analista, programador, testers, una ronda de corrección, documentación y traducciones. **85.000 tokens de entrada y 48.000 de salida.**

| Modelo | Compute-seconds por tarea | USD por tarea | Con recargo regional 1,1x | 1.000 tareas al mes |
|---|---|---|---|---|
| Claude 5.5 Opus | 2.363 | 1,30 | 1,43 | 1.300 USD |
| Kimi K3.1 Pro | 1.631 | 0,90 | 0,99 | 897 USD |
| Claude 5.5 Sonnet | 1.182 | **0,65** | 0,72 | 650 USD |
| GPT-6.1 Sol | 1.063 | 0,58 | 0,64 | 585 USD |
| GLM 5.3 | 601 | 0,33 | 0,36 | 330 USD |
| DeepSeek V4.1 Flash | 227 | 0,12 | 0,14 (0,19 si 1,5x) | 125 USD |
| Qwen3 235B A22B | 93 | 0,05 | 0,06 (0,08 si 1,5x) | 51 USD |
| GPT-OSS-120B | 68 | **0,04** | 0,04 (0,06 si 1,5x) | 38 USD |
| Claude 5.5 Haiku | 59 | 0,03 | 0,04 | 32 USD |

La configuración actual de DevFactory (Sonnet para analista, programador y testers; Haiku para documentación y traducciones) queda en torno a **0,40 USD por tarea**.

### 9.5 Coste de un servidor propio

Supuestos (todos ajustables en `costes.py`):

- Amortización del hardware en **36 meses**, sin valor residual.
- Electricidad a **0,22 €/kWh** (el precio regulado en España rondó 0,21-0,25 €/kWh en diciembre de 2026); uso con carga 10 horas por día laborable y en reposo el resto.
- Administración: de 2 a 6 horas al mes a **50 €/hora** (actualizaciones, copias, incidencias, probar modelos nuevos).
- Cambio supuesto: **1 € = 1,15 USD**.
- Capacidad: tokens de salida por segundo sumando peticiones simultáneas (estimación prudente) × 220 horas de uso al mes × 50 % de eficiencia (colas, lectura de la entrada, reintentos), dividido entre 48.000 tokens de salida por tarea.

| Servidor | Inversión | Amortización / mes | Electricidad / mes | Administración / mes | **Total / mes** | Capacidad (tareas/mes) |
|---|---|---|---|---|---|---|
| Mini PC 128 GB | 3.200 € | 89 € | 10 € (48 kWh) | 100 € | **199 € = 229 USD** | ~500 |
| 1x RTX 5090 32 GB | 12.000 € | 333 € | 47 € (215 kWh) | 150 € | **531 € = 610 USD** | ~3.300 |
| 1x RTX PRO 6000 96 GB | 22.500 € | 625 € | 58 € (264 kWh) | 200 € | **883 € = 1.015 USD** | ~4.100 |
| 2x RTX PRO 6000 | 41.000 € | 1.139 € | 95 € (431 kWh) | 250 € | **1.484 € = 1.706 USD** | ~8.250 |
| 4x RTX PRO 6000 Max-Q | 80.000 € | 2.222 € | 121 € (549 kWh) | 300 € | **2.643 € = 3.039 USD** | ~5.000 (modelo grande) |

**La electricidad es lo de menos** (5-7 % del total). Lo que pesa es la amortización y las horas de administración.

### 9.6 Coste por token del servidor propio según el uso

Un servidor propio tiene **coste fijo**: cuanto más se usa, más barato sale cada token. Coste por tarea y por millón de tokens (mezcla de entrada y salida de una tarea DevFactory):

| Tareas al mes | Mini PC | RTX 5090 | RTX PRO 6000 | 2x PRO 6000 | 4x PRO 6000 |
|---|---|---|---|---|---|
| 200 | 1,15 USD (8,6 $/M) | 3,05 (22,9 $/M) | 5,08 (38,2 $/M) | 8,53 (64,2 $/M) | 15,20 (114 $/M) |
| 500 | 0,46 (3,5 $/M) | 1,22 (9,2 $/M) | 2,03 (15,3 $/M) | 3,41 (25,7 $/M) | 6,08 (45,7 $/M) |
| 1.000 | No llega (máx. ~500) | 0,61 (4,6 $/M) | 1,02 (7,6 $/M) | 1,71 (12,8 $/M) | 3,04 (22,9 $/M) |
| 2.000 | No llega | 0,31 (2,3 $/M) | 0,51 (3,8 $/M) | 0,85 (6,4 $/M) | 1,52 (11,4 $/M) |
| 5.000 | No llega | No llega | No llega | 0,34 (2,6 $/M) | 0,61 (4,6 $/M) |

Comparación con Foundry por millón de tokens con la misma mezcla: Opus 5.5 9,8 $/M; Sonnet 5.5 4,9 $/M; gpt-oss-120b 0,28 $/M.

**Referencia de volumen:** 15 personas que lanzan 3 tareas al día durante 22 días hacen unas **1.000 tareas al mes**.

### 9.7 Punto de equilibrio

![Coste mensual frente a número de tareas](img/fig3-equilibrio-es.png)

El punto de equilibrio es el número de tareas al mes a partir del cual el servidor propio sale más barato que Foundry:

| Servidor propio | Frente a Opus 5.5 | Frente a Sonnet 5.5 | Frente a GPT-6.1 Sol | Frente a gpt-oss-120b en Foundry | Capacidad del servidor |
|---|---|---|---|---|---|
| Mini PC 128 GB | 176 | 353 | 392 | 6.104 | ~500 |
| 1x RTX 5090 | 470 | 939 | 1.044 | 16.248 | ~3.300 |
| 1x RTX PRO 6000 | 781 | **1.562** | 1.736 | 27.035 | ~4.100 |
| 2x RTX PRO 6000 | 1.313 | 2.625 | 2.918 | 45.430 | ~8.250 |
| 4x RTX PRO 6000 | 2.338 | 4.675 | 5.198 | 80.924 | ~5.000 |

Con el recargo regional de 1,1x en Foundry, los puntos de equilibrio frente a Opus, Sonnet y GPT bajan un 9 % (por ejemplo, 1.420 tareas en lugar de 1.562 para la RTX PRO 6000 frente a Sonnet).

**Cómo leer esta tabla:**

1. **Frente al mismo modelo abierto alojado en Foundry, el servidor propio no gana nunca**: el punto de equilibrio (6.000 a 81.000 tareas) supera la capacidad del propio servidor. Foundry compra GPU a escala y las comparte entre muchos clientes.
2. **Frente a Claude Sonnet 5.5, el servidor de 96 GB gana a partir de unas 1.560 tareas al mes**, pero **la comparación no es justa en calidad**: Qwen3-Coder-Next o gpt-oss-120b no rinden como Sonnet 5.5. Para que la cuenta salga hay que aceptar un modelo algo peor en tareas difíciles.
3. **Frente a Opus 5.5, el equilibrio llega antes (unas 780 tareas)**, con la misma salvedad de calidad, aún mayor.
4. **Los servidores pequeños se amortizan antes**, pero también ofrecen menos calidad. El mini PC empata con Sonnet a las 350 tareas pero no puede hacer más de unas 500.

### 9.8 Comparación a 1.000 tareas al mes

![Coste por tarea con 1.000 tareas al mes](img/fig4-coste-tarea-es.png)

Con 1.000 tareas al mes (un equipo de unas 15 personas), el servidor de 96 GB sale a ~1,02 USD por tarea, por encima de Sonnet 5.5 en Foundry (0,65) y muy por encima de gpt-oss-120b en Foundry (0,04). El mini PC aparece barato, pero **no llega** a ese volumen (unas 500 tareas al mes como máximo).

### 9.9 Lo que no sale en la cuenta

**A favor del servidor propio:**

- **El código no sale de la empresa.** Es el motivo de fondo. Ni Foundry ni nadie ve el código fuente, los registros o los datos de prueba.
- **Coste fijo y previsible:** no hay sorpresas por un agente que entra en bucle ni por cambios de tarifa (como el recargo regional de noviembre de 2026).
- **Sin límites de peticiones** ni dependencia de la conexión a Internet.
- **El hardware sirve para más:** búsqueda semántica, pruebas de modelos, ajuste fino, otros equipos. Y se puede revender (las GPU profesionales conservan parte de su valor).

**A favor de Foundry:**

- **Calidad muy superior** disponible al momento (Opus 5.5, Sonnet 5.5, GPT-6.1 Sol) y acceso a modelos abiertos que no caben en local (Kimi K3.1 Pro, GLM 5.3).
- **Cero administración** y cero riesgo de hardware obsoleto: cuando sale un modelo mejor, se cambia un identificador.
- **Gobierno ya resuelto:** permisos, auditoría y contrato con el proveedor ya existen en la empresa.
- **Escala elástica:** igual cuesta una tarea al mes que diez mil, sin colas.
- **Coste de oportunidad:** las horas que se dedican a mantener un servidor de GPU no se dedican a mejorar DevFactory.

**Riesgos del servidor propio no incluidos en la cuenta:** que se infrautilice (el mayor riesgo: con 200 tareas al mes, cada tarea cuesta 5 USD en la RTX PRO 6000); que el precio de las GPU siga cambiando; que el modelo elegido quede superado en seis meses (el hardware sí se aprovecha con el siguiente modelo).

### 9.10 Conclusión del análisis de costes

- **Si el código puede ir a Foundry, Foundry es más barato** a cualquier volumen realista, sobre todo usando allí los modelos abiertos (0,04-0,12 USD por tarea) para las tareas sencillas y Sonnet 5.5 para las difíciles.
- **El servidor propio se justifica por soberanía del código, no por precio.** Si se compra, que sea con un volumen de uso que lo amortice (más de 1.000-1.500 tareas al mes para el de 96 GB) y aceptando una calidad algo menor que la de Sonnet 5.5.
- **La combinación más eficiente** es mixta: local para lo rutinario y confidencial, Foundry para lo difícil.

## 10. Cómo elegir y probar antes de comprar

![Cómo elegir](img/fig5-decision-es.png)

### 10.1 Plan de prueba en dos semanas (sin comprar nada)

1. **Elegir 20 tareas reales** del último mes (tests, documentación, una corrección, una funcionalidad pequeña) y escribir qué se consideraría un buen resultado.
2. **Probar los modelos abiertos en Foundry**: gpt-oss-120b y Qwen3 235B están allí con el mismo comportamiento que tendrían en local. Ejecutar las 20 tareas con DevFactory (proveedor `foundry`) y medir cuántas se aceptan sin cambios, con cambios menores o se descartan.
3. **Repetir con Claude Sonnet 5.5** como referencia.
4. **Si hace falta probar Qwen3-Coder-Next, Devstral Small 2 o Qwen3.8-27B** (no disponibles en Foundry), alquilar una GPU de 96 GB por horas un par de días, o usar un PC con una GPU de 24-32 GB para los pequeños. Usar código de prueba, no código sensible.
5. **Decidir con números**: si el modelo abierto acepta al menos un 70-80 % de lo que acepta Sonnet 5.5, el servidor local tiene sentido; si no, la diferencia de calidad pesará más que el ahorro.

### 10.2 Lista de comprobación para pedir el servidor

- Memoria de GPU según la propuesta elegida (32, 96 o 384 GB), versión Max-Q o Server Edition si va en rack o lleva varias GPU.
- RAM igual o mayor que la memoria de GPU, ECC si es posible.
- 2 TB NVMe para modelos (4 TB en el TOP 3) y disco o NAS de copias.
- Fuente y SAI dimensionados para el consumo máximo, con margen para una GPU más.
- Ranuras PCIe 5.0 x16 libres para crecer; chasis con flujo de aire adecuado.
- Red de 10 GbE y acceso de salida a Hugging Face y a los registros de contenedores para descargar modelos (o un procedimiento para traerlos).
- Gestión remota (IPMI) y ubicación en sala con refrigeración (TOP 1 y TOP 3).
- Ubuntu Server LTS con controlador NVIDIA, CUDA y NVIDIA Container Toolkit.
- Confirmación escrita de seguridad y legal sobre la licencia del modelo elegido.
- Presupuesto de horas de administración (2-6 horas al mes).

## 11. Conclusión: las tres mejores propuestas

Las tres propuestas usan modelos con licencia Apache 2.0 o MIT, una API compatible con DevFactory y hardware que se puede pedir hoy. Cada una responde a un objetivo distinto.

### TOP 1: el mejor equilibrio para un equipo (recomendada)

**Para quién:** un equipo de 5 a 15 personas que quiere un servicio compartido, con el código dentro de la empresa y una calidad suficiente para tests, documentación, revisión y funcionalidades acotadas.

| Aspecto | Detalle |
|---|---|
| **Hardware** | 1x NVIDIA RTX PRO 6000 Blackwell 96 GB (Max-Q o Server Edition si va en rack), CPU de 16-24 núcleos (Threadripper, EPYC o Xeon W), 128 GB de RAM ECC, 2 TB NVMe + 4 TB de copias, fuente de 1.600 W preparada para una segunda GPU, 10 GbE, IPMI |
| **Software** | Ubuntu Server LTS, Docker, **vLLM** (o SGLang) |
| **Modelo principal** | **Qwen3-Coder-Next** (Apache 2.0; 80B-A3B; 256K; 70,6 % SWE-bench V.) |
| **Modelos secundarios** | gpt-oss-120b (Apache 2.0) para documentación y razonamiento general, cargado cuando se necesite o usado desde Foundry; Qwen3.8-27B para tareas rápidas si queda memoria |
| **Inversión** | ~22.500 € (pedir presupuesto) |
| **Coste mensual total** | ~1.015 USD (883 €) con amortización, luz y administración |
| **Capacidad** | ~4.100 tareas al mes; varias sesiones de 128K a la vez |
| **Se amortiza frente a Sonnet 5.5** | A partir de ~1.560 tareas al mes (calidad menor) |

**Por qué gana:** es el escalón donde están los mejores modelos que caben en una sola GPU; la arquitectura MoE con 3B activos da velocidad de sobra para varias personas; la caché KV mínima de Qwen3-Coder-Next permite contextos largos; y deja camino de crecimiento (segunda GPU) sin rehacer nada.

**Riesgos:** precio de la GPU; calidad inferior a Sonnet 5.5 en tareas largas (mitigar con el modo mixto: las tareas que fallan dos veces pasan a Foundry).

### TOP 2: la mínima inversión para empezar

**Para quién:** un piloto, una o tres personas, o un presupuesto que no llega a la GPU de 96 GB.

| Aspecto | Detalle |
|---|---|
| **Hardware** | 1x RTX 5090 32 GB en una estación de trabajo (CPU de 8-16 núcleos, 64 GB de RAM, 1 TB NVMe, fuente de 1.000 W) |
| **Software** | Ubuntu, **Ollama** (ya soportado por DevFactory) |
| **Modelos** | **Qwen3.8-27B** (general, multimodal, razona) y **Devstral Small 2** (agentes de código, 68 % SWE-bench V.); gpt-oss-20b para respuestas rápidas. Todos Apache 2.0 |
| **Inversión** | ~12.000 € |
| **Coste mensual total** | ~610 USD |
| **Capacidad** | ~3.300 tareas al mes con modelos de 30B; cómodo para 1-3 personas |

**Variante dentro del TOP 2: mini PC de 128 GB** (DGX Spark preferido por CUDA; Ryzen AI Max+ 395 si se busca el precio más bajo). Cuesta 3.000-5.000 € y ejecuta **gpt-oss-120b**, un modelo mejor que los de 30B, pero mucho más lento leyendo contexto largo y limitado a unas 500 tareas al mes. **Diferencia clave:** la RTX 5090 es rápida con modelos medianos; el mini PC es lento con modelos más grandes. Para agentes que leen mucho código, la RTX 5090; para una persona que prioriza la calidad y no le importa esperar, el mini PC.

**Por qué entra en el top:** permite validar DevFactory en local con poco riesgo; si funciona, el paso al TOP 1 reutiliza todo excepto la GPU.

**Riesgos:** la licencia del controlador GeForce en entornos de servidor; calidad media; poco margen para crecer.

### TOP 3: la máxima calidad local y muchos usuarios

**Para quién:** más de 15-20 personas, o una organización en la que el código **nunca** puede salir y que quiere la mejor calidad posible sin un centro de datos.

| Aspecto | Detalle |
|---|---|
| **Hardware** | 4x RTX PRO 6000 Blackwell Max-Q (384 GB en total) en un servidor de 4U con AMD EPYC (128 líneas PCIe), 512 GB de RAM ECC, 4 TB NVMe, fuentes redundantes de 2.000 W, 10-25 GbE, IPMI, sala técnica |
| **Software** | Ubuntu Server LTS, **vLLM** con paralelismo de tensores en 4 GPU |
| **Modelo** | **GLM-5.3-Flash** (MIT; 320B-A18B; 1M de contexto) o **DeepSeek V4-Flash** (MIT; 284B-A13B; 79 % SWE-bench V. en la versión preliminar). MiMo-V2.6-Flash (MIT) como tercera opción. Elegir con la prueba de la sección 10.1 |
| **Inversión** | ~80.000 € |
| **Coste mensual total** | ~3.040 USD |
| **Capacidad** | ~5.000 tareas al mes con el modelo grande; o cuatro modelos medianos a la vez |

**Por qué entra en el top:** es el máximo de calidad abierta alcanzable con hardware de estación de trabajo; los modelos son de la generación 2026 con licencia MIT y 1M de contexto.

**Riesgos:** inversión que solo se justifica con mucho uso (punto de equilibrio frente a Sonnet 5.5: unas 4.700 tareas al mes); necesita sala técnica, administración experta y una línea eléctrica preparada.

### Y si lo que se busca es solo el menor coste

No comprar nada: **usar los modelos abiertos que ya ofrece Foundry** (gpt-oss-120b a 0,04 USD por tarea, Qwen3 235B a 0,05, DeepSeek V4.1 Flash a 0,12) para lo rutinario, y Claude Sonnet 5.5 para lo difícil. Es la opción más barata a cualquier volumen realista, siempre que el código pueda ir a Foundry.

### Tabla final

| Objetivo | Propuesta | Inversión | USD/mes | Personas | Calidad | Código dentro |
|---|---|---|---|---|---|---|
| Equilibrio para un equipo | **TOP 1:** RTX PRO 6000 + Qwen3-Coder-Next | ~22,5 k€ | ~1.015 | 5-15 | Media-alta | Sí |
| Empezar con poco | **TOP 2:** RTX 5090 + Qwen3.8-27B / Devstral Small 2 | ~12 k€ | ~610 | 1-3 | Media | Sí |
| Máxima calidad local | **TOP 3:** 4x RTX PRO 6000 + GLM-5.3-Flash / DeepSeek V4-Flash | ~80 k€ | ~3.040 | 15-30 | Alta | Sí |
| Menor coste | Modelos abiertos en Foundry | 0 € | 40-120 por 1.000 tareas | Cualquiera | Media-alta | No |

**Recomendación final:** hacer primero la prueba de dos semanas en Foundry (sección 10.1). Si los modelos abiertos dan la calidad necesaria y la política de la empresa exige que el código no salga, pedir el **TOP 1**. Si hay dudas sobre el volumen de uso, empezar por el **TOP 2** y pasar al TOP 1 cuando se superen unas 1.000 tareas al mes.

## 12. Anexos

### 12.1 Glosario

| Término | Significado |
|---|---|
| Parámetros (B, T) | Números que forman el modelo. B = mil millones; T = billón (millón de millones) |
| Denso | Modelo que usa todos sus parámetros en cada token |
| MoE (mezcla de expertos) | Modelo que solo activa una parte de sus parámetros por token ("A3B" = 3B activos) |
| Cuantización | Guardar los pesos con menos bits (8, 4) para ocupar menos y ir más rápido |
| GGUF | Formato de fichero de llama.cpp y Ollama para modelos cuantizados |
| FP8, NVFP4, MXFP4 | Formatos de 8 y 4 bits que las GPU modernas calculan directamente |
| Contexto | Todo lo que el modelo lee en una petición, medido en tokens |
| Caché KV | Memoria que guarda el contexto procesado; crece con el contexto y con las peticiones simultáneas |
| Prefill / decode | Leer la entrada / escribir la respuesta |
| Ancho de banda | Velocidad a la que se lee la memoria (GB/s); limita los tokens por segundo |
| Paralelismo de tensores | Repartir un modelo entre varias GPU |
| Compute-second | Unidad de facturación de Palantir Foundry |
| SWE-bench Verified | Prueba que mide si un modelo resuelve incidencias reales de repositorios de GitHub |
| Terminal-Bench, DeepSWE, FrontierCode | Otras pruebas de agentes de programación; no comparables entre versiones |

### 12.2 Fuentes

Consultadas entre el 8 y el 20 de diciembre de 2026:

- Palantir, *Compute usage with AIP*: palantir.com/docs/foundry/aip/aip-compute-usage (tarifas por modelo, regiones y recargo regional).
- Digital Applied, *Best Open-Weight Coding Models to Self-Host in 2026* (actualizado el 4 de diciembre de 2026): precios de GPU, estimaciones de velocidad.
- VDF AI, *Best Local LLM for Coding in 2026* (actualizado el 13 de noviembre de 2026): fichas de modelos y licencias.
- Thunder Compute, *Best Open Source LLMs* (actualizado el 1 de diciembre de 2026).
- Pinggy, *Best Open Source LLMs for Coding to Self-Host in 2026* (actualizado el 25 de noviembre de 2026): índices de Artificial Analysis, motores y memoria.
- Biblioteca de modelos de Ollama y fichas de Hugging Face de cada modelo (tamaños y licencias).
- Tom's Hardware, Notebookcheck y Wccftech: precios de equipos con Ryzen AI Max+ 395 y DGX Spark.
- Precio de la electricidad: tarifas PVPC publicadas en diciembre de 2026.
- Documentación del propio proyecto: `docs/servidor-local/01-servidor.md`, `02-modelos-y-costes.md` y `08-foundry-y-extensiones.md`.

### 12.3 Supuestos de los cálculos

Todas las cifras de coste salen de `costes.py`, en esta misma carpeta, y las figuras de `graficos.py`. Para recalcular con otros supuestos (precio del compute-second del contrato real, presupuesto real del servidor, otro precio de la luz o otra tarea tipo), cambiar las constantes del principio de `costes.py` y ejecutar:

```
python costes.py
python graficos.py
python ..\manual\build_pdf.py Modelos-Abiertos-Servidor.md --title "Modelos de pesos abiertos para el servidor de trabajo" --footer "Modelos de pesos abiertos para el servidor"
```
