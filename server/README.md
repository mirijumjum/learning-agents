# DevFactory server

*[Versión en español](README.es.md)*

The agents behind the Visual Studio and VS Code extensions, on Palantir, a local model or a demo mode. Python, aiohttp and
Microsoft Agent Framework.

**Manual:** `docs/manual.en.md` covers installing, settings, the API, operation and security.

## Develop

From the repository's root folder:

```powershell
.\dev.ps1 setup server
```

```powershell
.\dev.ps1 test server
```

```powershell
.\dev.ps1 serve
```

The tests need neither a model nor the network: they use stand-ins for Palantir, a local model server, the
company sign-in and GitHub.

| Path | Contents |
|---|---|
| `src/devfactory/server.py`, `jobs.py` | HTTP API and the task queue |
| `src/devfactory/auth.py`, `signin.py` | Who is calling: the company sign-in and the API token |
| `src/devfactory/assist.py` | Ask, propose and review: what is sent to the model and how its answer is checked |
| `src/devfactory/backends/` | One file per mode: `palantir.py`, `local.py`, `demo.py`. A new kind of model is a new file here |
| `src/devfactory/model_link.py` | Whether the local model is there, how much fits in it, and changing it from the editor |
| `src/devfactory/agents.py`, `errors.py` | Agents, token ceilings and what each failure of a model means |
| `src/devfactory/turns.py`, `metrics.py` | Whose turn it is when many ask, and how the server is doing |
| `src/devfactory/usage.py`, `team.py` | What each person uses, and the rules and commands of the team |
| `src/devfactory/config.py` | Every setting |
| `src/devfactory/check.py` | `devfactory check`: tries the settings for real |
| `src/devfactory/measure.py`, `measure_tasks/` | `devfactory measure`: how many sample tasks the agent solves, with what time and tokens |
| `src/devfactory/workflow.py`, `files.py`, `sandbox.py` | Full tasks |
| `src/devfactory/instructions/` | Each agent's instructions. Change their behaviour here, with no code |
| `clients/` | PowerShell client and HTTP examples |
| `deploy/` | Docker, HTTPS, the GitHub Actions runner and its workflows |
| `tests/` | Automated tests |
