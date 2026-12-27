# DevFactory server

*[Versión en español](README.es.md)*

The agents behind the Visual Studio and VS Code extensions, on your own models (vLLM) or Palantir Foundry's. Python, aiohttp and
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

The tests need neither Foundry nor the network: they use a simulated model, a simulated vLLM, a simulated Foundry and a
simulated GitHub.

| Path | Contents |
|---|---|
| `src/devfactory/server.py` | HTTP API, authentication and the task queue |
| `src/devfactory/assist.py` | Ask, propose and review: what is sent to the model and how its answer is checked |
| `src/devfactory/foundry.py` | Foundry tokens, the model proxy and checking who the user is |
| `src/devfactory/llm.py` | Model clients and token ceilings |
| `src/devfactory/config.py` | Every setting |
| `src/devfactory/workflow.py`, `files.py`, `sandbox.py` | Full tasks |
| `src/devfactory/instructions/` | Each agent's instructions. Change their behaviour here, with no code |
| `src/devfactory/mock.py` | The simulated model |
| `clients/` | PowerShell client and HTTP examples |
| `deploy/` | Docker, HTTPS, the GitHub Actions runner and its workflows |
| `tests/` | Automated tests |
