# Palantir Foundry: guía para desarrollo de software

*Versión 2.0 · Fuentes consultadas en diciembre de 2026 · [English version](manual.en.md)*

Qué es Palantir Foundry, cómo se usan sus modelos de lenguaje desde fuera y cómo prepararlo para el servidor
DevFactory y sus extensiones. Escrita para desarrolladores y para quien administra Foundry en la empresa.

> Los nombres de los menús cambian entre versiones de Foundry, y cada empresa activa unas funciones u otras.
> Donde esta guía dice «pide a tu administrador», es porque depende de cómo esté configurada vuestra instancia.

## Índice

1. [Qué es Palantir Foundry](#1-qué-es-palantir-foundry)
2. [Las piezas de la plataforma](#2-las-piezas-de-la-plataforma)
3. [AIP: los modelos de lenguaje](#3-aip-los-modelos-de-lenguaje)
4. [Cómo inicia sesión un programa externo](#4-cómo-inicia-sesión-un-programa-externo)
5. [Preparar Foundry para DevFactory](#5-preparar-foundry-para-devfactory)
6. [Primera llamada desde tu PC](#6-primera-llamada-desde-tu-pc)
7. [Conectar DevFactory](#7-conectar-devfactory)
8. [Ejemplo: de una idea a una pull request revisada](#8-ejemplo-de-una-idea-a-una-pull-request-revisada)
9. [Qué es viable y qué no](#9-qué-es-viable-y-qué-no)
10. [Problemas frecuentes](#10-problemas-frecuentes)
11. [Glosario](#11-glosario)
12. [Fuentes](#12-fuentes)

---

## 1. Qué es Palantir Foundry

En una empresa grande, los datos están repartidos en decenas de sistemas y cada equipo los copia y transforma a
su manera. Foundry los reúne en un solo sitio, con permisos, historial y linaje (de dónde viene cada dato y qué
se ha hecho con él), y los presenta como objetos que entiende el negocio: un *Pedido*, un *Cliente*, una
*Máquina*. Sobre esos objetos se construyen paneles, aplicaciones y automatizaciones.

Su capa de inteligencia artificial se llama **AIP** y da acceso controlado a modelos de lenguaje de varios
proveedores.

| Uso típico | Ejemplo |
|---|---|
| Integración de datos | Un solo inventario a partir de varias plantas y sistemas |
| Análisis y paneles | Indicadores de producción, suministro o finanzas |
| Aplicaciones operativas | Una aplicación para que mantenimiento priorice averías y registre acciones |
| Automatización con IA | Clasificar incidencias, resumir informes, proponer acciones |
| Acceso controlado a modelos de lenguaje | Cualquier aplicación interna usa modelos con las reglas de la empresa. **Es lo que usa DevFactory** |

**Cómo se despliega.** Foundry es un producto comercial. Normalmente Palantir lo opera como servicio en la nube,
en una instancia dedicada a la empresa con su propia dirección, como `https://<empresa>.palantirfoundry.com`. No
se instala en un servidor propio como un programa más. El coste se acuerda por contrato y se mide en
**compute-seconds** (segundos de cómputo).

**No confundir con Microsoft Foundry** (antes Azure AI Foundry), un producto distinto para crear aplicaciones de
IA sobre Azure. Comparten una palabra y nada más.

## 2. Las piezas de la plataforma

![Las piezas de Palantir Foundry](../img/foundry-parts-es.png)

| Pieza | Para qué sirve | Interés para DevFactory |
|---|---|---|
| Data Connection | Conectores con los sistemas de origen | Ninguno |
| Pipeline Builder, Code Repositories | Transformaciones de datos, visuales o con código | Ninguno |
| Ontología | El modelo de objetos de negocio, sus enlaces y sus acciones | Ninguno por ahora |
| Workshop, Slate, OSDK | Construir aplicaciones | Ninguno |
| **Model Catalog** | Los modelos disponibles en vuestra instancia y sus identificadores | **Alto**: de aquí salen los RID de los modelos |
| **Proxy LLM** | Una API como las de OpenAI y Anthropic para usar esos modelos desde fuera | **Alto**: es a lo que llama el servidor |
| AIP Logic, Agent Studio | Funciones y agentes construidos dentro de Foundry | Alternativa a un servidor propio, pero vive dentro de Foundry |
| **Developer Console** | Registrar aplicaciones externas y sus permisos | **Alto**: aquí se crea la aplicación del inicio de sesión |
| **Resource Management** | El consumo, incluido el de los modelos | **Alto**: para vigilar el gasto |

## 3. AIP: los modelos de lenguaje

### 3.1 Cada modelo tiene un RID

Los modelos aparecen en el **Model Catalog** con un identificador de recurso (**RID**), como
`ri.language-model-service..language-model.<modelo>`. Al llamar a la API, `model` lleva ese RID, no el nombre
comercial. Qué modelos aparecen depende de lo que tenga habilitado la empresa y de la región.

### 3.2 La API compatible

Foundry ofrece, bajo su propia dirección, rutas con la misma forma que las de los proveedores:

| API | Ruta en Foundry | Modelos |
|---|---|---|
| OpenAI Chat Completions | `POST /api/v2/llm/proxy/openai/v1/chat/completions` | GPT |
| OpenAI Responses | `POST /api/v2/llm/proxy/openai/v1/responses` | GPT |
| OpenAI Embeddings | `POST /api/v2/llm/proxy/openai/v1/embeddings` | Búsqueda semántica |
| Anthropic Messages | `POST /api/v2/llm/proxy/anthropic/v1/messages` | Claude |

Un programa que ya habla con OpenAI o Anthropic solo tiene que cambiar la dirección, el token y el nombre del
modelo. El token viaja siempre como `Authorization: Bearer <token>`. DevFactory usa la primera ruta o la última,
según `DEVFACTORY_FOUNDRY_API`.

La documentación pública de Palantir no dice si las respuestas se pueden recibir a medida que se escriben
(*streaming*). DevFactory las pide así al responder preguntas: compruébalo en el piloto.

### 3.3 Qué garantiza

| Sí | No |
|---|---|
| Aplica las reglas de AIP: retención cero por parte del proveedor del modelo y georrestricción, si la empresa las tiene configuradas | Que el código se quede en la red de la empresa: sale hacia Foundry y de ahí al proveedor del modelo |
| Limita y registra el consumo | Que un modelo concreto esté disponible |
| Usa los permisos de quien hace la llamada | Precios públicos: dependen del contrato |

> Antes de enviar código de la empresa, seguridad tiene que aprobar que salga hacia Foundry. Suele ser más fácil
> que aprobar un proveedor nuevo, porque ya hay un contrato.

## 4. Cómo inicia sesión un programa externo

| Forma | Actúa en nombre de | Para qué |
|---|---|---|
| **Authorization code con PKCE** | La persona que entra en el navegador | **Las extensiones.** No necesita ningún secreto |
| Client credentials | Un usuario de servicio de la aplicación | Procesos desatendidos, como GitHub Actions. Tiene un secreto |
| Token personal | Quien lo creó, con todos sus permisos | Solo pruebas manuales. Caduca y depende de una persona |

Así inician sesión las extensiones:

![Inicio de sesión](../img/sign-in-es.png)

Tiene tres ventajas: no hay secreto que robar, cada persona usa sus propios permisos, y quitarle el acceso a
alguien en Foundry basta para quitárselo en DevFactory.

## 5. Preparar Foundry para DevFactory

Pasa esta lista a vuestro administrador de Foundry.

### 5.1 Modelos

1. AIP habilitado y los desarrolladores con acceso para usar modelos.
2. Los RID de **dos modelos de la misma familia** (los dos GPT o los dos Claude): uno potente para el código y
   uno rápido para la documentación. Puede ser el mismo para todo.
3. Las tarifas de vuestro contrato y los límites de uso.

### 5.2 Aplicación pública, para las extensiones

En **Developer Console**, una aplicación nueva:

| Campo | Valor |
|---|---|
| Tipo de cliente | **Público**, sin secreto |
| Flujo | *Authorization code* con PKCE |
| Dirección de vuelta | `http://127.0.0.1:51789/callback` |
| Permisos (*scopes*) | `api:use-language-models-execute`, `api:admin-read` y, si existe, `offline_access` |
| Operaciones permitidas | Las del proxy LLM y la lectura del usuario actual |
| Usuarios | Los desarrolladores del piloto |

Apunta su **client id**: no es un secreto.

### 5.3 Aplicación de servicio, solo para GitHub Actions

Solo si queréis revisiones automáticas. Otra aplicación, distinta de la anterior:

| Campo | Valor |
|---|---|
| Tipo de cliente | Confidencial, con secreto |
| Flujo | *Client credentials* |
| Permisos | `api:use-language-models-execute` |
| Usuario de servicio | Con acceso a los dos modelos y a nada más |

El secreto se guarda solo en el servidor DevFactory.

### 5.4 Tres cosas que confirmar

La documentación pública no las aclara, así que compruébalas en el piloto:

| Pregunta | Si la respuesta es no |
|---|---|
| ¿Acepta una vuelta a `127.0.0.1`? | Pregunta qué dirección local admite y ponla en `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI` |
| ¿Existe `offline_access`? | Quítalo de `DEVFACTORY_FOUNDRY_OAUTH_SCOPES`. Todo funciona, pero cada persona vuelve a entrar cuando caduca el token |
| ¿Responde `/api/v2/admin/users/getCurrent` con `api:admin-read`? | Pon la ruta de vuestra versión en `DEVFACTORY_FOUNDRY_WHOAMI_PATH` |

## 6. Primera llamada desde tu PC

Confirma que la dirección, el modelo y los permisos están bien antes de meter a DevFactory por medio. Crea un
token personal en tu cuenta de Foundry, con la caducidad más corta, y en PowerShell 7:

```powershell
$env:FOUNDRY_URL = "https://<empresa>.palantirfoundry.com"
$env:FOUNDRY_TOKEN = Read-Host "Token de Foundry" -MaskInput
$body = @{ model = "<RID del modelo>"; max_tokens = 200; messages = @(@{ role = "user"; content = "Di hola" }) } | ConvertTo-Json -Depth 5
```

Con un modelo Claude:

```powershell
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/anthropic/v1/messages" -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

Con un modelo GPT:

```powershell
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/openai/v1/chat/completions" -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

Si responde con el texto, funciona. Si no, mira la [sección 10](#10-problemas-frecuentes). Al terminar, borra el
token en Foundry.

## 7. Conectar DevFactory

Con lo que te haya dado el administrador, rellena la configuración del servidor:

| Lo que te han dado | Variable |
|---|---|
| La dirección de la instancia | `DEVFACTORY_FOUNDRY_URL` |
| GPT o Claude | `DEVFACTORY_FOUNDRY_API`: `openai` o `anthropic` |
| RID del modelo potente | `DEVFACTORY_MODEL_STRONG` |
| RID del modelo rápido | `DEVFACTORY_MODEL_FAST` |
| Client id de la aplicación pública | `DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID` |
| Client id y secreto de la aplicación de servicio, si la hay | `FOUNDRY_CLIENT_ID`, `FOUNDRY_CLIENT_SECRET` |

Dónde van y cómo se instala el servidor está en su manual (`server/docs/manual.es.md`). Pruébalo primero en tu
propio PC, con un solo desarrollador.

**Vigila el consumo.** Una petición del asistente suele ser una llamada al modelo; una tarea completa hace
decenas. La primera semana, mira Resource Management a diario, y baja `DEVFACTORY_ASSIST_CONCURRENCY` si llegáis
a los límites.

## 8. Ejemplo: de una idea a una pull request revisada

Alguien del equipo tiene que añadir un descuento por volumen en `src/Billing/Invoice.cs`.

1. **Entender.** En VS Code selecciona `Total()` y pregunta *«¿Qué pasa con una factura sin líneas?»*. La
   pregunta y el archivo van al servidor, y de ahí al modelo de Foundry con el token de esa misma persona.
2. **Cambiar.** Pide *«Aplica un 5 % de descuento a partir de 1.000 euros»*. La propuesta aparece en el archivo,
   en colores; se queda con dos cambios y descarta uno.
3. **Probar.** Con el modo **Tests**, pide los casos justo en el límite: 999,99, 1.000 y 1.000,01.
4. **Revisar.** Con **Revisar cambios**, el asistente avisa de que el descuento se aplica antes de impuestos. Lo
   confirma con negocio y es correcto.
5. **Publicar.** Hace el commit y abre la pull request.
6. **Revisión automática.** El runner recoge el trabajo de GitHub, pide la revisión al servidor y publica un
   comentario en la pull request.
7. **Revisión humana.** Otra persona del equipo la aprueba. Los agentes nunca aprueban ni fusionan nada.

Foundry ha registrado quién usó qué modelo y cuánto, y en ningún momento alguien ha manejado un secreto.

**Qué medir en el piloto:** cuántas propuestas se aceptan, comentarios útiles frente a ruido en las revisiones
automáticas, coste semanal y errores por límite de uso.

## 9. Qué es viable y qué no

| Aspecto | Valoración |
|---|---|
| Usar los modelos de Foundry desde un servidor propio | **Viable.** La API está documentada y es compatible con los SDK habituales |
| Ningún secreto de Foundry fuera de Foundry | **Viable** con el inicio de sesión desde el IDE. **No** para procesos desatendidos: necesitan una credencial guardada |
| Que GitHub Actions se conecte al servidor local | **No directamente**: las máquinas de GitHub no ven vuestra red. **Viable** con un runner autoalojado, que sale a GitHub a recoger el trabajo |
| Publicar comentarios y crear pull requests | **Viable.** Las pull requests creadas con el token por defecto no lanzan otros workflows; una GitHub App lo resuelve |
| Que el código no salga de la empresa | **No se cumple**: sale a Foundry y al proveedor del modelo. Si es un requisito estricto, la alternativa es un modelo abierto en un servidor propio con GPU |
| Prever el coste | **En parte.** No hay precios públicos: pide vuestras tarifas y mide |
| Autocompletar mientras escribes | **No es adecuado.** Cada petición tarda segundos o minutos |

## 10. Problemas frecuentes

| Respuesta | Significado | Qué hacer |
|---|---|---|
| 400 | El modelo no admite un parámetro o la familia no es la correcta | Revisa `DEVFACTORY_FOUNDRY_API` |
| 401 | Token caducado o mal copiado | Vuelve a iniciar sesión o crea otro token |
| 403 | Sin permiso para AIP, para ese modelo o para esa operación | Revisa los scopes, las operaciones permitidas y el acceso al modelo |
| 404 | Ruta o RID incorrectos | Copia otra vez el RID del Model Catalog |
| 429 | Límite de uso | Espera o pide un límite mayor |
| Error de redirección al iniciar sesión | La dirección no coincide con la de la aplicación | Revisa la [sección 5.2](#52-aplicación-pública-para-las-extensiones) |
| No responde | No hay salida a Internet | Pide a IT que permita HTTPS hacia vuestra instancia, o configura el proxy corporativo |

## 11. Glosario

| Término | Significado |
|---|---|
| AIP | Artificial Intelligence Platform, la capa de IA de Foundry |
| Ontología | El modelo de objetos de negocio de Foundry, con sus enlaces y acciones |
| RID | Identificador de recurso: el nombre único de cualquier cosa en Foundry, modelos incluidos |
| Compute-second | La unidad con la que Foundry mide y cobra el uso |
| Scope | Un permiso concreto que pide una aplicación |
| PKCE | Añadido al inicio de sesión OAuth que permite hacerlo sin un secreto de aplicación |
| Client credentials | Inicio de sesión de una aplicación con su propio identificador y secreto, sin una persona |
| Runner autoalojado | Máquina propia que ejecuta los trabajos de GitHub Actions |

## 12. Fuentes

Documentación oficial de Palantir:

- [Visión general de Foundry](https://www.palantir.com/docs/foundry/platform-overview)
- [APIs compatibles con los proveedores de modelos](https://www.palantir.com/docs/foundry/aip/llm-provider-compatible-apis)
- [Proxy de OpenAI](https://palantir.com/docs/foundry/api/v2/llm-apis/models/openai-chat-completions-proxy/) y
  [proxy de Anthropic](https://palantir.com/docs/foundry/api/v2/llm-apis/models/anthropic-messages-proxy/)
- [Escribir clientes OAuth2](https://palantir.com/docs/foundry/platform-security-third-party/writing-oauth2-clients/)
- [Aplicaciones con client credentials](https://palantir.com/docs/foundry/consumer-mode/client-credentials-setup/)
- [Guía de aplicaciones externas y API](https://palantir.com/docs/foundry/platform-security-third-party/3pa-api-guidance/)
- [Consumo de cómputo de AIP](https://www.palantir.com/docs/foundry/aip/aip-compute-usage) y
  [gestión de capacidad](https://www.palantir.com/docs/foundry/aip/llm-capacity-management)

GitHub:

- [Comunicación con los runners autoalojados](https://docs.github.com/actions/hosting-your-own-runners/managing-self-hosted-runners/communicating-with-self-hosted-runners)
