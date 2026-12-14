# 7. GitHub Copilot as the agent (SDK, CLI or coding agent)

The previous chapters build the agent chain ourselves: eight agents on Microsoft Agent Framework, a
model behind them, a server around them. This chapter describes the opposite option: **let GitHub
Copilot be the agent** and write as little of our own as possible.

It answers one question: *could Copilot replace DevFactory, run inside it, or sit next to it?*

> **Status of this chapter.** Written on 2026-12-14 from GitHub's public documentation and
> changelog. **Nothing here has been tried with this project.** Copilot changes quickly (the SDK
> went from technical preview in January 2026 to general availability in June 2026), so check the
> linked pages before relying on a detail, especially prices, limits and flag names.

## 7.1 What "Copilot as an agent" means

GitHub Copilot is three different things for our purpose. Only the last three rows below can act as
an agent; the first is a licence, not an API.

| Piece | What it is | Runs where | Fits DevFactory as |
|---|---|---|---|
| Copilot subscription (Pro, Pro+, Business, Enterprise) | The licence and quota behind everything else | GitHub | Billing only. It does **not** give an API key for our own code |
| **Coding agent** | You assign an issue to Copilot; it works on its own and opens a pull request | GitHub Actions runner, in the cloud | A replacement for the whole chain |
| **Copilot CLI** | The same agent loop in a terminal, with a non-interactive mode (`-p`) | Any machine you control | A replacement for one agent, or for the Programmer |
| **Copilot SDK** | A library that drives the CLI's agent runtime from your code | Your server, over JSON-RPC to the CLI | A replacement for the model layer in `llm.py`, keeping our workflow |

```mermaid
flowchart LR
    subgraph A["A. Coding agent"]
        I["GitHub issue"] --> CA["Copilot in a<br/>GitHub Actions runner"] --> PR["Pull request"]
    end
    subgraph B["B. CLI in a pipeline"]
        W["Workflow / script"] -->|"copilot -p"| CLI["Copilot CLI"] --> F["Files in the<br/>working copy"]
    end
    subgraph C["C. SDK inside DevFactory"]
        DF["DevFactory workflow"] -->|"SDK call"| RT["Copilot runtime<br/>(CLI process)"] --> F2["Files per agent"]
    end
```

## 7.2 Option A: the coding agent (cloud, issue to pull request)

### How it works

1. A person writes an issue (or asks in Copilot Chat) and **assigns it to Copilot**.
2. Copilot starts a session in a GitHub Actions environment, reads the repository, plans, edits
   code, runs commands, builds and runs tests.
3. It pushes to a branch and opens a **draft pull request**, then iterates on review comments.

A person always reviews and merges; the agent does not merge its own work.

### What it replaces

| DevFactory step | With the coding agent |
|---|---|
| Analyst (`task.txt`) | The **issue text**. The quality of the issue is the quality of the task: write requirements and acceptance criteria in it |
| Programmer, three testers | One agent session; tests are requested in the issue and in the repository instructions |
| Verifier and fix rounds | The agent runs tests itself and iterates; there is no hard cap like `DEVFACTORY_MAX_FIX_ROUNDS` |
| Documentation, translation | Asked for in the issue; no built-in "N languages" step |
| `.zip` result | The pull request |
| Our server, API, token | Not needed: GitHub is the server |

### Configuring it (what you actually write)

| File | Purpose |
|---|---|
| `.github/copilot-instructions.md` | Repository-wide rules: language, test layout, naming, "never touch X". This is where the content of our `instructions/*.md` would go |
| `.github/instructions/*.instructions.md` | Rules for parts of the repository (for example `tests/**`) |
| `.github/workflows/copilot-setup-steps.yml` | Prepares the environment before the agent starts: install dependencies, pull private packages. A single job named `copilot-setup-steps`; only Ubuntu x64 runners are supported, no self-hosted ones; the file counts only on the default branch |
| Repository or organisation MCP settings | Extra tools the agent may call (a database, a ticket system) |

### Strengths

- **No server to build or maintain**: no GPU, no sandbox, no API, no systemd.
- **Works on existing repositories**, in any language. DevFactory today only generates new Python
  programs (see 4.6); this removes that limit.
- The result arrives as a **pull request**, which is the approval step DevFactory lacks.
- Security controls come from GitHub: it works on its own branch, with restricted network access
  and normal branch protections.

### Limits

- **The code leaves the company** for GitHub and its model providers. It is not an option if the
  reason for Version A was that the code cannot leave. Check data-handling terms with IT first.
- It consumes **GitHub Actions minutes and premium requests**. The documentation says the number
  of premium requests depends on task complexity and steps; an older changelog said one per
  session, so do not budget from the old figure. See the current
  [billing page](https://docs.github.com/en/billing/concepts/product-billing/github-copilot-premium-requests).
- No control over the flow: you cannot force "three testers in parallel" or "max 2 fix rounds".
  You can only ask in the instructions and review the result.
- The agent runs on GitHub's runner, so it cannot reach a server that is only on the internal
  network unless you set that up explicitly.

## 7.3 Option B: Copilot CLI in a script or pipeline

The CLI is the same agent loop in a terminal. Its **programmatic mode** takes one prompt, runs
without asking questions and exits, which makes it usable from a workflow, a cron job or the
DevFactory server.

```powershell
copilot -p "Read task.txt and implement it under app/. Run pytest and fix failures." -s --allow-tool='shell(pytest:*)' --allow-tool=write --no-ask-user
```

- `-p` passes the prompt and exits when done; `-s` prints only the answer.
- Tools are denied unless allowed with `--allow-tool`. Allow the minimum: writing files and the
  test runner, not arbitrary shell.
- In automation, authenticate with a token in the `COPILOT_GITHUB_TOKEN` environment variable.
- The CLI is available on Pro, Pro+, Business and Enterprise plans and was in **public preview**
  when this was written. Its flags may change: read the
  [programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
  before copying the line above.

### Where it fits

| Use | How |
|---|---|
| **Programmer step on our server** | The workflow writes `task.txt` (Analyst), runs `copilot -p` in the job's `project/` folder, then our Verifier runs pytest. We keep the rounds cap and the folder rules |
| **GitHub Actions workflow** | A step in [the existing workflow](05-uso.md) calls `copilot -p` on the runner instead of calling our server |
| **Local developer use** | A developer runs it by hand on the same `task.txt` and compares with DevFactory's output |

The weak point: the CLI edits files **directly**. DevFactory's rule that "each agent writes only
under its own folder" (4.3) is then enforced only by the CLI's permission flags and by running it
inside our sandbox (a container with only `project/` mounted), not by our code.

## 7.4 Option C: the Copilot SDK inside DevFactory

The SDK exposes the runtime behind the CLI to your own program. Your code starts a session, sends
prompts, receives events and can register its own tools. It talks to the CLI process over JSON-RPC,
and **the CLI must be installed on the same machine**. Languages at general availability
(June 2026) include Node.js/TypeScript, Python, Go and .NET; check the repository for the current
list. It needs a Copilot subscription and counts against premium requests, like the CLI.

### Where it fits

`src/devfactory/llm.py` is the only provider-specific file. A `copilot` provider there would send
each agent's prompt through an SDK session instead of an OpenAI or Anthropic client. Everything
else stays: the `WorkflowBuilder` graph, the folder rules, the token cap, the verifier, the API.

| Question | Answer |
|---|---|
| Is it a "model provider" like Ollama or OpenAI? | **No.** The SDK runs a full agent (it plans and uses tools), not a single completion. Our agents already expect "prompt in, files out", so it works, but each call is heavier and slower than a plain model call |
| Can we pick the model? | The runtime offers the models of the subscription; configure it per agent level (`STRONG`/`FAST`) if the SDK exposes that. **Not verified** |
| Does the token cap still work? | Only if the SDK reports usage per session. If not, replace the cap with a time limit per call |
| Do we lose anything? | The "each agent writes only to its folder" check still applies, because our code parses the answer. A Copilot session that also edits files on its own would bypass it: disable file tools and use it for text only |

This is the most work of the three options and the least obvious benefit: you pay for an agent
runtime and use it as a text generator. It is worth it only if the company can pay for Copilot but
cannot get an API key from a model provider.

## 7.5 Side by side

| | DevFactory + model API (Version B) | A. Coding agent | B. CLI in pipeline | C. SDK in DevFactory |
|---|---|---|---|---|
| Who writes the task | Analyst agent | A person, in the issue | Analyst agent or a person | Analyst agent |
| Existing repositories | No | **Yes** | Yes | No (unless extended) |
| Languages | Python | Any | Any | Python |
| Parallel testers, fix-round cap | **Yes** | No | Partly (our script) | **Yes** |
| Human approval step | No | **Yes (pull request)** | Add one | No |
| Code leaves the company | Yes (model provider) | Yes (GitHub) | Yes (GitHub) | Yes (GitHub) |
| Own server needed | Yes | **No** | Yes, or a Actions runner | Yes |
| Cost shape | Tokens, about 0.40 USD per task (estimate) | Seats + premium requests + Actions minutes | Seats + premium requests | Seats + premium requests |
| Build effort | Done (untested with real models) | Hours: instructions and setup file | Days | Days to weeks |
| Maturity | Ours | GA | Public preview | GA, new |

## 7.6 Recommendation

1. **Try the coding agent first**, on a throwaway repository, with three tasks of different size.
   It costs an afternoon, needs no server, and answers the honest question: *does DevFactory add
   anything over what the company can already get?* Put the Analyst's rules into the issue
   template and the test and documentation rules into `copilot-instructions.md`.
2. **Compare the three results with DevFactory's output** for the same prompts: do the tests pass
   when you run them yourself, do they test the acceptance criteria, how much review time each
   one needs. DevFactory has only been run with an 8B local model so far; a fair comparison needs
   Version B with a strong model.
3. **Keep DevFactory** if you need what Copilot does not give: a fixed, auditable flow, several
   documentation languages as a built-in step, a local model for code that cannot leave, or an API
   other systems call. Then use the **CLI (option B)** only as the Programmer step if it beats our
   own Programmer agent.
4. **Skip option C** unless there is a concrete reason (Copilot is the only approved AI vendor).

## 7.7 Questions for IT or the Copilot administrator

- Is a Copilot plan with the coding agent enabled for the organisation, and which repositories may
  use it?
- What are the data-retention and training terms for our plan?
- Who sets the premium-request budget and the spending limit, and are Actions minutes available
  for private repositories?
- May the agent use MCP servers, and which ones?
- May the CLI be installed on the shared server, and under which account does it authenticate?

## 7.8 Sources

- [Overview of Copilot coding agent](https://docs.github.com/copilot/concepts/coding-agent/about-copilot-coding-agent)
- [Customizing the coding agent's development environment](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-environment)
- [Running GitHub Copilot CLI programmatically](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically)
- [Copilot CLI programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
- [Copilot SDK is now generally available (2026-06-02)](https://github.blog/changelog/2026-06-02-copilot-sdk-is-now-generally-available/)
- [Build an agent into any app with the GitHub Copilot SDK](https://github.blog/news-insights/company-news/build-an-agent-into-any-app-with-the-github-copilot-sdk/)
- [Copilot premium requests (billing)](https://docs.github.com/en/billing/concepts/product-billing/github-copilot-premium-requests)
- Cost comparison with this project: [02-costes.md](../plataforma/02-costes.md)
