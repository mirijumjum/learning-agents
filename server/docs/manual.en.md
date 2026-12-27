# DevFactory server — Installation and operation manual

*Version 0.7.0 · [Versión en español](manual.es.md)*

The DevFactory server runs the agents that the VS Code and Visual Studio extensions use. It receives a
question or an instruction together with some files, calls a model and returns an answer, a
proposal of changes or a review. The model can be your own, served with **vLLM** on a machine with a GPU, or one
of **Palantir Foundry**'s. This manual is for whoever installs and looks after it.

## Contents

1. [How it works](#1-how-it-works)
2. [Try it on your PC](#2-try-it-on-your-pc)
3. [Install it on a server](#3-install-it-on-a-server)
4. [Who can use it: authentication modes](#4-who-can-use-it-authentication-modes)
5. [GitHub Actions: reviews and pull requests](#5-github-actions-reviews-and-pull-requests)
6. [Settings reference](#6-settings-reference)
7. [Full tasks and the sandbox](#7-full-tasks-and-the-sandbox)
8. [Command line and other clients](#8-command-line-and-other-clients)
9. [HTTP API](#9-http-api)
10. [Day-to-day operation](#10-day-to-day-operation)
11. [Security](#11-security)
12. [Troubleshooting](#12-troubleshooting)
13. [What has been tested](#13-what-has-been-tested)

---

## 1. How it works

![Architecture](../../docs/img/architecture-en.png)

| Piece | What it does | Network |
|---|---|---|
| `devfactory` | The API with the agents | No open ports; goes out only to the model (vLLM or Foundry) |
| `caddy` | HTTPS for the developers' PCs | The only one with open ports: 443, and 80, which redirects to 443 |
| `runner` | Self-hosted GitHub Actions runner. Optional | Goes out to GitHub; reaches the API over the internal network |

There are two kinds of work:

- **Assistant requests** (ask, propose, review): answered within the same call. They write nothing to the
  server's disk.
- **Full tasks**: queued, run one at a time, and leave a downloadable result (see [section 7](#7-full-tasks-and-the-sandbox)).

## 2. Try it on your PC

You need Python 3.10 or later. From the repository's root folder, in PowerShell:

```powershell
.\dev.ps1 setup server
```

```powershell
.\dev.ps1 serve
```

With no settings, the server uses a **simulated model**: nothing leaves your PC and it costs nothing. The
answers are always the same, so it proves the installation works, not the quality. In the extension, set
the server to `http://localhost:8080` and click **Connect**.

### With your own model on vLLM

1. Have vLLM running ([section 3.5](#35-the-model-with-vllm)). vLLM needs Linux; on Windows, WSL.
2. Copy `server/deploy/config/devfactory-vllm.env.example` to `server/.env`.
3. Enter vLLM's address, the model's name and its key, if it has one.
4. In `DEVFACTORY_API_TOKEN`, enter a long made-up value. On your PC you can also leave it empty: the server only
   listens on `localhost`.
5. Run `.\dev.ps1 serve` again: it uses `server/.env` when it exists.

### With Foundry, still on your PC

1. Copy `server/deploy/config/devfactory.env.example` to `server/.env`.
2. Fill in Foundry's address, the two models and the public application's client id. The Palantir Foundry
   manual (`docs/palantir-foundry/manual.en.md`) says where to get each value.
3. If your models are Claude, set `DEVFACTORY_FOUNDRY_API=anthropic`.
4. Run `.\dev.ps1 serve` again: it uses `server/.env` when it exists.

> `server/.env` is never committed: `.gitignore` excludes it. Even so, prefer the `user` mode, which needs
> no secret at all.

### Without the helper script

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[anthropic,dev]"
.\.venv\Scripts\devfactory serve
```

## 3. Install it on a server

### 3.1 What you need

| Requirement | Detail |
|---|---|
| Machine | 4 cores, 16 GB of memory and 100 GB of disk are plenty. No GPU: the models run in Foundry or on the vLLM machine |
| System | Ubuntu 22.04 or 24.04, or Debian 12 |
| Software | Git, `openssl`, Docker Engine and the `docker compose` plugin |
| Incoming network | Port 443 from the developers' network |
| Outgoing network | HTTPS to `<company>.palantirfoundry.com`, or vLLM's port (8000). To build the images: Docker Hub, PyPI and, with the runner, `ghcr.io` and the Ubuntu repositories |
| Outgoing network, runner only | `github.com`, `api.github.com`, `*.actions.githubusercontent.com` |
| Name | An entry in the internal DNS, for example `devfactory.lan` |
| Your own model | A Linux machine with a GPU and vLLM ([section 3.5](#35-the-model-with-vllm)). Foundry is not needed |
| Or Foundry | Two model RIDs and a public application (see the Palantir Foundry manual) |

### 3.2 First installation

```bash
sudo git clone --branch feature/vscode-extension https://github.com/mirijumjum/learning-agents.git /opt/devfactory
cd /opt/devfactory/server/deploy
sudo ./scripts/install.sh           # with your own models on vLLM: sudo ./scripts/install.sh --vllm
```

The first run creates the settings files and stops, because they are still empty. Fill them in:

```bash
sudo nano .env                      # DEVFACTORY_DOMAIN: the server's name
sudo nano config/devfactory.env     # Foundry's address, models and public client id
sudo ./scripts/install.sh
```

The second run generates the API token, prepares the data folder (`/var/lib/devfactory`), builds the
images, starts the services and checks them. You can run it as many times as you like: it only creates
what is missing. The scripts print their messages in Spanish.

### 3.3 The certificate on the PCs

Caddy creates its own certificate authority, and each PC has to trust it. On the server:

```bash
sudo docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./devfactory-ca.crt
```

Copy the file to each PC and, in PowerShell:

```powershell
Import-Certificate -FilePath .\devfactory-ca.crt -CertStoreLocation Cert:\CurrentUser\Root
```

If the company has its own certificate authority, use a certificate from it instead: `config/Caddyfile`
explains the line to change, and nothing has to be installed on the PCs.

### 3.4 Check it

1. From a PC, open `https://devfactory.lan/healthz`. It must answer `{"ok": true, ...}` with no
   certificate warning.
2. In the extension, set `https://devfactory.lan`, click **Connect** and sign in to Foundry. With vLLM, click
   **Save the API token…** instead and paste the `DEVFACTORY_API_TOKEN` from `config/devfactory.env`.
3. Ask something about an open file.

### 3.5 The model with vLLM

Only if you use your own models. On the machine with the GPU (Linux, with Docker and the *NVIDIA Container
Toolkit*):

```bash
docker run -d --name vllm --restart unless-stopped --gpus all --ipc=host -p 8000:8000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen3-8B --served-model-name coder \
  --max-model-len 32768 --reasoning-parser qwen3 \
  --api-key <long-key>
```

The model is an example: choose one that fits in the GPU's memory. Then, in DevFactory:

```text
DEVFACTORY_PROVIDER=vllm
DEVFACTORY_VLLM_URL=http://<vllm-server>:8000/v1
VLLM_API_KEY=<long-key>
DEVFACTORY_MODEL_STRONG=coder
```

- **Context.** `--max-model-len` is the room shared by what you send and the answer. With 32768 tokens, the
  template's limits are right (`DEVFACTORY_MAX_CONTEXT_CHARS=60000` and `DEVFACTORY_MAX_OUTPUT_TOKENS=8000`). With
  another context, change them in proportion.
- **Models that reason** (Qwen3, DeepSeek-R1). Always set their `--reasoning-parser`: it separates the reasoning
  from the answer, and DevFactory shows only the answer. For quicker answers from Qwen3, with no reasoning, add
  `--default-chat-template-kwargs '{"enable_thinking": false}'`.
- **Network.** The code travels unencrypted between DevFactory and vLLM if the address is `http://`. Put them on
  the same machine or on a private network, or put HTTPS in front of vLLM. Do not open port 8000 to the rest of the
  network: the key only protects the `/v1` paths.
- **On the same machine as DevFactory with Docker**, the address is `http://host.docker.internal:8000/v1`.

## 4. Who can use it: authentication modes

**With vLLM**, always use `DEVFACTORY_FOUNDRY_AUTH=service`: there is nobody to sign in with, and each developer
saves the `DEVFACTORY_API_TOKEN` in their extension. Since everyone shares it, the server cannot tell them apart:
**everyone sees everyone's full tasks**. If someone leaves the team, change the token.

**With Foundry**, `DEVFACTORY_FOUNDRY_AUTH` decides whose permissions are used:

| Mode | Who can call | Foundry secret on the server | When |
|---|---|---|---|
| `user` | Developers, each with their own Foundry sign-in | **None** | Recommended. The value in the template |
| `mixed` | Developers and, with `DEVFACTORY_API_TOKEN`, the GitHub Actions runner | The service application's, in `config/devfactory.env` | If you want automatic reviews |
| `service` | Anyone with `DEVFACTORY_API_TOKEN` | The service application's | Tests, or servers with no people |

In `user` mode the server checks each token with Foundry, uses it for that request and never writes it
anywhere. Foundry sees each person's usage, and each developer sees only their own tasks.

An unattended process cannot sign in through a browser, so GitHub Actions always needs a stored
credential. In `mixed` mode it lives in one file on the server, readable only by root, and never on GitHub
or the PCs.

## 5. GitHub Actions: reviews and pull requests

Optional. The runner goes out to GitHub to collect work, so no port has to be opened to the Internet.

> Use it only with **private** repositories. A self-hosted runner executes whatever the workflows say.

With vLLM, skip steps 1 and 2: the `service` mode already works for the runner.

1. In Foundry, ask for a service application (*client credentials*) with the
   `api:use-language-models-execute` permission.
2. In `config/devfactory.env`, set `DEVFACTORY_FOUNDRY_AUTH=mixed`, `FOUNDRY_CLIENT_ID` and
   `FOUNDRY_CLIENT_SECRET`.
3. On GitHub: **Settings → Actions → Runners → New self-hosted runner**, and copy the registration token.
   It lasts one hour.
4. In `config/runner.env`, set `RUNNER_URL` (the repository or the organization) and `RUNNER_TOKEN`.
5. Run `sudo ./scripts/install.sh --with-runner`. Afterwards you can delete `RUNNER_TOKEN`.
6. Copy the workflows you want from `server/deploy/github/workflows/` to `.github/workflows/` in your
   repository.

| Workflow | When it runs | Result |
|---|---|---|
| `devfactory-review.yml` | When a pull request is opened or updated. Not for drafts or forks | A comment with the summary, and comments on the affected lines |
| `devfactory-propose.yml` | By hand: **Actions → DevFactory - proponer → Run workflow** | A `devfactory/<number>` branch and a draft pull request |

Good to know:

- They need **no secrets on GitHub**: the runner already has the server's address and token.
- To create pull requests, turn on **Settings → Actions → General → Allow GitHub Actions to create and
  approve pull requests**.
- GitHub does not start other workflows for pull requests created with its default token, so the CI will
  not run on them by itself. To change that, use a GitHub App token; the workflow's comments say where.

## 6. Settings reference

On a server they go in `config/devfactory.env`; on your PC, in `server/.env`. After changing them, run
`docker compose up -d` in `server/deploy`.

### vLLM

| Variable | Default | What it does |
|---|---|---|
| `DEVFACTORY_PROVIDER` | `mock` | `vllm` |
| `DEVFACTORY_VLLM_URL` | `http://127.0.0.1:8000/v1` | vLLM's address. If `/v1` is missing, it is added |
| `VLLM_API_KEY` | | vLLM's key (`--api-key`), if it has one |
| `DEVFACTORY_MODEL_STRONG` | | Name of the model vLLM serves (`--served-model-name`) |
| `DEVFACTORY_MODEL_FAST` | the strong one | Another model of the same vLLM for documentation and translations |
| `DEVFACTORY_FOUNDRY_AUTH` | `service` | Leave it as `service` |

### Foundry

| Variable | Default | What it does |
|---|---|---|
| `DEVFACTORY_PROVIDER` | `mock` | `foundry`; `mock` is the simulated model |
| `DEVFACTORY_FOUNDRY_URL` | | `https://<company>.palantirfoundry.com` |
| `DEVFACTORY_FOUNDRY_API` | `openai` | `openai` for GPT models, `anthropic` for Claude |
| `DEVFACTORY_MODEL_STRONG` | | RID of the model for code, tests and reviews |
| `DEVFACTORY_MODEL_FAST` | the strong one | RID of the model for documentation and translations |
| `DEVFACTORY_FOUNDRY_AUTH` | `service` | `user`, `mixed` or `service` (see [section 4](#4-who-can-use-it-authentication-modes)) |
| `DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID` | | Client id of the public application |
| `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI` | `http://127.0.0.1:51789/callback` | Must match the application's |
| `DEVFACTORY_FOUNDRY_OAUTH_SCOPES` | `api:use-language-models-execute api:admin-read offline_access` | Permissions requested at sign-in |
| `DEVFACTORY_FOUNDRY_WHOAMI_PATH` | `/api/v2/admin/users/getCurrent` | Path used to check each token |
| `FOUNDRY_CLIENT_ID`, `FOUNDRY_CLIENT_SECRET` | | Service application, only with `mixed` or `service` |
| `FOUNDRY_TOKEN` | | A personal token, only for a quick test in `service` mode |

The code also accepts the providers `openai`, `azure` and `anthropic`. They are not part of this
project's architecture and are not covered here.

### Server and limits

| Variable | Default | What it does |
|---|---|---|
| `DEVFACTORY_ENABLED` | `true` | `false` rejects new work without stopping the server |
| `DEVFACTORY_API_TOKEN` | | Token for the runner and the command line; 24 characters or more. `install.sh` generates it |
| `DEVFACTORY_HOST`, `DEVFACTORY_PORT` | `127.0.0.1`, `8080` | Listening address. Docker sets its own |
| `DEVFACTORY_DATA_DIR` | `workspace/devfactory` | Folder of the full tasks. In Docker, `DEVFACTORY_DATA` in `.env` |
| `DEVFACTORY_ASSIST_CONCURRENCY` | `4` | Assistant requests at the same time |
| `DEVFACTORY_MAX_REQUEST_BYTES` | `4000000` | Largest request |
| `DEVFACTORY_MAX_CONTEXT_CHARS` | `400000` | Characters of all the files in a request |
| `DEVFACTORY_MAX_OUTPUT_TOKENS` | `16000` | Longest model answer. `0` sets no limit |
| `DEVFACTORY_MAX_TOKENS_PER_JOB` | `600000` | Token ceiling per request or task |
| `DEVFACTORY_REQUEST_TIMEOUT` | `1800` | Seconds to wait for the model |
| `DEVFACTORY_REASONING_EFFORT` | | Reasoning level, if the model accepts one |
| `HTTPS_PROXY`, `NO_PROXY` | | Corporate proxy |

### Full tasks

| Variable | Default | What it does |
|---|---|---|
| `DEVFACTORY_DOC_LANGUAGE` | `es` | Language of the documentation it writes |
| `DEVFACTORY_TRANSLATE_TO` | `en` | Translations, separated by commas: `es en fr de it pt ca eu gl nl pl ja zh` |
| `DEVFACTORY_MAX_FIX_ROUNDS` | `2` | Correction rounds when the tests fail |
| `DEVFACTORY_SANDBOX` | `off` | `off`, `docker` or `local` (see [section 7](#7-full-tasks-and-the-sandbox)) |
| `DEVFACTORY_SANDBOX_IMAGE` | `devfactory-sandbox:latest` | Image where the tests run |
| `DEVFACTORY_SANDBOX_TIMEOUT` | `180` | Seconds the tests may take |

## 7. Full tasks and the sandbox

A full task creates a **new Python program** from a description: an analyst writes the requirements, a
programmer writes the code, three testers write unit, integration and end-to-end tests, and two writers
and a translator write the documentation. The result is a zip:

```text
task.txt       requirements and acceptance criteria. Read it first, the assumptions above all
report.txt     status, rounds, tokens used and the tests' output
project/       code, tests and documentation
```

| Status | Meaning |
|---|---|
| `passed` | The generated tests pass. Review it anyway: a model wrote both the code and the tests |
| `tests_failed` | The correction rounds ran out |
| `not_executed` | The sandbox is off: the tests were written but not run |

Running code written by a model is risky, so by default it is not run. With
`sudo ./scripts/install.sh --with-sandbox` the tests run in throwaway containers with no network, a
read-only disk and limited memory, processor and time.

> The sandbox gives the API access to Docker, **which amounts to root on the server**. Turn it on only on a
> dedicated machine. Without it, everything in the extensions keeps working; only the full tasks' tests are
> not run.

## 8. Command line and other clients

Installing the server also gives you the `devfactory` command:

| Command | What it does |
|---|---|
| `devfactory serve` | Starts the server |
| `devfactory run "<task>"` | Runs a full task on this PC, with no server |
| `devfactory submit "<task>" --wait` | Sends it to a server, waits and downloads the result |
| `devfactory status <id>` | Shows a task |
| `devfactory fetch <id>` | Downloads a finished task |

Before any of them, `--env-file <file>` loads the settings from a file. `submit`, `status` and `fetch` use
`DEVFACTORY_URL` and `DEVFACTORY_API_TOKEN`, so the server must be in `mixed` or `service` mode.

With no Python installed: `server/clients/devfactory.ps1` does the same as `submit --wait` in PowerShell,
and `server/clients/devfactory.http` has example calls for the Visual Studio HTTP editor.

## 9. HTTP API

All routes except `/healthz` and `/v1/info` need `Authorization: Bearer <token>`.

| Route | Send | Returns |
|---|---|---|
| `GET /healthz` | | Whether it is running and how many tasks are waiting |
| `GET /v1/info` | | Authentication mode, how to sign in and what it supports |
| `GET /v1/whoami` | | Your user and the models |
| `POST /v1/assist/ask` | `question`, `files`, `selection` | `answer`, `tokens` |
| `POST /v1/assist/ask/stream` | The same | The answer as it is written, one JSON object per line |
| `POST /v1/assist/propose` | `instruction`, `kind`, `files`, `selection`, `history` | `summary`, `changes`, `tokens` |
| `POST /v1/assist/review` | `diff`, `request`, `files` | `summary`, `findings`, `tokens` |
| `POST /v1/jobs` | `prompt`, `languages` | The `id` of the queued task |
| `GET /v1/jobs` | | Your latest 50 tasks |
| `GET /v1/jobs/{id}` | | Status, progress and result |
| `POST /v1/jobs/{id}/cancel` | | Cancels it |
| `GET /v1/jobs/{id}/artifacts.zip` | | The result |

`kind` is `edit`, `tests`, `fix`, `refactor` or `document`. Each file is
`{"path": "src/Calc.cs", "content": "..."}`, up to 60 per request. An example, with the server running on
your PC in simulated mode:

```powershell
$body = @{ question = "What does it do?"; files = @(@{ path = "a.py"; content = "print(1)" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:8080/v1/assist/ask -ContentType "application/json" -Body $body
```

| Error | Meaning |
|---|---|
| 400 | The request is not valid; the message says why |
| 401 | Sign-in missing, expired or rejected |
| 403 | Foundry does not let that user use the model |
| 413 | The request is too large, does not fit in the model's context or used up its tokens |
| 429 | Foundry's usage limit, vLLM is saturated, or 20 tasks already waiting |
| 502 | The model (vLLM or Foundry) failed, could not be reached, or its answer could not be used |
| 503 | The agents are switched off, or a setting is missing |

## 10. Day-to-day operation

Run these from `server/deploy`:

| Task | Command |
|---|---|
| Status | `sudo ./scripts/status.sh` |
| Logs | `sudo docker compose logs -f devfactory` (or `caddy`, `runner`) |
| Update | `sudo ./scripts/update.sh`: makes a backup, downloads the code, rebuilds and restarts |
| Back up | `sudo ./scripts/backup.sh`: leaves it in `/var/backups/devfactory` and keeps the latest 14 |
| Apply new settings | `sudo docker compose up -d` |
| Emergency stop | `sudo docker compose stop devfactory` |
| Reject new work only | `DEVFACTORY_ENABLED=false` and `sudo docker compose up -d` |

**Daily backup.** Add this line with `sudo crontab -e`:

```text
0 2 * * * /opt/devfactory/server/deploy/scripts/backup.sh
```

The backup contains the tasks, the settings (secrets included) and Caddy's certificates. Keep it as safe
as the server itself.

**Restore.** Extract `devfactory-<date>.tar`. Then extract `data.tgz` into the data folder and `config.tgz`
into `server/deploy`, and run `install.sh`. `caddy-data.tgz` goes into the `devfactory_caddy-data` volume;
without it, Caddy creates a new authority and its certificate has to be installed on the PCs again.

**Restarts.** A running task is lost and marked as failed. Tasks waiting are kept, except those of signed-in
developers: their token was only in memory, so they have to be sent again.

**Old tasks.** They are not deleted by themselves. To delete, permanently, those older than 60 days:

```bash
sudo find /var/lib/devfactory/jobs -mindepth 1 -maxdepth 1 -mtime +60 -exec rm -rf {} +
```

## 11. Security

| Risk | Protection |
|---|---|
| Someone steals Foundry's secret | In `user` mode there is none. In `mixed`, it is in one file with 600 permissions |
| Someone on the network uses the API | HTTPS and a Foundry sign-in, or the API token |
| Tokens travelling in the clear | Only Caddy opens ports, and only for HTTPS |
| A developer sees another's work | With Foundry, each one lists only their own tasks. **With vLLM there is no protection**: they share a token |
| A model proposes writing where it should not | Paths are checked on the server and again in the extension: nothing outside the repository or in `.git` |
| Malicious instructions inside the code | The agents have no tools and no access to the system: they only return text, which a person reviews |
| A workflow reaches Foundry's secret | The runner receives only the API token and has no access to Docker |
| Runaway spending | Token ceiling per request, limited concurrency and a queue of 20 tasks |

The server **refuses to start** if it listens on the network without checking who calls, or with the `local`
sandbox.

**With vLLM** on your network, the code does not leave it. **With Foundry, the code you send leaves the company's
network**, under your contract's
terms. Get the security team's approval before using it with internal code.

## 12. Troubleshooting

| Symptom | Likely cause and solution |
|---|---|
| `install.sh` stops with "Rellena config/devfactory.env" | Foundry's or vLLM's address, or the models, are not filled in |
| `DEVFACTORY_API_TOKEN (24+ characters) is required` | It listens on the network with no token. Run `install.sh` again |
| Certificate warning on a PC | Caddy's certificate is not installed on it ([section 3.3](#33-the-certificate-on-the-pcs)) |
| "The server has no Foundry application configured" | `DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID` is missing |
| Foundry's sign-in page shows a redirect error | The application's redirect address does not match `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI` |
| 401 right after signing in | The token check failed: review the `api:admin-read` permission and `DEVFACTORY_FOUNDRY_WHOAMI_PATH` |
| 403 | The user has no access to that model in Foundry |
| 502 "Foundry could not be reached" | No outgoing connection. Check the firewall or set `HTTPS_PROXY` |
| 502 "The model server could not be reached" | vLLM is stopped or the address is wrong. From the server: `curl http://<vllm-server>:8000/health` |
| 502 "The model server does not have that model" | `DEVFACTORY_MODEL_STRONG` does not match `--served-model-name`. vLLM lists them in `/v1/models` |
| 502 "The model server rejected this server's key" | `VLLM_API_KEY` is not the `--api-key` one |
| 413 "does not fit in the model's context" | Send fewer files, lower `DEVFACTORY_MAX_OUTPUT_TOKENS` or raise `--max-model-len` in vLLM |
| The answer includes the model's reasoning | `--reasoning-parser` is missing in vLLM |
| 502 "The model's answer could not be used" | The answer was cut off. Send fewer files or raise `DEVFACTORY_MAX_OUTPUT_TOKENS` |
| "Install the extra" | Claude models need the `anthropic` extra: `pip install -e ".[anthropic]"` (already in the Docker image) |
| The workflow stays in *Queued* | The runner is stopped or lacks the `devfactory` label: **Settings → Actions → Runners** |

## 13. What has been tested

| Piece | Status |
|---|---|
| API, authentication, limits and tasks | Automated tests with the simulated model and a simulated Foundry |
| Review and pull request from GitHub Actions | Automated tests against the real API and a simulated GitHub |
| Docker files, workflows and scripts | Checked for consistency and syntax. **Not yet run on a machine with Docker** |
| vLLM | Automated tests against a simulated server with the same API. **Not tested yet with a real vLLM** |
| A real Foundry | **Not tested yet**: it needs the applications described in the Palantir Foundry manual |

Do the first installation on a test machine and follow [section 3.4](#34-check-it) before opening it to the
team. To run the tests: `.\dev.ps1 test server`.
