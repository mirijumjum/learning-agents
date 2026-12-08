# 3. Instalación en el servidor (Ubuntu Server)

> Estos pasos **no se han probado en un servidor real**. Seguirlos la primera vez revisando cada
> salida. Los comandos son de Linux (bash), no de PowerShell.

## 3.1 Base

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y python3 python3-venv git curl openssl ufw
python3 --version        # 3.10 o superior
```

Instalar **Docker Engine** siguiendo la guía oficial para Ubuntu, y **Caddy** siguiendo la suya.
Solo versión A: instalar el **driver NVIDIA** (`nvidia-smi` debe mostrar la GPU) y **Ollama** desde
ollama.com. Si la política de la empresa lo exige, usar los repositorios internos.

## 3.2 Usuario, código y carpetas

```bash
sudo useradd --system --home /var/lib/devfactory --shell /usr/sbin/nologin devfactory
sudo mkdir -p /opt/devfactory /etc/devfactory /var/lib/devfactory
sudo git clone --branch feature/devfactory-servidor-local https://github.com/mirijumjum/learning-agents.git /opt/devfactory/src
sudo python3 -m venv /opt/devfactory/.venv
sudo /opt/devfactory/.venv/bin/pip install -e /opt/devfactory/src
sudo chown devfactory:devfactory /var/lib/devfactory
```

Solo versión B con Anthropic:

```bash
sudo /opt/devfactory/.venv/bin/pip install -e "/opt/devfactory/src[anthropic]"
```

## 3.3 Modelo (solo versión A)

```bash
sudo systemctl edit ollama
```

Añadir y guardar:

```ini
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_CONTEXT_LENGTH=65536"
Environment="OLLAMA_NUM_PARALLEL=1"
Environment="OLLAMA_KEEP_ALIVE=1h"
```

```bash
sudo systemctl restart ollama
ollama pull qwen3-coder-next:q4_K_M      # o qwen3.8:27b con 24-32 GB
ollama run qwen3-coder-next:q4_K_M "di hola"
ollama ps                                # CONTEXT correcto y 100% GPU
```

## 3.4 Configuración

```bash
cd /opt/devfactory/src/deploy/devfactory
sudo cp server.modelo-local.env /etc/devfactory/devfactory.env      # o server.modelo-de-pago.env
openssl rand -hex 32                                                 # el token de la API
sudo nano /etc/devfactory/devfactory.env                             # token, modelos, claves
sudo chown root:root /etc/devfactory/devfactory.env
sudo chmod 600 /etc/devfactory/devfactory.env
```

## 3.5 Sandbox de tests

```bash
cd /opt/devfactory/src/deploy/devfactory
sudo docker build -t devfactory-sandbox:latest -f sandbox.Dockerfile .
```

Sin esta imagen, o si prefieres no ejecutar nada en el servidor, usa `DEVFACTORY_SANDBOX=off`: los
tests se generan y se revisa su sintaxis, pero no se ejecutan, y el resultado dice `not_executed`.

## 3.6 Servicio

```bash
sudo cp devfactory.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now devfactory
curl http://127.0.0.1:8080/healthz
journalctl -u devfactory -f
```

## 3.7 HTTPS y cortafuegos

```bash
sudo cp Caddyfile /etc/caddy/Caddyfile        # ajustar el nombre
sudo systemctl reload caddy
sudo ufw default deny incoming
sudo ufw allow from 10.0.0.0/8 to any port 443 proto tcp     # ajustar a la red de desarrollo
sudo ufw allow from 10.0.0.5 to any port 22 proto tcp        # ajustar al PC de administración
sudo ufw enable
```

Cuidado: permitir SSH desde la dirección correcta **antes** de activar el cortafuegos.

Con `tls internal`, el certificado raíz de Caddy está en
`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`. Instalarlo en cada PC y en el
runner (en Windows, en "Entidades de certificación raíz de confianza").

## 3.8 Runner de GitHub Actions (en otra máquina de la red)

1. En el repositorio privado: *Settings → Actions → Runners → New self-hosted runner*, y seguir los
   comandos que muestra GitHub. Añadir la etiqueta `devfactory` y registrarlo como servicio.
2. Instalar PowerShell 7 (`pwsh`) en esa máquina.
3. Copiar `clients/devfactory.ps1` al repositorio y
   [github-actions.yml](../../deploy/devfactory/github-actions.yml) a `.github/workflows/`.
4. Crear el secreto `DEVFACTORY_API_TOKEN` y la variable `DEVFACTORY_URL`.

## 3.9 Comprobación final

Desde un PC de desarrollo:

```powershell
curl.exe https://devfactory.lan/healthz
```

```powershell
.\clients\devfactory.ps1 -Url https://devfactory.lan -Token "<token>" -Prompt "Un programa que sume dos números" -Languages en
```

## 3.10 Actualizar y volver atrás

```bash
cd /opt/devfactory/src && sudo git pull && sudo systemctl restart devfactory
```

Para volver atrás, `sudo git checkout <commit anterior>` y reiniciar. Un trabajo en curso se pierde
al reiniciar (queda marcado como error); los que están en cola se conservan.
