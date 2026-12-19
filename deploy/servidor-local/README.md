# DevFactory en el servidor local (despliegue)

Todo lo que se instala en el servidor de la empresa, listo para arrancar con Docker:

```
  PC de los desarrolladores                         Servidor local (esta carpeta)                      Fuera
  ──────────────────────────                        ─────────────────────────────                      ─────
  Visual Studio / VS Code  ──── HTTPS 443 ────────► caddy ──► devfactory (API de agentes) ──────────► Palantir Foundry
                                                                    ▲                                    (modelos)
  GitHub (PR, Actions)  ◄──── HTTPS saliente ────── runner ─────────┘  http://devfactory:8080
                                                    (GitHub Actions)
```

| Servicio | Qué hace | Red |
|---|---|---|
| `devfactory` | La API de agentes (`src/devfactory`): asistente del IDE, tareas completas, revisiones | Sin puertos abiertos; sale solo hacia Foundry |
| `caddy` | HTTPS para los PC, con certificado de la CA de la empresa o una CA propia | Único servicio con puertos (443 y 80, que redirige a 443) |
| `runner` | Runner autoalojado de GitHub Actions con la herramienta `devfactory-action` | Sale hacia GitHub; llega a la API por la red interna. Opcional |

No se toca el código de la aplicación: la imagen se construye con el `src/` de este repositorio.

## Contenido

| Ruta | Para qué |
|---|---|
| `compose.yaml` | Los tres servicios, con la API endurecida (solo lectura, sin capacidades, sin privilegios nuevos) |
| `compose.sandbox.yaml` | Opcional: ejecutar las pruebas de las tareas completas en contenedores aislados |
| `.env.example` | Nombre del servidor, carpeta de datos y servicios activos |
| `config/devfactory.env.example` | Configuración de la API: Foundry, modelos, autenticación, límites |
| `config/runner.env.example` | Registro del runner en GitHub |
| `config/Caddyfile` | HTTPS y proxy hacia la API |
| `images/` | Imágenes de la API y del runner, y el arranque del runner |
| `github/devfactory_action.py` | `devfactory-action`: revisar una PR o proponer cambios desde un workflow |
| `github/workflows/` | Los dos workflows para copiar en vuestros repositorios |
| `scripts/` | `install.sh`, `update.sh`, `backup.sh`, `status.sh` |

Los ficheros con secretos (`.env`, `config/devfactory.env`, `config/runner.env`) los crea `install.sh` a
partir de los `*.example`, con permisos 600, y `.gitignore` impide subirlos.

## Requisitos

- Ubuntu 22.04/24.04 o Debian 12, con **Docker Engine** y el plugin **docker compose**.
- Salida HTTPS hacia Foundry (`<empresa>.palantirfoundry.com`) y, si se usa el runner, hacia GitHub
  (`github.com`, `api.github.com`, `*.actions.githubusercontent.com`, `ghcr.io`).
- Un nombre en el DNS interno para el servidor (por ejemplo `devfactory.lan`).
- De Foundry, lo que se explica en [09-extension-visual-studio.md](../../docs/servidor-local/09-extension-visual-studio.md) (9.3):
  la aplicación pública para el login de los desarrolladores y, solo si se usa el runner, una aplicación
  con *client credentials*.

## Instalación

```bash
git clone <este repositorio> /opt/devfactory-src
cd /opt/devfactory-src/deploy/servidor-local
sudo ./scripts/install.sh                 # crea .env y config/*.env, y para si falta algo
sudo nano .env                            # DEVFACTORY_DOMAIN
sudo nano config/devfactory.env           # Foundry, RID de los modelos, client id de la aplicación pública
sudo ./scripts/install.sh                 # construye las imágenes y arranca
```

`install.sh` genera el token de la API (`DEVFACTORY_API_TOKEN`), prepara la carpeta de datos
(`/var/lib/devfactory`), construye las imágenes, arranca y comprueba la API por la red interna y por
HTTPS. Se puede repetir sin perder nada.

Después:

1. DNS interno: `devfactory.lan` → IP del servidor.
2. Si usáis la CA propia de Caddy (`tls internal`), instalar su certificado raíz en los PC:
   `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./devfactory-ca.crt`.
   Con un certificado de la CA de la empresa, cambiar `tls internal` en `config/Caddyfile`.
3. En Visual Studio: panel de DevFactory → `https://devfactory.lan` → **Conectar** → **Iniciar sesión en Foundry**.

### Con el runner de GitHub Actions

1. En `config/devfactory.env`: `DEVFACTORY_FOUNDRY_AUTH=mixed` y `FOUNDRY_CLIENT_ID` /
   `FOUNDRY_CLIENT_SECRET` (las llamadas del runner no tienen a una persona que inicie sesión).
   Es el único secreto de Foundry y solo está en ese fichero del servidor.
2. En GitHub: *Settings → Actions → Runners → New self-hosted runner*, copiar el token de registro.
3. En `config/runner.env`: `RUNNER_URL` (repositorio u organización) y `RUNNER_TOKEN`.
4. `sudo ./scripts/install.sh --with-runner`. El registro se guarda en un volumen; después se puede
   borrar `RUNNER_TOKEN` (caduca en una hora de todos modos).
5. Copiar `github/workflows/*.yml` a `.github/workflows/` de cada repositorio que vaya a usarlo.

| Workflow | Cuándo | Resultado |
|---|---|---|
| `devfactory-review.yml` | Cada PR abierta o actualizada (no borradores, no forks) | Un comentario de revisión con el resumen y comentarios en las líneas afectadas |
| `devfactory-propose.yml` | A mano: *Actions → DevFactory - proponer → Run workflow* (instrucción, archivos, tipo) | Una rama `devfactory/<n>` y una PR en borrador con los cambios |

Ninguno necesita secretos en GitHub: el runner ya tiene la dirección y el token de la API, y los
comentarios y las PR se hacen con el `GITHUB_TOKEN` de cada ejecución. Para crear PR hay que activar
*Settings → Actions → General → Allow GitHub Actions to create and approve pull requests*.

### Con el sandbox (pruebas de las tareas completas)

`sudo ./scripts/install.sh --with-sandbox` construye la imagen del sandbox y añade
`compose.sandbox.yaml`. **Da a la API acceso al socket de Docker, que equivale a root en el servidor**
(ver el aviso del fichero). Sin él, el asistente del IDE y las revisiones funcionan igual; solo las
tareas completas se entregan sin ejecutar sus pruebas.

## Operación

| Tarea | Orden |
|---|---|
| Estado | `sudo ./scripts/status.sh` |
| Registros | `docker compose logs -f devfactory` (o `caddy`, `runner`) |
| Actualizar | `sudo ./scripts/update.sh` (copia de seguridad, `git pull`, reconstruir, reiniciar) |
| Copia de seguridad | `sudo ./scripts/backup.sh` → `/var/backups/devfactory`, guarda las 14 últimas. Para cron: `0 2 * * * /opt/devfactory-src/deploy/servidor-local/scripts/backup.sh` |
| Parar o apagar los agentes | `docker compose stop devfactory`, o `DEVFACTORY_ENABLED=false` en `config/devfactory.env` y `docker compose up -d` |
| Quitar el runner | Borrarlo en GitHub (*Settings → Actions → Runners*) y `docker compose rm -sf runner && docker volume rm devfactory_runner-state` |

La copia contiene las tareas, la configuración (con secretos) y la CA de Caddy. Para restaurar:
`tar -xf devfactory-<fecha>.tar`, descomprimir `data.tgz` en la carpeta de datos y `config.tgz` en
esta carpeta, y, si hace falta, volver a cargar `caddy-data.tgz` en el volumen `devfactory_caddy-data`.

## Seguridad

- Solo Caddy abre puertos; la API escucha en la red interna de Docker.
- Sin HTTPS no se atiende nada: los tokens de Foundry de los desarrolladores viajan en cada petición.
- El runner no tiene el socket de Docker, ni las credenciales de Foundry: solo el token de la API.
- Solo repositorios **privados** en el runner; la revisión ignora las PR de forks.
- `devfactory-action` comprueba las rutas que propone el modelo (nada fuera del repositorio, en
  `.git` ni en `.github/` salvo con `--allow-workflows`) y los textos del formulario llegan como
  variables de entorno, nunca dentro del script.

## Estado

| Pieza | Estado |
|---|---|
| `devfactory-action` (revisar y proponer) | Probado con `tests/test_servidor_local.py` contra la API real con el modelo simulado y un GitHub simulado: comentario de revisión con comentarios en línea, rama y PR en borrador en un repositorio con su remoto |
| `compose.yaml`, workflows, plantillas | Comprobados por tests de coherencia (puertos, endurecimiento, rutas de datos, secretos fuera de git, entradas nunca interpoladas) |
| Scripts bash | Sintaxis comprobada (`bash -n`) |
| Imágenes, `docker compose up`, Caddy, registro del runner | **Sin probar**: el equipo donde se escribió no tiene Docker. Probar primero en una máquina virtual |
