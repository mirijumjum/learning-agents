# AI developer-assistant platform: alternatives by solution type, model, orchestrator and host

**Document version:** 1.0 · **Date:** 2026-12-15 · **Language:** English · **Audience:** technical lead and decision makers

## 1. Purpose and how to read this document

The platform turns a task written as a prompt into a task document, code, tests and multilingual documentation, and can also review code, read logs and answer in Teams. This document lays out the options for each of the four decisions that make up such a platform, with the pros, the cons and an approximate price for each:

1. **Solution type**: build it, or buy a ready-made agent product (Section 3).
2. **Model**: which language model does the work (Section 4).
3. **Orchestrator**: which library or engine runs the multi-step flow (Section 5).
4. **Host**: where the service runs (Section 6).

Section 7 combines them into a few reference stacks and gives a recommendation for a quick MVP and for the long term.

### 1.1 Conventions and reliability of the figures

| Item | Convention |
|---|---|
| Currency | US dollars unless marked €. Divide dollars by about 1.1 to get euros |
| Workload | A team of 20 developers: about 1,500 to 2,000 agent runs a month, or about 53 M input and 9 M output tokens a month in the heaviest case (2.1 in [02-costes.md](02-costes.md)) |
| Monthly price | An **estimate with stated assumptions**, not a measurement. Per-credit and per-seat products depend on usage assumptions that have not been measured |
| Model and hosting prices | Public list prices checked on 2026-11-10 and 2026-12-08 in the project's cost documents |
| Orchestrator prices | Looked up on 2026-12-15. For several products the vendor pages could not be read directly and secondary sources disagree; each such figure is marked *(verify)* |

> **Nothing in this document has been tested against a paid tenant, subscription or platform.** What has been tested is local: the agent chain with a small local model, automated tests, and simulated APIs. Prices change often. Verify every figure on the vendor's page before budgeting.

![Figure 1](img-alt/fig-cost-by-type.png)

## 2. Summary

| Decision | Cheapest reasonable option | Best-quality option | Best when data must stay in the company |
|---|---|---|---|
| Solution type | Direct model API with the project's own code, about $130 a month | Custom build on Azure Foundry (EU data zone), about $125 to 150 | Self-hosted open-weight models, fixed cost |
| Model | OpenAI `gpt-6-luna` or Anthropic `claude-haiku-5-5` for light tasks, $0.10 per million input tokens | `claude-opus-5-5` or `claude-sonnet-5-5` for code | Open-weight models such as `qwen3.8:27b` on your own GPU |
| Orchestrator | Plain SDK calls, or an open-source library: free | Microsoft Agent Framework or LangGraph | Any open-source one, run locally |
| Host | A VPS or an existing server, $5 to 15 | Azure Container Apps | On-premise server with a self-hosted runner |

**Short answer for an MVP:** a pilot on an existing server with a paid model API, which costs cents per task (the project's DevFactory "version B"). In parallel, one Copilot seat to try the coding agent for a month. **Long term:** keep the model and the host swappable and decide with the 20-case evaluation described in Section 4.4, not with a price table.

## 3. By solution type

### 3.1 Comparison

| Type | What it is | Approx. price, 20 devs a month | Subscriptions needed | Effort to start |
|---|---|---|---|---|
| **A. Custom build on Azure Foundry** (reference) | Own agents in a container, GPT-5 models in an EU Azure region | $125 to 150 | Azure, pay as you go | High, about 12 weeks of one person |
| **B. Custom build with a direct model API** | The same code calling OpenAI or Anthropic without Azure | $127 to 302 | OpenAI or Anthropic API account | High, but reuses A |
| **C. Custom build with self-hosted models** | The same code with open-weight models on your own GPU | €214 to 999 fixed (GPU rental), or hardware you own | None | High, plus running a GPU |
| **D. DevFactory on a local server** | Prompt to task, code, tests and docs, on a borrowed server (this repository) | Free with a local model; about $0.40 per task with a paid model, about $80 for 200 tasks | None, or a model API key | Medium: hours to days; not tested on a real server |
| **E. Copilot Studio** | Low-code agent in Power Platform, tools in your own backend | about $246 (about $125 with M365 Copilot) | Copilot Studio credits | Medium |
| **F. Microsoft 365 Copilot agent** | Declarative agent: Copilot supplies model and orchestration, you supply actions | about $10 with no licences *(unverified)*; $370 to 610 with licences | None required *(unverified)*, or M365 Copilot at $21 to 30 per user | Medium |
| **G. GitHub Copilot** (coding agent, custom agents, CLI, SDK) | Agent configured in the repository; works through issues and pull requests | $630 to 1,005 (Business $19 per user plus credits) | Copilot Business plus GitHub Team | Low: configuration files |
| **H. GitLab Duo** | Agents and flows inside GitLab, notices to Teams | $1,323 (Haiku) to 3,554 (Sonnet) | GitLab Premium plus GitLab Credits | Low to medium |

### 3.2 Pros and cons

**A. Custom build on Azure Foundry**
- **Pros:** EU data residency; full coverage of the requirements; limits enforced in code, not in instructions; per-request audit and cost; the most predictable bill; the evaluation battery can run against it.
- **Cons:** you build and maintain it; locked to Azure; the model catalogue in Azure lags behind OpenAI's own.

**B. Custom build with a direct model API**
- **Pros:** cost similar to A; new models the day they appear; deployable anywhere; switching provider is changing one variable.
- **Cons:** Anthropic has no EU region and OpenAI's costs 10% more and needs approval; one more data processor to sign with; secrets to manage and no managed identity; provider spending caps cut the service instead of warning.

**C. Custom build with self-hosted models**
- **Pros:** no prompt, diff or log leaves the company; fixed cost; pinned model versions.
- **Cons:** not cheaper at this volume (it pays off above roughly $1,000 to 1,500 a month of API spend, or when data cannot leave); small models are less reliable; you operate drivers, uptime and a single point of failure.

**D. DevFactory on a local server**
- **Pros:** the fastest to try (an afternoon with a paid model); free model option; the code never leaves with a local model; a fixed, auditable flow with parallel testers and a capped fix loop; multilingual documentation as a built-in step.
- **Cons:** generates new Python programs only, not changes to existing repositories; a shared token, no approval step before coding; the real-model run so far used only an 8B model, whose generated tests did not pass; server installation untested.

**E. Copilot Studio**
- **Pros:** no bot to maintain and no models to deploy; publishing to Teams is switching on a channel; Power Platform governance (data-loss prevention, limits, analytics).
- **Cons:** costlier and less predictable than A; still needs your own backend for the tools; reasoning models are very expensive (about $6,200 a month in the estimate) and leave the EU; no webhooks; the platform changes often.

**F. Microsoft 365 Copilot agent**
- **Pros:** no model or token bill; minimal infrastructure; native in Copilot with confirmation before each write; improves when Copilot improves.
- **Cons:** you cannot choose the model or run your evaluation battery; no webhooks or proactive notices; not available in Teams channels; platform limits (8,000 characters of instructions); buying licences only for this costs 2.5 to 4 times option A.

**G. GitHub Copilot**
- **Pros:** no infrastructure of your own; GitHub enforces that the agent never merges; versioned configuration that also works in VS Code; IDE autocomplete; works on existing repositories in any language and returns a pull request (a human approval step).
- **Cons:** needs the code on GitHub; one licence per user even from Teams; the limits of the test loop are instructions, not code; no production logs; consumes Actions minutes and premium requests whose number per task depends on its complexity.

**H. GitLab Duo**
- **Pros:** works where developers already are (merge requests, IDE); native triggers (mention, merge request opened, failed pipeline); code review and CI fixing included; GitLab enforces the guardrails.
- **Cons:** the most expensive (8 to 23 times option A); Teams only receives notices; no EU data residency on GitLab.com; does not mask personal data; agents and triggers are set up in the interface; the platform changes fast.

### 3.3 When to choose what

| Situation | Choose |
|---|---|
| The code is already on GitHub, no licences yet, want a quick test | **G** (one Business seat for a month) and **D** in parallel |
| Data must stay in the EU, full coverage, lowest cost per use | **A** |
| The code cannot leave the company | **C** or **D** with a local model |
| Want the best model of the moment and the EU is not strict | **B** |
| Already pay for Microsoft 365 Copilot | **F**, after a tenant trial |
| The team lives in GitLab | **H**, accepting the cost |

## 4. By model

### 4.1 Prices and fit

Prices are US dollars per million tokens (2026-11-10, from [02-costes.md](02-costes.md)). "Strong" is for writing code and tests; "light" is for classifying, summarizing and routing.

| Provider | Model | Level | Input | Output | EU data residency |
|---|---|---|---|---|---|
| Azure OpenAI (EU data zone) | GPT-5 | Strong | 1.375 | 11.00 | Yes |
| Azure OpenAI (EU data zone) | GPT-5 mini | Light | 0.275 | 2.20 | Yes |
| OpenAI direct | `gpt-5` | Strong | 1.25 | 10.00 | With conditions (+10%) |
| OpenAI direct | `gpt-5-mini` | Light | 0.25 | 2.00 | With conditions (+10%) |
| OpenAI direct | `gpt-6.1-sol` | Strong | 2.00 | 10.00 | With conditions (+10%) |
| OpenAI direct | `gpt-6-luna` | Light | 0.10 | 0.50 | With conditions (+10%) |
| Anthropic direct | `claude-opus-5-5` | Strong+ | 4.00 | 20.00 | No |
| Anthropic direct | `claude-sonnet-5-5` | Strong | 2.00 | 10.00 | No |
| Anthropic direct | `claude-haiku-5-5` | Light | 0.10 | 0.50 | No |
| Open weights, your own GPU | `qwen3.8:27b`, `qwen3-coder-next`, `gpt-oss` | Light to strong | Fixed GPU cost | | Yes, nothing leaves |

### 4.2 Monthly token cost, 20 developers

| Combination (strong + light) | Tokens per month |
|---|---|
| Azure GPT-5 + GPT-5 mini (EU) | about $57 |
| OpenAI `gpt-5` + `gpt-5-mini` | about $52 |
| OpenAI `gpt-6.1-sol` + `gpt-6-luna` | about $62 |
| Anthropic Sonnet 5.5 + Haiku 5.5 | about $62 |
| Anthropic Opus 5.5 + Haiku 5.5 | about $122 |
| Open weights on a rented 24 GB GPU | €214 fixed |
| Open weights on a rented 96 GB GPU | €999 fixed |

At this volume the model is a small part of the total bill. The gap between reasonable combinations is tens of dollars a month, while the gap in quality can be worth far more.

### 4.3 Pros and cons by family

**OpenAI on Azure (GPT-5, GPT-5 mini)**
- **Pros:** one bill with Azure; EU data zone; enterprise controls; no new account.
- **Cons:** the Azure catalogue lags behind OpenAI's; quotas per subscription.

**OpenAI direct (`gpt-6.1-sol`, `gpt-6-luna`)**
- **Pros:** the latest models; `gpt-6-luna` is very cheap for light tasks; cached input costs a tenth.
- **Cons:** EU residency costs 10% more and needs approval; a new data processor.

**Anthropic direct (Opus, Sonnet, Haiku 5.5)**
- **Pros:** very strong with code, long context windows, reliable tool use.
- **Cons:** no EU region; Opus costs double Sonnet. Also available through Vertex AI or Bedrock with some EU regions, at each cloud's own prices and availability.

**Open weights on your own GPU**
- **Pros:** no data leaves; fixed cost; no per-use fee; Apache 2.0 or MIT licences for `gpt-oss` and most Qwen models.
- **Cons:** lower quality for code and tool use; you operate the GPU. In this project's own test, an 8B model finished but its tests did not pass. Some models carry licence limits: `devstral-2:123b` excludes large companies without a commercial licence. Have someone review each licence before use.

**Other families (Mistral, Gemini, DeepSeek)**
- **Pros:** Mistral offers European hosting; Gemini offers very long context.
- **Cons:** not tested in this project.

### 4.4 How to choose, and how to cut the cost

Do not pick a model by reputation. Run the same 20 real cases on each candidate, three times each, and measure the **cost per solved case**, not the cost per million tokens: a cheap model that fails half the time costs more. Repeat when a new model appears.

| Technique | Typical saving | Risk |
|---|---|---|
| Two model levels (light for routing, strong for code) | 30 to 60% | Choosing the wrong level for an agent |
| Prompt caching | up to 80 to 90% of the fixed part | The prompt prefix must stay stable |
| Send only the diff, not whole files | 30 to 70% | Losing needed context |
| Batch API | about 50% | Answers in hours; only for overnight work |

## 5. By orchestrator

The orchestrator runs the multi-step flow: it calls the agents in order, runs some in parallel, waits for all, loops on failure and keeps state. This project uses Microsoft Agent Framework. All the libraries below are free to use; what you pay for is the model, the host and any hosted add-on.

### 5.1 Comparison

| Orchestrator | Type | Library price | Hosted or paid add-on | Best for |
|---|---|---|---|---|
| **Microsoft Agent Framework** | Open-source library, Python and .NET, version 1.0 since April 2026 | Free | None required; runs anywhere | Graph workflows with parallel branches and loops; Microsoft shops |
| **LangGraph** | Open-source library | Free | LangSmith Plus: $39 per seat per month plus usage; one free development seat *(verify)* | Long-running stateful flows, human approval, a large ecosystem |
| **CrewAI** | Open-source library (MIT) | Free | Hosted free plan limited to 50 executions a month; enterprise by quote *(verify)* | Quick prototypes of role-based agent teams |
| **OpenAI Agents SDK** | Lightweight library | Free | None | Simple hand-offs between agents, mostly on OpenAI models |
| **Claude Agent SDK** | Library built on the agent loop of Claude Code | Free | Anthropic API tokens | A coding agent that edits files and runs commands |
| **GitHub Copilot SDK** | Embeds the Copilot agent runtime, generally available since June 2026 | Free library | Needs a Copilot subscription; uses premium requests; the Copilot CLI must be installed | When Copilot is the only approved AI vendor |
| **n8n** | Visual workflow tool | Community edition free to self-host | Cloud Starter about €20 a month (2,500 runs), Pro about €50 (10,000 runs), self-hosted Business about €667 *(verify)* | Integrations and non-developers |
| **Temporal** | Durable workflow engine, not an agent framework | Open-source server, free to self-host | Cloud: about $50 per million actions plus storage *(verify)* | Reliable long jobs with retries, under any agent library |
| **Plain SDK calls** | No framework | Free | None | Small flows with one or two agents |

### 5.2 Pros and cons

**Microsoft Agent Framework**
- **Pros:** typed workflows with parallel branches, join points and bounded loops (the flow of this project); successor to Semantic Kernel and AutoGen, with migration guides; native fit with Azure and Foundry.
- **Cons:** young (1.0 in April 2026) with some features still in preview; a smaller community than LangGraph.

**LangGraph**
- **Pros:** durable state and checkpoints, human approval steps, large ecosystem and examples, hosted option for deployment and tracing.
- **Cons:** pulls in the LangChain ecosystem; APIs have changed often; paid tier for hosting and tracing. It was set aside in this project for offering less structure for the loops.

**CrewAI**
- **Pros:** fast to start; easy to describe agents by role.
- **Cons:** less control over exact order and loop limits, which matters when tests must run a fixed number of rounds; hosted limits are small.

**OpenAI Agents SDK**
- **Pros:** small, with hand-offs, guardrails and tracing built in.
- **Cons:** fewer workflow features (no graph with fan-out and fan-in); strongest with OpenAI models.

**Claude Agent SDK**
- **Pros:** a very capable coding agent out of the box, with file and shell tools.
- **Cons:** the agent edits files directly, so the "each agent writes only to its own folder" rule must be enforced by permissions and a sandbox; tied to Claude models.

**GitHub Copilot SDK**
- **Pros:** reuses Copilot's agent and models; no model API key to manage.
- **Cons:** each call is a full agent session, heavier and slower than a plain model call; needs a seat per use; token accounting is by premium request.

**n8n**
- **Pros:** visual, many integrations, usable by non-developers.
- **Cons:** loops, testing and version control are awkward for software-engineering flows; a source-available licence rather than a classic open-source one.

**Temporal**
- **Pros:** retries, timers and recovery after a restart; proven at scale.
- **Cons:** another system to learn and run; it does not provide agents, so it sits beneath another library.

**Plain SDK calls**
- **Pros:** no dependency, nothing to learn.
- **Cons:** you rebuild retries, state and parallelism yourself; fine for one or two agents, not for eight.

## 6. By host

The backend is one HTTP service in a container. It must accept webhooks and messages over public HTTPS, run jobs that last minutes, keep audit data and hold secrets. It needs no GPU unless you run your own models.

### 6.1 Comparison

| Host | Monthly price, 20 devs | Scales to zero | Long jobs | Effort |
|---|---|---|---|---|
| **Azure Container Apps** | $5 to 35 | Yes | Yes | Low |
| Azure App Service (Linux B1) | about $13 | No | Yes, with Always On | Low |
| Azure Functions | $0 to 10 | Yes | Limited; needs Durable Functions | Medium |
| Azure Kubernetes Service | $70 and up | No | Yes | High |
| **AWS App Runner or ECS Fargate** | $15 to 40 | App Runner: nearly | Yes | Low to medium |
| AWS Lambda plus SQS | $0 to 10 | Yes | Up to 15 minutes per call | Medium |
| **Google Cloud Run** | $5 to 30 | Yes | Up to 60 minutes per request | Low |
| **Own Kubernetes** | depends | No | Yes | High |
| **VPS with Docker Compose** (Hetzner, DigitalOcean, OVH) | €5 to 15 | No | Yes | Low to medium |
| **On-premise server** (existing or borrowed) | existing hardware, plus electricity | No | Yes | Medium to high |
| **GitHub Actions as the backend** | Actions minutes | n/a | Up to 6 hours | Low |

Other monthly costs near the host: registry about $5, managed PostgreSQL about $13 to 15 (or free in the same container for a pilot), secrets and telemetry about $1 to 10. A typical pilot totals $25 to 35; production for 20 developers about $55 to 75.

### 6.2 Pros and cons

**Azure Container Apps (recommended default for Microsoft shops)**
- **Pros:** scales to zero; managed HTTPS and certificates; managed identity for the secrets vault, the database and the model; one provider and one bill; a deployment template already exists.
- **Cons:** locked to Azure; a cold start of a few seconds if left to scale to zero (keep one replica if someone waits in Teams).

**Azure Functions**
- **Pros:** very good for webhooks (accept, validate, queue, answer 202).
- **Cons:** minutes-long workflows hit time limits; Durable Functions fix it but change the programming model.

**AWS (App Runner, Fargate, Lambda)**
- **Pros:** App Runner is the closest to Container Apps; Fargate gives control and long jobs; Lambda is cheap for short steps.
- **Cons:** Teams still needs an Azure bot registration (free); Entra ID sign-in from AWS takes more setup; Lambda's 15-minute limit forces state machines.

**Google Cloud Run**
- **Pros:** the simplest of the three clouds; scales to zero; up to 60 minutes per request; Vertex AI offers Claude and Gemini with EU residency.
- **Cons:** Teams and Entra ID are not native.

**Kubernetes (managed or own)**
- **Pros:** full control of outbound traffic; no vendor lock-in; also serves GPU models.
- **Cons:** a new cluster costs more than the rest of the platform; operation and patching. Sensible only if one already exists.

**VPS with Docker Compose**
- **Pros:** the cheapest and the simplest to understand; EU hosting; automatic HTTPS with Caddy.
- **Cons:** no managed identity; you patch, back up and watch it; no high availability. A good pilot, to migrate later.

**On-premise server (an existing or borrowed machine)**
- **Pros:** the code never leaves; no hosting fee; pairs with a local model; GitHub can be reached through a self-hosted runner that calls out, so the server never receives inbound calls from GitHub.
- **Cons:** you need IT's approval for ports and for the GPU; Teams and GitHub.com need inbound access (tunnel or reverse proxy); a single machine with no redundancy. See the installation manual in `docs/servidor-local/manual`.

**GitHub Actions as the backend**
- **Pros:** zero infrastructure and zero fixed cost; secrets in GitHub; the code runs where it lives.
- **Cons:** no Teams or VS Code entry point; every run starts cold (about 30 to 60 seconds); no shared state or central audit. Useful for a one-week MVP of test generation and pull-request review.

### 6.3 GPU hosting, if you run your own models

| Option | Monthly price | What it gives |
|---|---|---|
| A 12 GB GPU you already own | €10 to 15 of electricity | Experiments only; one request at a time |
| Hetzner GEX45 (24 GB) | €214, plus €209 setup | Light tier with privacy |
| Hetzner GEX63 (96 GB) | €999, plus €999 setup | Strong tier of your own |
| Buy an RTX 5090 (about €6,500) | about €210 (3-year amortization plus power) | Same as the GEX45, no rental |
| An RTX PRO 6000 96 GB, to buy | €16,000 to 17,000 once | Strong tier, on premises |

A GPU purchase does not pay for itself by cost at this scale: €16,000 equals about 40,000 tasks of €0.40 with a paid model. It is justified when the code cannot leave or when a GPU already exists.

## 7. Reference stacks and recommendation

| Stack | Type, model, orchestrator, host | Approx. monthly cost, 20 devs | Fits when |
|---|---|---|---|
| **1. Quick MVP** | D, a paid model (Sonnet 5.5 and Haiku 5.5), Microsoft Agent Framework, an existing server | about $80 for 200 tasks | You want an answer in days and the code is already on GitHub |
| **2. Copilot pilot** | G, Copilot models, Copilot's own agent, GitHub | $19 per seat plus credits | The code is on GitHub and a human reviews pull requests |
| **3. Microsoft shop** | A, GPT-5 and GPT-5 mini in the EU, Microsoft Agent Framework, Container Apps | $125 to 150 | EU data, Teams, one invoice |
| **4. Best model, lean ops** | B, Sonnet 5.5 and Haiku 5.5, Microsoft Agent Framework or LangGraph, a VPS | $70 to 100 | EU residency is not required |
| **5. Code stays in house** | C or D, `qwen3.8:27b` or `qwen3-coder-next`, Microsoft Agent Framework, on-premise server | electricity, or €214 to 999 for a rented GPU | The code cannot leave the company |

### 7.1 Recommendation

- **For an MVP**, start with stack 1 and run stack 2 beside it on three small tasks. Compare the results on whether the generated tests pass when you run them, whether they test the acceptance criteria, and how long the review takes. Decide with that comparison.
- **For the long term**, keep three things swappable: the model (one variable), the host (one container) and the orchestrator (behind a small interface). Re-run the 20-case evaluation whenever a model appears or prices change. Move to stack 3 or 5 only when a requirement forces it: EU residency and Teams point to 3; code that cannot leave points to 5.
- **Avoid** buying a GPU, per-user licences for every developer, or GitLab Duo before a pilot shows they are needed.

## 8. Sources and open points

- Project documents: [ALTERNATIVAS.md](../ALTERNATIVAS.md), [02-costes.md](02-costes.md), [03-hosting.md](03-hosting.md), [04-modelos.md](04-modelos.md), and the DevFactory chapters in `docs/servidor-local`.
- Orchestrator pricing, looked up on 2026-12-15: [LangChain pricing](https://www.langchain.com/pricing), [n8n pricing](https://n8n.io/pricing), [Temporal pricing](https://temporal.io/pricing), [Microsoft Agent Framework 1.0 announcement](https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/), [GitHub Copilot SDK generally available](https://github.blog/changelog/2026-06-02-copilot-sdk-is-now-generally-available/). CrewAI prices come from secondary review sites only.
- **Open points:** the Microsoft 365 Copilot agent price of about $10 depends on a documented but unconfirmed claim that such an agent is not metered; the credit-based products (Copilot Studio, GitHub Copilot, GitLab Duo) rest on unmeasured usage assumptions; the n8n, Temporal and CrewAI figures disagree between sources.
