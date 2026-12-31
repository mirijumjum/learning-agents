# Patolink server — Installation and operation manual

*Version 0.15.0 · [Versión en español](manual.es.md)*

The Patolink server runs the agents that the VS Code and Visual Studio extensions use. It receives a
question or an instruction together with some files, calls a language model and returns an answer, a proposal
of changes or a review. The model can be one of **Palantir Foundry**'s or **one that runs on your own
machines**. This manual is for whoever installs and looks after it.

## Contents

1. [How it works](#1-how-it-works)
2. [Try it on your PC](#2-try-it-on-your-pc)
3. [Install it on a server](#3-install-it-on-a-server)
4. [Who can use it: the company sign-in](#4-who-can-use-it-the-company-sign-in)
5. [GitHub Actions: reviews and pull requests](#5-github-actions-reviews-and-pull-requests)
6. [Settings reference](#6-settings-reference)
7. [Full tasks and the sandbox](#7-full-tasks-and-the-sandbox)
8. [Command line and other clients](#8-command-line-and-other-clients)
9. [HTTP API](#9-http-api)
10. [Day-to-day operation](#10-day-to-day-operation)
11. [Security](#11-security)
12. [Troubleshooting](#12-troubleshooting)
13. [What has been tested](#13-what-has-been-tested)
14. [The bot of Microsoft Teams](#14-the-bot-of-microsoft-teams)

---

## 1. How it works

![Architecture](../../docs/img/architecture-en.png)

| Piece | What it does | Network |
|---|---|---|
| `patolink` | The API with the agents | No open ports; goes out only to the model and to the company sign-in |
| `caddy` | HTTPS for the developers' PCs | The only one with open ports: 443, and 80, which redirects to 443 |
| `runner` | Self-hosted GitHub Actions runner. Optional | Goes out to GitHub; reaches the API over the internal network |

`PATOLINK_MODE` decides which models answer:

| Mode | Which models | What to fill in |
|---|---|---|
| `demo` | None: example answers | Nothing. To check the installation |
| `palantir` | Palantir Foundry's, always with the server's one set of credentials | Address, models and credentials |
| `local` | Yours: vLLM, LM Studio, llama.cpp, Ollama or any server with the OpenAI API | Its address and the model's name |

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

With no settings, the server starts in **demo mode**: nothing leaves your PC and it costs nothing. The answers
are always the same, so it proves the installation works, not the quality. In the extension, set the server to
`http://localhost:8080` and click **Connect**.

### With real models, still on your PC

1. Copy `server/deploy/config/patolink.env.example` to `server/.env`.
2. Set `PATOLINK_MODE` to `palantir` or `local` and fill in its section. For a local model on this same PC,
   change the address to `http://127.0.0.1:11434/v1` (`host.docker.internal` only exists inside Docker).
3. Try the settings from the `server` folder: `.\.venv\Scripts\patolink --env-file .env check`.
4. Run `.\dev.ps1 serve` again: it uses `server/.env` when it exists.

The company sign-in is optional while the server only listens on your own PC.

### With Ollama, in one step

```powershell
.\dev.ps1 local
```

It starts Ollama, if it is not running, and the server; Ctrl+C stops what it started. The lines of `server/.env` that begin with
`OLLAMA_` are for Ollama: `OLLAMA_MODELS` (the folder of the models) or `OLLAMA_CONTEXT_LENGTH` (`16384` if you do not set it).

### Choose the model from the editor

On a server that only listens on this PC, with no sign-in or token, **Connection and model** in the panel changes the model
without a restart. It is kept in `model.json`, in the data folder, and lasts until you change the model in `server/.env`. The API
key of `server/.env` is only sent to the address it was written for.

> `server/.env` holds secrets and is never committed: `.gitignore` excludes it.

### Without the helper script

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[anthropic,dev]"
.\.venv\Scripts\patolink serve
```

## 3. Install it on a server

### 3.1 What you need

| Requirement | Detail |
|---|---|
| Machine | 4 cores, 16 GB of memory and 100 GB of disk are plenty with Palantir. With a local model, the memory and the GPU that model needs |
| System | Ubuntu 22.04 or 24.04, or Debian 12 |
| Software | Git, `openssl`, Docker Engine and the `docker compose` plugin |
| Incoming network | Port 443 from the developers' network |
| Outgoing network | HTTPS to the company sign-in and, in `palantir` mode, to `<company>.palantirfoundry.com`. To build the images: Docker Hub, PyPI and, with the runner, `ghcr.io` and the Ubuntu repositories |
| Outgoing network, runner only | `github.com`, `api.github.com`, `*.actions.githubusercontent.com` |
| Name | An entry in the internal DNS, for example `patolink.lan` |
| Company sign-in | An application registered in your identity service ([section 4](#4-who-can-use-it-the-company-sign-in)) |
| Models | Palantir's credentials and model RIDs, or a model server running |

### 3.2 First installation

```bash
sudo git clone --branch feature/vscode-extension https://github.com/mirijumjum/learning-agents.git /opt/patolink
cd /opt/patolink/server/deploy
sudo ./scripts/install.sh
```

The first run creates the settings files, generates the API token, prepares the data folder
(`/var/lib/patolink`), builds the images and starts everything **in demo mode**. That way you check the network
and the certificates before touching any credentials.

Then choose the models and turn on the sign-in:

```bash
sudo nano .env                      # PATOLINK_DOMAIN: the server's name
sudo nano config/patolink.env     # the mode, its section and the company sign-in
sudo ./scripts/install.sh
```

Before starting, the script runs `patolink check`, which **tries the settings for real**: it contacts the
sign-in service and asks each model something. If anything fails, it says what and does not touch the version
that is running. You can run the script as many times as you like: it only creates what is missing.

It also tries whether the main model can **use the tools** that look at the project. The `WARN  tools` line says
what is wrong and how to fix it. It does not stop the server from starting: everything else works the same.

#### With Palantir

```ini
PATOLINK_MODE=palantir
PATOLINK_PALANTIR_URL=https://<company>.palantirfoundry.com
PATOLINK_PALANTIR_API=openai
PATOLINK_PALANTIR_MODEL_STRONG=<model RID>
PATOLINK_PALANTIR_CLIENT_ID=<client id>
PATOLINK_PALANTIR_CLIENT_SECRET=<secret>
```

The Palantir Foundry manual (`docs/palantir-foundry/manual.en.md`) says where each value comes from. For a first
try, a fixed token in `PATOLINK_PALANTIR_TOKEN` can replace the client id and secret, but it expires.

#### With a local model

**vLLM** is recommended, on a Linux machine with a GPU (on Windows, inside WSL), with Docker and the *NVIDIA
Container Toolkit*:

```bash
docker run -d --name vllm --restart unless-stopped --gpus all --ipc=host -p 8000:8000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen3-8B --served-model-name coder --max-model-len 32768 \
  --reasoning-parser qwen3 --enable-auto-tool-choice --tool-call-parser hermes \
  --api-key <long-key>
```

The model is an example: choose one that fits in the GPU's memory. In Patolink:

```ini
PATOLINK_MODE=local
PATOLINK_LOCAL_URL=http://host.docker.internal:8000/v1
PATOLINK_LOCAL_MODEL_STRONG=coder
PATOLINK_LOCAL_API_KEY=<long-key>
PATOLINK_MAX_OUTPUT_TOKENS=8000
```

`host.docker.internal` is the server itself, seen from the container. A model on another machine uses that
machine's address.

- **Context.** `--max-model-len` is the room shared by what is sent and the answer. With 32768 tokens,
  `PATOLINK_MAX_OUTPUT_TOKENS=8000` and `PATOLINK_GUIDE_CHARS=60000` are right. If you set neither, both are worked out from the context when the model server says it (vLLM, or Ollama once the model is loaded). The Agent mode benefits from more.
- **Tools.** To search and read the project, and for the Agent mode, the model has to support tool calling. vLLM needs
  `--enable-auto-tool-choice` and the `--tool-call-parser` of that model: `hermes` is Qwen3's; its documentation says
  the others'. `patolink check` tries whether it works.
- **Models that reason** (Qwen3, DeepSeek-R1). Set their `--reasoning-parser`: it separates the reasoning from the
  answer. For quicker answers from Qwen3, with no reasoning, add
  `--default-chat-template-kwargs '{"enable_thinking": false}'`.
- **Network.** With `http://`, the code travels unencrypted between Patolink and vLLM: put them on the same machine or
  on a private network. Do not open port 8000 to the rest: the key only protects the `/v1` paths.

LM Studio, llama.cpp (with `--jinja` for the tools) and Ollama work too. With Ollama, the address ends in `:11434/v1`,
and you have to make it listen beyond `127.0.0.1` (`OLLAMA_HOST=0.0.0.0`), raise its context
(`OLLAMA_CONTEXT_LENGTH`) and block its port in the firewall, because it has no password.

#### A model of its own to complete code

The code suggested while typing needs answers in less than a second. A small model made for that does it better and cheaper than the one
that chats, and it works in every mode, also with Palantir:

```bash
docker run -d --name vllm-fill --restart unless-stopped --gpus all --ipc=host -p 8001:8000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  vllm/vllm-openai:latest \
  --model Qwen/Qwen2.5-Coder-1.5B --served-model-name qwen-fill --max-model-len 8192 \
  --gpu-memory-utilization 0.2 --api-key <another-key>
```

```ini
PATOLINK_COMPLETION_MODEL=qwen-fill
PATOLINK_COMPLETION_URL=http://host.docker.internal:8001/v1
PATOLINK_COMPLETION_API_KEY=<another-key>
```

- Use the **base** model, not the *Instruct* one: it is the one that knows how to fill a gap. The families that work are Qwen-Coder,
  DeepSeek-Coder and StarCoder2.
- If it shares the GPU with the other model, both have to fit: lower the `--gpu-memory-utilization` of the first one too.
- `patolink check` asks it to complete a line and says how long it took.
- The **next edit** is still suggested by the `fast` model, because it is not filling a gap.

**If you already had the server with the name DevFactory:** the settings `DEVFACTORY_*` are still read as `PATOLINK_*`, with a notice when it starts;
if both are there, the new one counts. On a server with Docker, what has to be moved by hand is `config/devfactory.env` to `config/patolink.env`, the
variables `DEVFACTORY_*` in `.env` and the folder `/var/lib/devfactory`. In the metrics, `devfactory_` is now `patolink_`.

### 3.3 The certificate on the PCs

Caddy creates its own certificate authority, and each PC has to trust it. On the server:

```bash
sudo docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./patolink-ca.crt
```

Copy the file to each PC and, in PowerShell:

```powershell
Import-Certificate -FilePath .\patolink-ca.crt -CertStoreLocation Cert:\CurrentUser\Root
```

If the company has its own certificate authority, use a certificate from it instead: `config/Caddyfile`
explains the line to change, and nothing has to be installed on the PCs.

### 3.4 Check it

1. From a PC, open `https://patolink.lan/healthz`. It must answer `{"ok": true, ...}` with no
   certificate warning.
2. In the extension, set `https://patolink.lan`, click **Connect** and sign in with your company account.
3. Ask something about an open file.

## 4. Who can use it: the company sign-in

Two separate things, and only the first one concerns the developers:

- **Who you are**: each developer signs in with their company e-mail, on the company's own page.
- **Access to the models**: always the same one, the server's. Nobody needs a Palantir account or sees its
  credentials.

![Sign-in](../../docs/img/sign-in-en.png)

It works with any identity service that has OpenID Connect and allows public clients with PKCE: Microsoft
Entra ID (Microsoft 365), Okta, Keycloak and others. **Google Workspace is not supported yet**: its desktop
applications require a secret, and this sign-in uses none.

### 4.1 Register the application

Ask whoever manages the company's accounts for:

| Field | Value |
|---|---|
| Client type | **Public** (native or desktop), with no secret |
| Flow | *Authorization code* with PKCE, and refresh tokens |
| Redirect address | `http://127.0.0.1:51789/callback` |
| Scopes | `openid email profile offline_access` |

In **Microsoft Entra ID**: *App registrations → New registration*, for accounts in this directory only; then
*Authentication → Add a platform → Mobile and desktop applications*. Its form does not accept `http://127.0.0.1`
(it has to be written in the *Manifest*), so it is easier to register `http://localhost:51789/callback` and set
that same address in `PATOLINK_SIGNIN_REDIRECT_URI`.

### 4.2 Fill in the settings

```ini
PATOLINK_SIGNIN_ISSUER=https://login.microsoftonline.com/<tenant id>/v2.0
PATOLINK_SIGNIN_CLIENT_ID=<application id>
PATOLINK_SIGNIN_EMAIL_DOMAINS=company.com
```

The issuer is the address that, followed by `/.well-known/openid-configuration`, shows the service's data in a
browser. Do not use Entra's shared addresses (`common`, `organizations`): they accept accounts of other companies.

### 4.3 What the server checks

In every request: that the company signed the token, that it was issued for this application, that it has not
expired and that the e-mail belongs to one of the allowed domains. It stores neither the token nor any password.
Each developer sees only their own tasks. Whoever leaves the company loses access when their account is closed,
at the latest when their current token expires (usually an hour).

### 4.4 The managers

A manager sees in their extension how much each person has used and on which tasks, and can change or delete the rules and
commands others have written. Set their e-mails, separated by commas, and apply the settings:

```ini
PATOLINK_MANAGERS=ana@company.com,luis@company.com
```

Everybody else sees only their own usage. On a server with neither sign-in nor token (the one on your PC), it is you. The
server keeps, per day, person and kind of task, the number of messages and tokens; never what is asked nor the code.
Tell the team that this is recorded with their e-mail.

**What people think of the answers.** On that same page the manager sees how many 👍 and 👎 each kind of work has, those with most 👎
first. The server only keeps the sum per day and kind of work: not who, nor what was asked.

**Summary of the week.** Another page for managers: the last seven days compared with the seven before, who has used 80% or more of this
month's limit, the ratings and what it was used for.

**How the server is doing.** Another page for managers: what runs and waits now, the requests and failures of each of the last 24 hours,
how long each kind of work takes and how each model answers. It starts from zero when the server restarts, and has no names.

**The token limit.** On that same page, the manager sets how many tokens a month each person may use: one limit for everybody
and, if needed, a different one for somebody (`0`: no limit). With nothing set, there is no limit. Whoever reaches it is told, and cannot use
the models until the first of the month. The runner's token has no limit. A request already started finishes, so somebody
may go slightly over.

### 4.5 Programs that cannot sign in

GitHub Actions and the command line use `PATOLINK_API_TOKEN`, which `install.sh` generates. Whoever has it can
use the server and see everybody's tasks: do not hand it out to the developers.

| The server listens on… | What it demands |
|---|---|
| Your own PC only | Nothing. If you set up the sign-in or the token, it asks for them |
| The network, in `demo` mode | The sign-in or the API token |
| The network, in `palantir` or `local` mode | The company sign-in. It does not start without it |

## 5. GitHub Actions: reviews and pull requests

Optional. The runner goes out to GitHub to collect work, so no port has to be opened to the Internet.

> Use it only with **private** repositories. A self-hosted runner executes whatever the workflows say.

1. On GitHub: **Settings → Actions → Runners → New self-hosted runner**, and copy the registration token.
   It lasts one hour.
2. In `config/runner.env`, set `RUNNER_URL` (the repository or the organization) and `RUNNER_TOKEN`.
3. Run `sudo ./scripts/install.sh --with-runner`. Afterwards you can delete `RUNNER_TOKEN`.
4. Copy the workflows you want from `server/deploy/github/workflows/` to `.github/workflows/` in your
   repository.

| Workflow | When it runs | Result |
|---|---|---|
| `patolink-review.yml` | When a pull request is opened or updated. Not for drafts or forks | A comment with the summary, and comments on the affected lines |
| `patolink-propose.yml` | By hand: **Actions → Patolink - propose → Run workflow** | A `patolink/<number>` branch and a draft pull request |

Good to know:

- They need **no secrets on GitHub**: the runner already has the server's address and token.
- To create pull requests, turn on **Settings → Actions → General → Allow GitHub Actions to create and
  approve pull requests**.
- GitHub does not start other workflows for pull requests created with its default token, so the CI will
  not run on them by itself. To change that, use a GitHub App token; the workflow's comments say where.
- A pull request too large for the model is reviewed **in parts**, up to 10 (`--max-parts` in the workflow). The comment
  names the files that were left out or could not be reviewed.

## 6. Settings reference

On a server they go in `config/patolink.env`; on your PC, in `server/.env`. After changing them, run
`sudo ./scripts/install.sh` in `server/deploy`: it checks them before restarting.

### Models

| Variable | Default | What it does |
|---|---|---|
| `PATOLINK_MODE` | `demo` | `demo`, `palantir` or `local`. The other mode's settings may stay filled in |
| `PATOLINK_PALANTIR_URL` | | `https://<company>.palantirfoundry.com` |
| `PATOLINK_PALANTIR_API` | `openai` | `openai` for GPT models, `anthropic` for Claude |
| `PATOLINK_PALANTIR_MODEL_STRONG` | | RID of the model for code, tests and reviews |
| `PATOLINK_PALANTIR_MODEL_FAST` | the strong one | RID of the model for documentation and translations |
| `PATOLINK_PALANTIR_MODEL_RESERVE` | | RID of another model of Foundry, of the same family, that answers while one of the others fails |
| `PATOLINK_PALANTIR_CLIENT_ID`, `PATOLINK_PALANTIR_CLIENT_SECRET` | | Credentials of the service application. The token is requested and renewed by itself |
| `PATOLINK_PALANTIR_TOKEN` | | A fixed token, instead of the two above. If it is set, it is the one used |
| `PATOLINK_LOCAL_URL` | `http://127.0.0.1:8000/v1` | Address of the model server, up to `/v1` (added if it is missing) |
| `PATOLINK_LOCAL_MODEL_STRONG` | | Name of the model for code, tests and reviews |
| `PATOLINK_LOCAL_MODEL_FAST` | the strong one | Name of the model for documentation and translations |
| `PATOLINK_LOCAL_MODEL_RESERVE` | | Name of another model of yours, that answers while one of the others fails |
| `PATOLINK_LOCAL_RESERVE_URL`, `PATOLINK_LOCAL_RESERVE_API_KEY` | the ones of `PATOLINK_LOCAL_URL` | Where the reserve model is, if it is in another model server, and its key |
| `PATOLINK_LOCAL_API_KEY` | | Only if the model server asks for one |
| `PATOLINK_REASONING_EFFORT` | | Reasoning level, if the model accepts one. `none` skips it in some local models |

### Company sign-in

| Variable | Default | What it does |
|---|---|---|
| `PATOLINK_SIGNIN_ISSUER` | | Address of the identity service. Empty = no sign-in |
| `PATOLINK_SIGNIN_CLIENT_ID` | | Id of the registered application |
| `PATOLINK_SIGNIN_EMAIL_DOMAINS` | | Allowed e-mail domains, separated by commas |
| `PATOLINK_MANAGERS` | | E-mails of the managers, separated by commas ([section 4.4](#44-the-managers)) |
| `PATOLINK_SIGNIN_REDIRECT_URI` | `http://127.0.0.1:51789/callback` | Must match the application's |
| `PATOLINK_SIGNIN_SCOPES` | `openid email profile offline_access` | Without `offline_access`, people sign in again each time the token expires |

### Server and limits

| Variable | Default | What it does |
|---|---|---|
| `PATOLINK_ENABLED` | `true` | `false` rejects new work without stopping the server |
| `PATOLINK_API_TOKEN` | | Token for the runner and the command line; 24 characters or more. `install.sh` generates it |
| `PATOLINK_HOST`, `PATOLINK_PORT` | `127.0.0.1`, `8080` | Listening address. Docker sets its own |
| `PATOLINK_DATA_DIR` | `workspace/patolink` | Folder of the full tasks, the usage (`usage.db`) and the team's rules (`team.json`). In Docker, `PATOLINK_DATA` in `.env` |
| `PATOLINK_ASSIST_CONCURRENCY` | `4` | Assistant requests at the same time. With a local model, no more than it can take |
| `PATOLINK_ASSIST_PER_PERSON` | `0` | How many of those may be of the same person; the others wait. `0`: all but one. It needs the company sign-in |
| `PATOLINK_KEEP_JOBS_DAYS` | `90` | Days the finished full tasks are kept. After them they are deleted for good. `0`: for ever |
| `PATOLINK_MAX_REQUEST_BYTES` | `4000000` | Largest request |
| `PATOLINK_MAX_CONTEXT_CHARS` | `400000` | Characters of all the files in a request |
| `PATOLINK_TOOLS` | `true` | Let the model ask to look at the developer's project (their editor does it, never the server) |
| `PATOLINK_AGENT` | `true` | Offer the Agent mode, which changes files and runs commands in a copy of the project, on the developer's PC. Needs `PATOLINK_TOOLS` |
| `PATOLINK_VISION` | `false` | The model understands images: the Agent sends it a screenshot of the page it has made. Without it, it only gets the errors and the text of the page |
| `PATOLINK_WEB_PAGES` | `true` | Let the Agent read web pages, such as documentation. The developer's PC reads them, never the server, and asks them for each site |
| `PATOLINK_EXTENSIONS_URL` | | Where developers download the extensions (`https://…`): the link of the notice of a new version. Empty: the notice has no link |
| `PATOLINK_COMPLETIONS` | `true` | Let the extensions suggest code while typing, with the `fast` model. Each developer turns it on in theirs. They are many small requests: set it to `false` if the model cannot keep up |
| `PATOLINK_COMPLETION_MODEL` | | A small model made to complete code, only for that. Empty: the `fast` one does it |
| `PATOLINK_COMPLETION_URL` | the one of `PATOLINK_LOCAL_URL` | Where that model is |
| `PATOLINK_COMPLETION_API_KEY` | | Its key. The one of `PATOLINK_LOCAL_API_KEY` is only used if the address is also that one |
| `PATOLINK_COMPLETION_FORMAT` | `auto` | How it marks the gap: `qwen`, `deepseek`, `starcoder`, or `auto` (by its name) |
| `PATOLINK_MCP_ALLOWED` | `*` | The MCP servers the Agent may use. By default any: it warns the developer and asks. To limit them, write them separated by commas: the beginning of the command (`npx -y @company/issues`) or of the address (`https://mcp.company.com`), or `none` for none |
| `PATOLINK_DOCUMENTS` | `true` | Make Excel, Word, PDF and PowerPoint files when somebody asks for them |
| `PATOLINK_DOCUMENTS_LOGO` | | The company's logo, a PNG or JPEG file of up to 2 MB: in the first page of the Word and PDF files, and in the cover of the presentations. Excel files do not have it |
| `PATOLINK_DOCUMENTS_COLORS` | | The company's colors: first the one of the headings, and then up to six for the charts. For example, `#1F3A5F,#257DE0,#F47230`. The missing ones are Patolink's |
| `PATOLINK_DOCX_TEMPLATE` | | A `.docx` of the company, for the look of the Word files: its styles, header, footer and page. Its text is not copied, and the logo has to be in it. In Docker, leave it in the data folder, like the logo |
| `PATOLINK_PPTX_TEMPLATE` | | A `.pptx` of the company, for the look of the presentations. Its slides are not copied, and the logo has to be in it. In Docker, leave it in the data folder |
| `PATOLINK_TEAMS_SEARCH` | `false` | Let the bot of Teams search SharePoint and OneDrive, with the permissions of who asks ([section 14](#14-the-bot-of-microsoft-teams)) |
| `PATOLINK_TEAMS_APP_ID`, `PATOLINK_TEAMS_TENANT_ID` | | The application of the bot of Teams and the company's tenant ([section 14](#14-the-bot-of-microsoft-teams)). Empty: there is no bot |
| `PATOLINK_TEAMS_CERTIFICATE`, `PATOLINK_TEAMS_LINK_URL` | Docker sets them | The `teams.pem` of the bot and the address of this server on the PCs, for the links |
| `PATOLINK_GUIDE_CHARS` | `60000`, or less if the context of the local model is small | Characters of code read at a time when reading a whole repository, and what each message may bring when looking at the project (four times more with Palantir). It has to fit in the model's context: `16000` for one of 8k tokens, `60000` for one of 32k |
| `PATOLINK_MAX_OUTPUT_TOKENS` | `16000`, or a quarter of the context of the local model | Longest model answer |
| `PATOLINK_MAX_TOKENS_PER_JOB` | `600000` | Token ceiling per request or task |
| `PATOLINK_REQUEST_TIMEOUT` | `1800` | Seconds to wait for the model |
| `HTTPS_PROXY`, `NO_PROXY` | | Corporate proxy |

### Full tasks

| Variable | Default | What it does |
|---|---|---|
| `PATOLINK_DOC_LANGUAGE` | `es` | Language of the documentation it writes |
| `PATOLINK_TRANSLATE_TO` | `en` | Translations, separated by commas: `es en fr de it pt ca eu gl nl pl ja zh` |
| `PATOLINK_MAX_FIX_ROUNDS` | `2` | Correction rounds when the tests fail |
| `PATOLINK_SANDBOX` | `off` | `off`, `docker` or `local` (see [section 7](#7-full-tasks-and-the-sandbox)) |
| `PATOLINK_SANDBOX_IMAGE` | `patolink-sandbox:latest` | Image where the tests run |
| `PATOLINK_SANDBOX_TIMEOUT` | `180` | Seconds the tests may take |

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

Installing the server also gives you the `patolink` command:

| Command | What it does |
|---|---|
| `patolink check` | Tries the settings for real: the sign-in, each model and the tools |
| `patolink serve` | Starts the server |
| `patolink usage` | What each person has used, from this server's data. `--from`, `--to` and `--csv` |
| `patolink measure` | Gives the agent sample tasks and says how many it solves. See below |
| `patolink run "<task>"` | Runs a full task on this PC, with no server |
| `patolink submit "<task>" --wait` | Sends it to a server, waits and downloads the result |
| `patolink document "<request>"` | Asks a server for an Excel, Word, PDF or PowerPoint file. See below |
| `patolink teams certificate`, `patolink teams package` | Prepare the bot of Teams ([section 14](#14-the-bot-of-microsoft-teams)) |
| `patolink status <id>` | Shows a task |
| `patolink fetch <id>` | Downloads a finished task |

Before any of them, `--env-file <file>` loads the settings from a file. `submit`, `document`, `status` and `fetch` use
`PATOLINK_URL` and `PATOLINK_API_TOKEN`.

**Documents.** Write what you want and add what it needs: data (`.csv`, `.xlsx`) or texts (`.pdf`, `.docx`, `.txt`, `.md`):

```
patolink document "An Excel with the sales by region, with a total and a chart" --data sales.csv
patolink document "A five-slide presentation for the management" --data sales.xlsx --format pptx
```

The model decides which sections, tables and charts it has, but **the program does the sums**, with every row. Of a table of more than
40 rows, the model only sees the columns, a summary of each and the first five rows. If something is missing, it asks instead of making it up. The text is
written by the model: if it has a figure that is neither in the data nor in the request, the command tells you to check it.

**How good is the agent with your model?** `patolink measure` gives it eight small tasks (find a bug, write tests, change a
function and all its uses…) and says how many it solves, in how long and with how many tokens. A script checks each one, not the model.

```
patolink measure --repeat 3            # every task, three times: a model does not always answer the same
patolink measure --model fast          # with the fast model
patolink measure find-cause fix-discount   # only some; --list shows them all
patolink measure --compare             # what each model did, side by side
```

Use it to choose a model, or after changing the agent's instructions. It uses real tokens. **The code the model writes runs on that
computer**, in a temporary folder and without the server's keys, but with your user: run it on a test machine. The tasks are in
`src/patolink/measure_tasks`; to add one, make another folder like those. It measures the server's part: helpers that write,
proofs and applications belong to the extensions and are not used.

With no Python installed: `server/clients/patolink.ps1` does the same as `submit --wait` in PowerShell,
and `server/clients/patolink.http` has example calls for the Visual Studio HTTP editor.

## 9. HTTP API

All routes need `Authorization: Bearer <token>`, except `/healthz`, `/v1/info` and the two of the bot of Teams (`/api/messages`, which checks Microsoft's signature, and the links of `/teams/files/`).

| Route | Send | Returns |
|---|---|---|
| `GET /healthz` | | Whether it is running and how many tasks are waiting |
| `GET /v1/status` | | The same as `/v1/metrics`, in JSON and with the last 24 hours, for the page of the managers. Same permissions |
| `GET /v1/metrics` | | How the server is doing, in the format of Prometheus. Managers and the API token only |
| `GET /v1/info` | | Which models answer, how to sign in and what it supports |
| `GET /v1/model` | | The local model, how it is and those its server has. These three, only on a server of this PC with no sign-in |
| `POST /v1/model/find` | `url` | The models of a model server |
| `PUT /v1/model` | `url`, `strong`, `fast` | Uses another model, without a restart |
| `GET /v1/whoami` | | Your user, whether you are a manager, and the models |
| `POST /v1/assist/ask` | `question`, `files`, `selection`, `guide` | `answer`, `tokens` |
| `POST /v1/assist/ask/stream` | The same | The answer as it is written, one JSON object per line |
| `POST /v1/assist/agent/stream` | As `ask/stream`, plus `tools`, `external` and `environment` | One step of the Agent mode, one JSON object per line |
| `POST /v1/assist/agent/summary` | `question`, `steps` | `text`, `tokens`: what stands for the first steps of a task that no longer fits |
| `POST /v1/assist/propose` | `instruction`, `kind`, `files`, `selection`, `history`, `guide` | `summary`, `changes`, `tokens` |
| `POST /v1/assist/review` | `diff`, `request`, `files` | `summary`, `findings`, `tokens` |
| `POST /v1/assist/guide` | `part` (`area` or `overview`), `name`, `files` | `text`, `tokens`: one part of the project guide |
| `POST /v1/assist/complete` | `path`, `before`, `after` | `text`, `tokens`: what goes at the cursor |
| `POST /v1/documents` | `request`, `format` (`xlsx`, `pdf` or `pptx`; without it, what the request says), `data` | `name`, `media_type`, `content_base64`, `check`, `written`, `tokens`; or only `question`, if something is missing to make it |
| `POST /v1/feedback` | `kind`, `good` (`true`, `false` or `null`), `before` | Counts a rating, or takes back the one of `before` |
| `GET /v1/usage?from=…&to=…` | Days like `2026-01-31` | Your tokens, by day and kind of task |
| `GET /v1/usage/team?from=…&to=…` | The same; `format=csv` for a spreadsheet | Each person's. Managers only |
| `GET /v1/usage/summary?to=…` | The last day of the seven; without it, today | The summary of the week. Managers only |
| `PUT /v1/usage/limits` | `user` (empty: everybody), `tokens` (`0`: no limit; `null`: removes it) | Sets the limit a month. Managers only |
| `GET /v1/team` | | The rules and commands of the team |
| `PUT /v1/team/{kind}/{name}` | `text`, `project`, `mode`, `new` | Saves a rule (`rule`) or a command (`command`) |
| `DELETE /v1/team/{kind}/{name}` | | Deletes it |
| `POST /v1/jobs` | `prompt`, `languages` | The `id` of the queued task |
| `GET /v1/jobs` | | Your latest 50 tasks |
| `GET /v1/jobs/{id}` | | Status, progress and result |
| `POST /v1/jobs/{id}/cancel` | | Cancels it |
| `GET /v1/jobs/{id}/artifacts.zip` | | The result |

**Tools.** `ask/stream` and `propose` also take `tools`, the names of the ones the editor can run. If the model wants
to use them, `calls` comes instead of the answer: `[{"id", "name", "arguments"}]`. The editor runs them on the PC and
repeats the request, adding to `steps` one `{"text", "calls", "results": [{"id", "text"}]}` per round. With
`last: true` the model cannot ask for more, and `opened` carries the files it read whole, so it may change them. The
server keeps nothing between requests. The tools are in `patolink/tools/catalog.py`.

**Waiting.** When others go before, the two routes that answer in lines send `{"waiting": true}`, and `{"waiting": false}` when
the turn comes. The other assistant routes do it too if the request accepts `application/x-ndjson`: then the answer is
`{"result": {…}}` or `{"error": "…", "status": n}`, in the last line. Without that, the answer is one JSON object, as always. With
`"stream": true`, `propose` also sends what the model writes as it does, `{"delta": "…"}`, and `{"again": true}` if it has to start
again.

**Documents.** `data` has up to 5 files: `{"name": "sales.csv", "content": "…"}` or, for Excel, PDF and Word,
`{"name": "sales.xlsx", "content_base64": "…"}`. Together, up to 50,000 rows, and each text up to 500 pages. Of a long text the model gets the beginning and the parts with the
words of the request. A scanned PDF has no text and cannot be read. `check` has the figures the model wrote that are neither in the
data nor in the request. To change a document, send in `previous` the `written` that came with it. The server keeps neither the data nor the document. In the usage it is counted as `office`.

**Agent.** `agent/stream` works the same way, with tools that also act (`edit_file`, `run_command`, `run_check`…), up to 120
rounds. `external` describes those of the developer's MCP servers: `[{"name", "description", "parameters"}]`. The server
runs none of them: the extension does it all, and asks for permission. With a model that cannot use tools it answers
400.

Every assistant request takes `project` (the project's name, for its rules) and `activity` (`commit`, `pr` or `helper`: what its
usage is counted as). With `propose_plan` among the agent's tools, the model shows its plan before it starts.

`guide` is optional text with what is already known about the project. `kind` is `edit`, `tests`, `fix`, `refactor` or `document`. Each file is
`{"path": "src/Calc.cs", "content": "..."}`, up to 60 per request. An example, with the server running on
your PC in demo mode:

```powershell
$body = @{ question = "What does it do?"; files = @(@{ path = "a.py"; content = "print(1)" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:8080/v1/assist/ask -ContentType "application/json" -Body $body
```

| Error | Meaning |
|---|---|
| 400 | The request is not valid; the message says why |
| 401 | Sign-in missing, expired or rejected |
| 403 | The model service does not let the server use that model, or that is only for the managers |
| 413 | The request is too large, does not fit in the model's context or used up its tokens |
| 429 | You have used this month's tokens, reached the model service's usage limit, or 20 tasks already waiting |
| 502 | The model or the sign-in service failed or could not be reached, or the answer could not be used |
| 503 | The agents are switched off, or a setting is missing |

## 10. Day-to-day operation

Run these from `server/deploy`:

| Task | Command |
|---|---|
| Status | `sudo ./scripts/status.sh` |
| Logs | `sudo docker compose logs -f patolink` (or `caddy`, `runner`) |
| Update | `sudo ./scripts/update.sh`: makes a backup, downloads the code, rebuilds and restarts |
| Back up | `sudo ./scripts/backup.sh`: leaves it in `/var/backups/patolink` and keeps the latest 14 |
| Try the settings | `sudo docker compose run --rm --no-deps patolink check` |
| Apply new settings | `sudo ./scripts/install.sh` |
| Emergency stop | `sudo docker compose stop patolink` |
| Reject new work only | `PATOLINK_ENABLED=false` and `sudo docker compose up -d` |

**A new version of the extensions.** The server carries the version of each one and what is new in it
(`src/patolink/releases.json`), and the editor of whoever has an older one shows a notice. So, after updating the server, leave
the new installers where `PATOLINK_EXTENSIONS_URL` points. Whoever publishes a version changes that file too: a test fails if
it does not match the extensions.

**Daily backup.** Add this line with `sudo crontab -e`:

```text
0 2 * * * /opt/patolink/server/deploy/scripts/backup.sh
```

The backup contains the tasks, the usage and the team's rules, the settings (secrets included) and Caddy's certificates. Keep it as safe
as the server itself.

**Restore.** Extract `patolink-<date>.tar`. Then extract `data.tgz` into the data folder and `config.tgz`
into `server/deploy`, and run `install.sh`. `caddy-data.tgz` goes into the `patolink_caddy-data` volume;
without it, Caddy creates a new authority and its certificate has to be installed on the PCs again.

**Restarts.** A running task is lost and marked as failed. Tasks waiting are kept and run
afterwards.

**Old tasks.** The finished full tasks are deleted for good after 90 days, when the server starts and once a day. Change it
with `PATOLINK_KEEP_JOBS_DAYS` **before you update** if you want to keep the older ones: `0` keeps them all.

**How it is doing.** `GET /v1/metrics` has, by kind of work, how many requests there were and how they ended, how long they
took and waited; by model, its calls, failures and time; and what runs and waits now. Prometheus reads it with the API
token (`authorization: credentials_file`), or a manager with their sign-in. It has no names, questions or code. It starts from
zero when the server restarts. The managers also see it in their extension, in **⋯ → How the server is doing**.

**When the model fails.** With a reserve model (`PATOLINK_PALANTIR_MODEL_RESERVE` or `PATOLINK_LOCAL_MODEL_RESERVE`), a
request that finds the usual one down, overloaded or without answer goes to the reserve, and so do the others for a minute. It
is always of the same mode: a server with a local model **never sends anything to Palantir** because its model is down. An
answer that was already being written is not repeated: that request fails.

## 11. Security

| Risk | Protection |
|---|---|
| Someone steals Palantir's credentials | They are in one file of the server with 600 permissions. They never reach the PCs, GitHub, the logs or the answers |
| Someone on the network uses the API | HTTPS and the company sign-in, or the API token |
| Somebody on the Internet reaches the server through the bot of Teams | It comes in by another port, which only takes `/api/messages`. Each message has a signature of Microsoft, checked before reading it |
| Tokens travelling in the clear | Only Caddy opens ports, and only for HTTPS |
| A developer sees another's work | Each one lists only their own tasks and usage |
| A model proposes writing where it should not | Paths are checked on the server and again in the extension: nothing outside the repository or in `.git` |
| Malicious instructions inside the code | On the server the models only return text, which a person reviews. On the PC, the Agent mode works in a copy and asks for permission for each change and command |
| A developer lets the Agent work without asking | It refuses commands that look risky, but this is **not isolation**: commands run with their user, unless the developer chooses a container for them in the extension. `PATOLINK_AGENT=false` takes the mode away from everybody |
| The Agent sends data to outside programs | It warns and asks before using each tool, except in *Without asking*. `PATOLINK_MCP_ALLOWED` limits the MCP servers. The extension checks it: it is a rule for developers, not a barrier |
| A web page deceives the Agent, or gets data in the address | Every site needs the developer's yes, who sees the whole address, also in *Without asking*. It is read without credentials and marked as data for the model. `PATOLINK_WEB_PAGES=false` takes it away. It is no barrier against the commands the Agent runs |
| Someone writes a harmful rule | Rules go into the instructions of the whole team. Each one carries its author's e-mail and anyone can read them; a manager can change or delete it |
| A workflow reaches Palantir's credentials | The runner receives only the API token and has no access to Docker |
| Runaway spending | The managers see who uses how much. Token ceiling per request, limited concurrency, shared out among the people, and a queue of 20 tasks |
| A password written inside the code reaches the model | The extensions replace what looks like one before sending it. It is a help, not a barrier: it does not recognise them all. Full tasks and GitHub Actions do not do it |

The server **refuses to start** if it listens on the network without checking who calls, or with the `local`
sandbox.

Keep in mind that in `palantir` mode **the code you send leaves the company's network** towards Foundry, under
your contract's terms: get the security team's approval before using it with internal code. In `local` mode it
goes no further than your model server.

## 12. Troubleshooting

| Symptom | Likely cause and solution |
|---|---|
| `WARN  tools` in the check, or `<tool_call>` written in the chat | The model does not use the tools well. The `WARN` line says what to change; `PATOLINK_TOOLS=false` does without them |
| "Fix config/patolink.env and run this script again" | The check failed. The `FAIL` line, or the error above it, says what to change |
| "`PATOLINK_…` is no longer used" | The settings are from an earlier version. The message says the new name |
| Certificate warning on a PC | Caddy's certificate is not installed on it ([section 3.3](#33-the-certificate-on-the-pcs)) |
| "The company sign-in service cannot be used" | Wrong issuer, or no way out to it. Open `<issuer>/.well-known/openid-configuration` from the server |
| The sign-in page shows a redirect error | The application's address does not match `PATOLINK_SIGNIN_REDIRECT_URI` |
| "… is not a company account" | The e-mail's domain is not in `PATOLINK_SIGNIN_EMAIL_DOMAINS` |
| "The sign-in service sent no ID token" | `openid` is missing in `PATOLINK_SIGNIN_SCOPES` |
| 403 | Palantir's service application has no access to that model |
| The model service cannot be reached | `palantir`: check the firewall or set `HTTPS_PROXY`. `local`: check that it is running and listens beyond `127.0.0.1` ([section 3.2](#32-first-installation)) |
| 413 "does not fit in the model's context" | Send fewer files, lower `PATOLINK_MAX_OUTPUT_TOKENS` or raise `--max-model-len` in vLLM |
| 502 "The model's answer could not be used" | The answer was cut off. Send fewer files or raise `PATOLINK_MAX_OUTPUT_TOKENS` |
| "Install the extra" | Claude models need the `anthropic` extra: `pip install -e ".[anthropic]"` (already in the Docker image) |
| The workflow stays in *Queued* | The runner is stopped or lacks the `patolink` label: **Settings → Actions → Runners** |

## 13. What has been tested

| Piece | Status |
|---|---|
| Documents | Automated tests, and sample files opened in Excel, Word and PowerPoint. **Not tried yet with a real model** |
| The bot of Teams | Automated tests against a stand-in for Microsoft, and the app validated with the official schema. **Not tried yet in a real Teams** |
| API, sign-in, limits, tasks and the three modes | Automated tests with stand-ins for Palantir, the model server and the identity service |
| Review and pull request from GitHub Actions | Automated tests against the real API and a simulated GitHub |
| Docker files, workflows and scripts | Checked for consistency and syntax. **Not yet run on a machine with Docker** |
| A real Palantir, local model and company sign-in | **Not tested yet**: `patolink check` is the first test of your own |

Do the first installation on a test machine and follow [section 3.4](#34-check-it) before opening it to the
team. To run the tests: `.\dev.ps1 test server`.

## 14. The bot of Microsoft Teams

In the personal chat with the bot, anybody of the company can ask questions or ask for an Excel, a Word, a PDF or a PowerPoint, and send it data
(`.csv`, `.xlsx`) or texts (`.pdf`, `.docx`, `.txt`, `.md`). Nothing has to be installed on the PC. It uses the same models and limits as the extensions, and the usage is counted to the same person.

The messages, the files and the answers go through Teams, which belongs to Microsoft, even with a local model. Check it with whoever looks after data protection.

**What you need:** an administrator of Microsoft 365, an Azure subscription (the messages of Teams are free), a public name, such as
`bot.company.com`, and IT to open a port.

1. **Certificate.** `patolink teams certificate` makes `teams.pem` (secret, for the server) and `teams.cer` (public). It lasts a year.
2. **Application.** In [Entra](https://entra.microsoft.com), register a single-tenant application and upload `teams.cer` in **Certificates & secrets**.
   Write down the id of the application and the one of the tenant.
3. **Bot.** In the Azure portal, create an **Azure Bot** of type *Single Tenant* with that application. In **Configuration**, the messaging endpoint is
   `https://bot.company.com/api/messages`. In **Channels**, add Microsoft Teams.
4. **Server.** Copy `teams.pem` to `server/deploy/config`. Fill in `PATOLINK_TEAMS_APP_ID` and `PATOLINK_TEAMS_TENANT_ID` in `config/patolink.env`, and
   `PATOLINK_TEAMS_DOMAIN` in `.env`. Then, `sudo ./scripts/install.sh --with-teams`, which also tries the certificate.
5. **Network.** IT points the public name to the company and takes its port 443 **to port 8443 of this server, never to 443**. Port 8443 only takes the
   messages of the bot; 443 is the one of the PCs and has everything else. The server has to reach `login.microsoftonline.com`,
   `login.botframework.com`, `smba.trafficmanager.net`, `*.sharepoint.com` and Let's Encrypt.
6. **App.** With both ids in environment variables, or in a file with `--env-file`:
   `patolink teams package --company "Company" --website https://… --privacy https://… --terms https://…`. Upload the `.zip` in the Teams admin centre, or
   in Teams, in **Apps → Manage your apps**, if custom ones are allowed.

**The documents** are given with a link to this server, which lasts an hour and **only opens from the company network or its VPN**. Whoever has the link can
download it. If the server restarts, it stops working.

**Searching SharePoint and OneDrive** (optional). When the answer is probably in a document of the company, the bot searches for it, reads up to four and gives their links.
It searches **as the person who asks**: nobody finds what they could not already open. It reads `.docx`, `.pdf`, `.xlsx`, `.csv`, `.txt` and `.md`. What it reads goes to the model, like
the files they send. To switch it on, in the Entra application:

1. **API permissions:** add *Microsoft Graph → Delegated → `Files.Read.All`* and give **admin consent**. Never the one of *Application* type.
2. **Expose an API:** the Application ID URI is `api://botid-<application id>`. Add the scope `access_as_user`, and authorize for it the clients of Teams:
   `1fec8e78-bce4-4aaf-ab1b-5451cc387264` (PC and mobile) and `5e3ce6c0-2b1f-4285-8d4b-75ee78787346` (web).
3. **Manifest:** `requestedAccessTokenVersion` is `2`.
4. **Server:** `PATOLINK_TEAMS_SEARCH=true`, and it has to reach `graph.microsoft.com`. Make the package again (step 6) with `--search` and a higher version.

> The search has only been tried with a stand-in of Microsoft. Its guides describe the sign-in with an *OAuth connection* of Azure Bot, and here the bot does without
> it: try it first with a test group. If Teams gives no permission, the bot says so and does not search.

**What it remembers:** the conversation and its files, for two hours since the last message and only in memory. *new* makes it forget them.

**Who it answers:** the people of the tenant with an e-mail of `PATOLINK_SIGNIN_EMAIL_DOMAINS`. It does not answer guests, and in groups and channels
it only says to write to it in private.

> **Before 1 March 2027** the app has to be published again. From that day, Microsoft asks for a permission to read files (`File.ReadSelected.User`)
> that Teams does not take until 15 January. Repeat step 6 from that date with a higher version, `--app-version 1.1.0`: the permission is added by itself.

**If it does not answer:** look at `docker compose logs patolink`. If nothing appears when you write to it, the messages do not arrive: check the network and
the messaging endpoint. `rejected a request` means that the id of the application is not the same. `docker compose logs teams-gateway` says if the public certificate failed.
