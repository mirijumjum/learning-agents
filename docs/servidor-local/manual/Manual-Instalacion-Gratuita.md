# Manual de instalación y puesta en marcha de DevFactory en un servidor existente, sin coste de licencias

**Versión del documento:** 1.0 · **Fecha:** 2026-12-14 · **Ámbito:** servidor Linux (Ubuntu Server) ya disponible en la red local · **Idioma:** español

## 1. Objeto y alcance

Este manual describe, paso a paso, cómo instalar DevFactory en un servidor que ya existe y hacerlo accesible a los equipos de la red local de la empresa, utilizando **únicamente software gratuito**: sistema operativo, modelo de lenguaje, servidor web, contenedores y el propio DevFactory. Al terminar, un usuario de la red podrá enviar una tarea escrita en un prompt y recibir el documento de la tarea, el código, los tests y la documentación en varios idiomas.

No cubre la compra de hardware, la configuración de modelos de pago ni la integración con editores (véase [05-uso.md](../05-uso.md)).

### 1.1 Qué significa "gratuito" en este manual

| Elemento | Licencia o coste | Observación |
|---|---|---|
| Ubuntu Server, Python, Git, Docker Engine, Caddy, OpenSSL | Software libre, sin coste | |
| Ollama (servidor de modelos) | Gratuito | |
| Modelos `qwen3.8:27b`, `qwen3-coder-next` | Pesos abiertos, sin coste por uso | **Revisar la licencia de cada modelo antes de usarlo en la empresa.** Hay modelos con restricciones comerciales (véase [02-modelos-y-costes.md](../02-modelos-y-costes.md)) |
| DevFactory | Este repositorio | |
| Runner de GitHub Actions autoalojado (opcional) | El programa es gratuito | **Comprobar en la página vigente de precios de GitHub Actions** si los minutos de un runner propio se facturan en vuestro plan |
| Hardware, electricidad, mantenimiento | Ya existen | Es el coste real de esta opción |

> **Condición imprescindible.** "Gratuito" solo es viable si el servidor dispone de una GPU NVIDIA con al menos 24 GB de memoria. Sin ella, un modelo gratuito no ofrece calidad suficiente (véase 3.2 y la Figura 6). En ese caso, la alternativa es un modelo de pago, que no se trata aquí.

## 2. Arquitectura y comunicaciones

### 2.1 Componentes

![Figura 1](img/fig1-arquitectura.png)

| Componente | Función | Puerto | Quién puede conectarse |
|---|---|---|---|
| Caddy | Recibe las peticiones HTTPS y las reenvía a la API | 443 | La red de desarrollo |
| API de DevFactory | Recibe tareas, las encola y ejecuta los agentes de una en una | 8080 | Solo el propio servidor (`127.0.0.1`) |
| Ollama | Ejecuta el modelo en la GPU | 11434 | Solo el propio servidor. **No tiene autenticación** |
| Sandbox Docker | Ejecuta los tests generados en un contenedor sin red | — | Lo lanza la API |
| SSH | Administración | 22 | Solo el equipo de administración |

El único puerto expuesto a los usuarios es el **443**. La API y Ollama quedan ocultos tras Caddy y el cortafuegos.

### 2.2 Qué ocurre cuando se envía una tarea

![Figura 2](img/fig2-secuencia.png)

1. El cliente envía `POST /v1/jobs` con el texto y los idiomas, y la cabecera `Authorization: Bearer <token>`.
2. Caddy reenvía la petición a la API.
3. La API responde `202` con un identificador y deja el trabajo en cola. Solo se ejecuta un trabajo a la vez.
4. Los agentes trabajan contra Ollama (Figura 5). La API valida que cada agente escriba solo en su carpeta.
5. El verificador ejecuta `pytest` en el sandbox. Si hay fallos, repite hasta `DEVFACTORY_MAX_FIX_ROUNDS` rondas (por defecto 2).
6. El cliente consulta `GET /v1/jobs/{id}` hasta ver `done` o `error`, y descarga `artifacts.zip`.

![Figura 5](img/fig5-flujo.png)

### 2.3 Zonas de red y cortafuegos

![Figura 3](img/fig3-red.png)

El servidor solo necesita **conexiones de salida** durante la instalación (Ubuntu, PyPI, Docker Hub, ollama.com, GitHub). Una vez instalado el modelo local, en funcionamiento normal no necesita salir a internet; solo el runner de GitHub Actions necesita llegar a github.com.

### 2.4 GitHub Actions (opcional)

![Figura 4](img/fig4-actions.png)

GitHub nunca abre una conexión hacia la red de la empresa. El runner, instalado en una máquina de la red local, sale por el puerto 443 a preguntar por trabajos y, cuando los recibe, llama a la API de DevFactory dentro de la red.

## 3. Requisitos

### 3.1 Requisitos del servidor

Valores del apartado 1.1 de [01-servidor.md](../01-servidor.md), columna A1 (modelo local modesto) y A2 (recomendado):

| Componente | Mínimo (A1) | Recomendado (A2) |
|---|---|---|
| GPU | 1 NVIDIA con 24 a 32 GB | 96 GB |
| RAM | 64 GB | 128 GB |
| CPU | 8 núcleos / 16 hilos | 16 a 32 núcleos |
| Disco principal | 1 TB NVMe | 2 TB NVMe |
| Disco de copias | 2 TB (puede ser un NAS) | 4 TB |
| Red | 1 GbE por cable, IP fija o reserva DHCP | Igual |

Si el servidor es prestado y ya tiene otro uso, comprobad también que la GPU no esté ocupada por otros procesos: el modelo necesita la memoria de la GPU **entera** para sí.

### 3.2 Qué modelo gratuito corresponde a cada GPU

![Figura 6](img/fig6-decision-gpu.png)

| Memoria de GPU | Modelo (Ollama) | Descarga | `OLLAMA_CONTEXT_LENGTH` |
|---|---|---|---|
| 24 a 32 GB | `qwen3.8:27b` | 18 GB | 32768 |
| 80 a 96 GB | `qwen3-coder-next:q4_K_M` | 52 GB | 65536 |
| Menos de 24 GB o sin GPU NVIDIA | No hay modelo gratuito recomendable | | |

**Ningún modelo de esta tabla se ha probado con este proyecto.** Con `qwen3:8b` en una GPU de 12 GB el flujo terminaba, pero los tests generados no pasaban. Los datos de la tabla son del 2026-12-08 y los modelos cambian cada pocas semanas: decidid con una prueba propia (apartado 9).

### 3.3 Requisitos de software y acceso

| Requisito | Comprobación |
|---|---|
| Ubuntu Server (22.04 o superior; el resto de versiones no se han probado) | `lsb_release -a` |
| Python 3.10 o superior | `python3 --version` |
| Un usuario con permisos `sudo` | `sudo -v` |
| Salida a internet durante la instalación | `curl -I https://github.com` |
| Para la GPU: driver NVIDIA instalado | `nvidia-smi` |
| Permiso de IT para abrir el puerto 443 hacia la red de desarrollo | Solicitud a IT (apartado 1.6 de [01-servidor.md](../01-servidor.md)) |
| Un nombre en el DNS interno (por ejemplo `devfactory.lan`) | Solicitud a IT |

### 3.4 Qué hay que pedir a otras personas

- **A IT:** IP fija, nombre DNS, apertura del 443 desde la red de desarrollo y del 22 desde el equipo de administración, y autorización para instalar Docker y Ollama.
- **Al propietario del servidor:** confirmar que puede dedicarse a esto la GPU y el espacio en disco (apartado 1.7 de [01-servidor.md](../01-servidor.md)).
- **A seguridad:** en la versión gratuita local el código no sale de la empresa, pero conviene dejarlo por escrito.

## 4. Procedimiento de instalación

Todos los comandos se ejecutan en el servidor, en un terminal bash, salvo donde se indique. **Esta secuencia no se ha probado en un servidor real**: ejecutadla la primera vez revisando la salida de cada paso y no continuéis si una comprobación falla.

### Fase 0. Comprobar el punto de partida

```bash
lsb_release -a
python3 --version
free -h
df -h /
nvidia-smi
curl -I https://github.com
```

**Criterio de paso:** Ubuntu y Python en versión válida; la memoria de la GPU en `nvidia-smi` (columna `Memory-Usage`, por ejemplo `24576MiB`) alcanza lo que exige la tabla 3.2; hay espacio libre suficiente para el modelo más un margen; `curl` devuelve una respuesta HTTP.

Si `nvidia-smi` responde `command not found`, ejecutad `lspci | grep -i -E "vga|3d|nvidia"`. Si no aparece ninguna GPU NVIDIA, **detened el manual**: no es viable con modelos gratuitos.

### Fase 1. Paquetes base

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y python3 python3-venv git curl openssl ufw
```

OpenSSL es un programa de criptografía incluido en casi todos los Linux; aquí solo se usa para generar el token de la API (Fase 5).

### Fase 2. Driver NVIDIA (solo si `nvidia-smi` no mostró la GPU)

```bash
sudo ubuntu-drivers devices
sudo ubuntu-drivers install
sudo reboot
```

Tras el reinicio, `nvidia-smi` debe mostrar la tarjeta. Si la empresa exige repositorios internos o un driver concreto, consultad a IT: en un servidor prestado esto no se debe improvisar.

### Fase 3. Ollama y el modelo

Instalación (revisad el script antes de ejecutarlo si vuestra política lo exige; también puede usarse el repositorio interno de la empresa):

```bash
curl -fsSL https://ollama.com/install.sh | sh
```

Configuración del servicio. Ollama **no tiene autenticación**, por lo que debe escuchar solo en el propio servidor:

```bash
sudo systemctl edit ollama
```

Añadid, guardad y salid (usad `32768` si vuestra GPU es de 24 a 32 GB):

```ini
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_CONTEXT_LENGTH=32768"
Environment="OLLAMA_NUM_PARALLEL=1"
Environment="OLLAMA_KEEP_ALIVE=1h"
```

```bash
sudo systemctl restart ollama
ollama pull qwen3.8:27b
ollama run qwen3.8:27b "di hola"
ollama ps
```

Con una GPU de 80 a 96 GB, sustituid `qwen3.8:27b` por `qwen3-coder-next:q4_K_M` y el contexto por `65536`.

**Criterio de paso:** el modelo responde, y `ollama ps` muestra en `CONTEXT` el valor configurado y en `PROCESSOR` el texto `100% GPU`. Si dice otra cosa, el modelo no cabe en la GPU y el resultado será muy lento o incoherente.

> **El contexto es el ajuste que más se olvida.** Por defecto Ollama usa un contexto muy pequeño (4.096 tokens en la prueba de este proyecto). Con él, los agentes no ven todo el código y la calidad empeora sin mostrar ningún error.

### Fase 4. Usuario, código y entorno de Python

```bash
sudo useradd --system --home /var/lib/devfactory --shell /usr/sbin/nologin devfactory
sudo mkdir -p /opt/devfactory /etc/devfactory /var/lib/devfactory
sudo git clone --branch feature/devfactory-servidor-local https://github.com/mirijumjum/learning-agents.git /opt/devfactory/src
sudo python3 -m venv /opt/devfactory/.venv
sudo /opt/devfactory/.venv/bin/pip install -e /opt/devfactory/src
sudo chown devfactory:devfactory /var/lib/devfactory
```

**Criterio de paso:** `/opt/devfactory/.venv/bin/devfactory --help` muestra los comandos `run`, `serve`, `submit`, `status` y `fetch`.

### Fase 5. Configuración y token

```bash
cd /opt/devfactory/src/deploy/devfactory
sudo cp server.modelo-local.env /etc/devfactory/devfactory.env
openssl rand -hex 32
sudo nano /etc/devfactory/devfactory.env
sudo chown root:root /etc/devfactory/devfactory.env
sudo chmod 600 /etc/devfactory/devfactory.env
```

`openssl rand -hex 32` imprime 64 caracteres aleatorios: es el **token de la API**, la contraseña que enviarán los clientes. Copiadlo y guardadlo en un gestor de contraseñas.

En el fichero abierto con `nano`, dejad estos valores (para una GPU de 24 a 32 GB):

| Variable | Valor | Motivo |
|---|---|---|
| `DEVFACTORY_PROVIDER` | `ollama` | Modelo local gratuito |
| `DEVFACTORY_MODEL_STRONG` | `qwen3.8:27b` | Descomentad la línea del modelo de 24 a 32 GB y comentad la de 96 GB |
| `DEVFACTORY_MODEL_FAST` | `qwen3.8:27b` | Igual |
| `DEVFACTORY_API_TOKEN` | El token generado | Obligatorio: el servidor no arranca en la red sin un token de 24 caracteres o más |
| `DEVFACTORY_SANDBOX` | `off` para la primera prueba | Se activa `docker` en la Fase 9 |
| `DEVFACTORY_HOST` | `127.0.0.1` | Caddy es quien atiende a la red; no cambiar |

El resto de valores del fichero pueden quedarse como están. **Nunca subáis este fichero relleno al repositorio.**

### Fase 6. Servicio del sistema

```bash
sudo cp /opt/devfactory/src/deploy/devfactory/devfactory.service /etc/systemd/system/
```

El fichero del servicio incluye `SupplementaryGroups=docker` y depende de `docker.service`. **Si todavía no habéis instalado Docker (Fase 9), el grupo no existe y el servicio no arrancará.** En ese caso, editad la copia en `/etc/systemd/system/devfactory.service` y eliminad la línea `SupplementaryGroups=docker` y la mención a `docker.service` en `After=`. (Esta indicación sale de leer el fichero; no se ha probado.)

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now devfactory
curl http://127.0.0.1:8080/healthz
journalctl -u devfactory -n 30
```

**Criterio de paso:** `healthz` responde y el registro no muestra errores. Si aparece `API_TOKEN ... is required`, el token no se cargó: revisad la Fase 5.

### Fase 7. Primera tarea, desde el propio servidor

```bash
export DEVFACTORY_API_TOKEN="<el token>"
/opt/devfactory/.venv/bin/devfactory submit "Un conversor de temperaturas por línea de comandos" --languages en --wait --out ~/prueba1
```

El comando envía la tarea, muestra el progreso y descarga el resultado en `~/prueba1`. La primera ejecución puede tardar varios minutos, porque Ollama carga el modelo en la GPU.

**Criterio de paso:** se crea `task.txt`, `report.txt` y la carpeta `project/`. Con `sandbox=off` el estado será `not_executed`: es lo esperado, los tests se generan pero no se ejecutan.

### Fase 8. Exponer la API en la red local

Esta fase hace accesible el servicio a los demás equipos. Se instala Caddy, que añade HTTPS, y se abre el cortafuegos solo para vuestra red.

**8.1. Instalar Caddy** siguiendo la guía oficial para Ubuntu (o el repositorio interno).

**8.2. Configurar el nombre.** Editad el fichero [Caddyfile](../../../deploy/devfactory/Caddyfile) y cambiad `devfactory.lan` por el nombre que IT registre en el DNS interno:

```bash
sudo cp /opt/devfactory/src/deploy/devfactory/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

El Caddyfile contiene `tls internal` y `reverse_proxy 127.0.0.1:8080`: Caddy crea una autoridad certificadora propia y reenvía a la API.

**8.3. Cortafuegos.** Ajustad las redes a las reales, y **permitid SSH antes de activarlo** o perderéis el acceso:

```bash
sudo ufw default deny incoming
sudo ufw allow from 10.0.0.5 to any port 22 proto tcp
sudo ufw allow from 10.0.0.0/8 to any port 443 proto tcp
sudo ufw enable
sudo ufw status
```

`10.0.0.5` es el PC de administración y `10.0.0.0/8` la red de desarrollo; son valores de ejemplo.

**8.4. Instalar el certificado raíz de Caddy en cada cliente.** Con `tls internal`, los equipos mostrarán un aviso de certificado hasta que confíen en la CA de Caddy. El certificado está en el servidor:

```text
/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
```

Copiadlo a cada PC e instaladlo (en Windows, en "Entidades de certificación raíz de confianza"). Si la empresa tiene su propia CA, es preferible usar su certificado en lugar de `tls internal` (véase el comentario del Caddyfile).

### Fase 9. Sandbox de tests con Docker (recomendado)

Con el sandbox desactivado los tests no se ejecutan y el estado nunca llega a `passed`. Para ejecutarlos con seguridad:

1. Instalad **Docker Engine** siguiendo la guía oficial para Ubuntu.
2. Construid la imagen:

```bash
cd /opt/devfactory/src/deploy/devfactory
sudo docker build -t devfactory-sandbox:latest -f sandbox.Dockerfile .
```

3. Si habíais quitado `SupplementaryGroups=docker` del servicio, restituid el fichero original, y en `/etc/devfactory/devfactory.env` poned `DEVFACTORY_SANDBOX=docker`.
4. Reiniciad:

```bash
sudo systemctl daemon-reload
sudo systemctl restart devfactory
```

> **Advertencia de seguridad.** Pertenecer al grupo `docker` equivale a ser administrador de esa máquina. En un servidor compartido, usad Docker en modo *rootless* para el usuario `devfactory`, o una máquina virtual dedicada, o dejad `sandbox=off` y ejecutad los tests en CI. Nunca uséis `DEVFACTORY_SANDBOX=local` en el servidor: ejecuta código generado sin protección y el servidor se niega a arrancar así en la red.

### Fase 10. Comprobación final desde un PC de desarrollo

En PowerShell, en un PC de la red de desarrollo (con el certificado raíz ya instalado):

```powershell
curl.exe https://devfactory.lan/healthz
```

```powershell
.\clients\devfactory.ps1 -Url https://devfactory.lan -Token "<el token>" -Prompt "Un programa que sume dos números" -Languages en
```

**Criterio de paso:** `healthz` responde sin avisos de certificado, y la tarea de ejemplo termina con un estado `passed` o `tests_failed` (no `not_executed`, si el sandbox está activo). Un `401` indica que el token del cliente no coincide con el del servidor.

### Fase 11. Runner de GitHub Actions (opcional)

1. **Usadlo solo en repositorios privados.** Un runner propio ejecuta el código del repositorio; en un repositorio público, cualquiera podría lanzar código en vuestra red. El repositorio de este proyecto es público, por eso el workflow se entrega como plantilla desactivada.
2. Instalad el runner en **otra máquina de la red** (o una máquina virtual), no en el servidor de DevFactory.
3. En el repositorio privado: *Settings → Actions → Runners → New self-hosted runner*, y seguid los comandos que muestra GitHub. Añadid la etiqueta `devfactory` y registradlo como servicio.
4. Instalad PowerShell 7 (`pwsh`) en esa máquina y copiad [github-actions.yml](../../../deploy/devfactory/github-actions.yml) a `.github/workflows/` junto con `clients/devfactory.ps1`.
5. Cread el secreto `DEVFACTORY_API_TOKEN` y la variable `DEVFACTORY_URL`.
6. Instalad en el runner el certificado raíz de Caddy (Fase 8.4).

El runner **no se utiliza** con el agente de codificación de Copilot, que solo funciona en los runners de GitHub (véase [07-copilot-agent.md](../07-copilot-agent.md)).

## 5. Lista de comprobación

| N.º | Comprobación | Comando | Resultado esperado |
|---|---|---|---|
| 1 | GPU visible | `nvidia-smi` | Tabla con la tarjeta y su memoria |
| 2 | Modelo en GPU | `ollama ps` | `CONTEXT` correcto y `100% GPU` |
| 3 | Ollama solo local | `ss -tlnp \| grep 11434` | Escucha en `127.0.0.1`, no en `0.0.0.0` |
| 4 | API arriba | `curl http://127.0.0.1:8080/healthz` | Respuesta correcta |
| 5 | API solo local | `ss -tlnp \| grep 8080` | Escucha en `127.0.0.1` |
| 6 | HTTPS desde la red | `curl.exe https://devfactory.lan/healthz` | Respuesta sin aviso de certificado |
| 7 | Token exigido | Petición sin cabecera `Authorization` a `/v1/jobs` | `401` |
| 8 | Cortafuegos | `sudo ufw status` | Solo 22 y 443, desde las redes previstas |
| 9 | Tarea completa | `devfactory.ps1 ...` | Se descargan `task.txt`, `report.txt` y `project/` |

## 6. Operación y mantenimiento

| Cuándo | Qué hacer |
|---|---|
| A diario | Copia de `/var/lib/devfactory` al disco de copias (programarla con `cron` o la herramienta de copias de la empresa) |
| Semanal | Revisar `journalctl -u devfactory` y el espacio (`df -h`) |
| Mensual | Actualizaciones del sistema, reconstruir la imagen del sandbox, probar una restauración |
| Cada 6 meses | Cambiar el token |

**Parada de emergencia:** poner `DEVFACTORY_ENABLED=false` en `/etc/devfactory/devfactory.env` y ejecutar `sudo systemctl restart devfactory` (no admite trabajos nuevos), o `sudo systemctl stop devfactory` para pararlo todo.

**Actualizar:** `cd /opt/devfactory/src && sudo git pull && sudo systemctl restart devfactory`. Un trabajo en curso se pierde al reiniciar; los que están en cola se conservan.

Los trabajos no se borran solos. Para eliminar los de más de 60 días (**borrado definitivo**):

```bash
sudo find /var/lib/devfactory/jobs -mindepth 1 -maxdepth 1 -mtime +60 -exec rm -rf {} +
```

## 7. Seguridad

| Riesgo | Protección | Queda por hacer |
|---|---|---|
| Alguien de la red usa la API | Token, HTTPS, cortafuegos | Un token por usuario: hoy es compartido y no se sabe quién pidió qué |
| Ollama sin autenticación | Escucha solo en `127.0.0.1` | Nada |
| Código generado que se ejecuta | Sandbox Docker sin red, solo lectura, con límites | Revisar el código antes de usarlo |
| Instrucciones maliciosas en el prompt | Los agentes no tienen herramientas ni acceso al sistema; solo devuelven texto que el código valida | Revisión humana |
| Runner autoalojado | Máquina aparte, solo repositorios privados | No usarlo en repositorios públicos |
| Código con licencia o calidad dudosa | Revisión humana obligatoria | Política del equipo |

## 8. Resolución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| El servicio no arranca: `API_TOKEN ... is required` | Escucha en la red sin token | Poner el token en el fichero `.env` y reiniciar |
| El servicio no arranca con error de grupo `docker` | Docker no está instalado | Fase 6: quitar `SupplementaryGroups=docker` o instalar Docker |
| `401` | Token distinto en cliente y servidor | Revisar la variable y reiniciar el IDE |
| Aviso de certificado | CA de Caddy no instalada en ese equipo | Fase 8.4 |
| `healthz` no responde desde otro PC | Cortafuegos del servidor o de la empresa | `sudo ufw status`; pedir a IT que abra el 443 |
| Resultados incoherentes o que "olvidan" cosas | Contexto de Ollama pequeño | `OLLAMA_CONTEXT_LENGTH` y comprobar con `ollama ps` |
| Muy lento | El modelo no cabe en la GPU | `ollama ps` debe decir `100% GPU`; usar un modelo menor |
| `No complete '=== FILE:' block found` | Modelo débil o respuesta cortada | Probar otro modelo o subir `DEVFACTORY_MAX_OUTPUT_TOKENS` |
| `The sandbox could not start` | Falta la imagen o los permisos de Docker | Fase 9 |
| `Token budget exhausted` | Tarea demasiado grande | Dividirla o subir `DEVFACTORY_MAX_TOKENS_PER_JOB` |
| El workflow queda en *Queued* | Runner apagado o sin la etiqueta `devfactory` | *Settings → Actions → Runners* |

## 9. Cómo saber si merece la pena

Preparad 10 tareas reales y, para cada modelo candidato, anotad: si la tarea se entendió bien, si pasan los tests, si los tests comprueban algo útil, cuánto hubo que corregir a mano y cuánto tardó. Decidid con esa tabla, no con la de este manual.

## 10. Estado de las pruebas y limitaciones

| Pieza | Estado |
|---|---|
| Flujo de agentes, reglas de rutas, límite de tokens, API HTTP | Probado con tests automáticos |
| Flujo completo con un modelo real | Probado solo con `qwen3:8b` en una GPU de 12 GB: terminó, pero los tests generados no pasaban |
| Modelos de la tabla 3.2 | **Sin probar** |
| Instalación en un servidor real, Caddy, systemd, Docker, runner | Escritos, **sin probar** |
| Los diagramas de este manual | Describen el diseño del código y de los ficheros de despliegue, no una instalación observada |

Limitaciones del producto: genera programas nuevos en Python con la biblioteca estándar; no modifica repositorios existentes ni genera C#/.NET; no hay navegador en los tests e2e; no hay paso de aprobación humana entre la tarea y el código; el token es compartido.

## 11. Glosario

| Término | Significado |
|---|---|
| API | Interfaz por la que un programa pide trabajo a otro, aquí por HTTP |
| Token | Texto secreto que el cliente envía para demostrar que puede usar la API |
| OpenSSL | Programa de criptografía; aquí solo genera el token |
| Ollama | Programa que descarga y ejecuta modelos de lenguaje en el propio servidor |
| Contexto | Cantidad de texto que el modelo puede "ver" a la vez, medida en tokens |
| GPU | Tarjeta gráfica; ejecuta el modelo. Su memoria limita qué modelo cabe |
| Caddy | Servidor web que añade HTTPS delante de la API |
| Sandbox | Entorno aislado donde se ejecutan los tests sin riesgo para el servidor |
| Runner | Programa que ejecuta los workflows de GitHub Actions en una máquina propia |
| `ufw` | Cortafuegos sencillo de Ubuntu |
| Pesos abiertos | Modelos cuyo fichero se puede descargar y ejecutar sin pagar por uso |
