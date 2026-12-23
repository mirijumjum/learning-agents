# Palantir Foundry — Guide for software development

*Version 2.0 · Sources checked in December 2026 · [Versión en español](manual.es.md)*

What Palantir Foundry is, how its language models are used from outside, and how to prepare it for the
DevFactory server and its extensions. Written for developers and for whoever administers Foundry in the
company.

> Menu names change between Foundry versions, and each company enables different features. Where this guide
> says "ask your administrator", it depends on how your instance is set up.

## Contents

1. [What Palantir Foundry is](#1-what-palantir-foundry-is)
2. [The pieces of the platform](#2-the-pieces-of-the-platform)
3. [AIP: the language models](#3-aip-the-language-models)
4. [How an external program signs in](#4-how-an-external-program-signs-in)
5. [Prepare Foundry for DevFactory](#5-prepare-foundry-for-devfactory)
6. [First call from your PC](#6-first-call-from-your-pc)
7. [Connect DevFactory](#7-connect-devfactory)
8. [Example: from an idea to a reviewed pull request](#8-example-from-an-idea-to-a-reviewed-pull-request)
9. [What is feasible and what is not](#9-what-is-feasible-and-what-is-not)
10. [Troubleshooting](#10-troubleshooting)
11. [Glossary](#11-glossary)
12. [Sources](#12-sources)

---

## 1. What Palantir Foundry is

In a large company, data is spread over dozens of systems, and each team copies and transforms it its own
way. Foundry brings it together in one place, with permissions, history and lineage (where each piece of data
comes from and what was done to it), and presents it as objects the business understands: an *Order*, a
*Customer*, a *Machine*. On top of those objects people build dashboards, applications and automations.

Its artificial intelligence layer is called **AIP**. It gives controlled access to language models from
several providers.

| Typical use | Example |
|---|---|
| Data integration | One inventory from several plants and systems |
| Analysis and dashboards | Production, supply chain or finance indicators |
| Operational applications | An application for maintenance to prioritize faults and log actions |
| Automation with AI | Classify incidents, summarize reports, propose actions |
| Controlled access to language models | Any internal application uses models under the company's rules. **This is what DevFactory uses** |

**How it is deployed.** Foundry is a commercial product. Palantir normally runs it as a cloud service, on an
instance dedicated to the company with its own address, such as `https://<company>.palantirfoundry.com`. It is
not installed on your own server like any other program. Its cost is agreed by contract and measured in
**compute-seconds**.

**Not to be confused with Microsoft Foundry** (formerly Azure AI Foundry), a different product for building AI
applications on Azure. They share a word and nothing else.

## 2. The pieces of the platform

![The pieces of Palantir Foundry](../img/foundry-parts-en.png)

| Piece | What it is for | Interest for DevFactory |
|---|---|---|
| Data Connection | Connectors to the source systems | None |
| Pipeline Builder, Code Repositories | Data transformations, visual or in code | None |
| Ontology | The model of business objects, their links and their actions | None today |
| Workshop, Slate, OSDK | Building applications | None |
| **Model Catalog** | The models available on your instance and their identifiers | **High**: the model RIDs come from here |
| **LLM proxy** | An API like OpenAI's and Anthropic's to use those models from outside | **High**: the server calls it |
| AIP Logic, Agent Studio | Functions and agents built inside Foundry | An alternative to your own server, but it lives inside Foundry |
| **Developer Console** | Registering external applications and their permissions | **High**: the sign-in application is created here |
| **Resource Management** | Usage, including the models' | **High**: to watch the spending |

## 3. AIP: the language models

### 3.1 Each model has an RID

Models appear in the **Model Catalog** with a resource identifier (**RID**), such as
`ri.language-model-service..language-model.<model>`. When you call the API, `model` takes that RID, not the
commercial name. Which models appear depends on what your company has enabled and on the region.

### 3.2 The compatible API

Foundry offers, under its own address, routes with the same shape as the providers':

| API | Route in Foundry | Models |
|---|---|---|
| OpenAI Chat Completions | `POST /api/v2/llm/proxy/openai/v1/chat/completions` | GPT |
| OpenAI Responses | `POST /api/v2/llm/proxy/openai/v1/responses` | GPT |
| OpenAI Embeddings | `POST /api/v2/llm/proxy/openai/v1/embeddings` | Semantic search |
| Anthropic Messages | `POST /api/v2/llm/proxy/anthropic/v1/messages` | Claude |

A program that already talks to OpenAI or Anthropic only has to change the address, the token and the model's
name. The token always travels as `Authorization: Bearer <token>`. DevFactory uses the first route or the last,
depending on `DEVFACTORY_FOUNDRY_API`.

Palantir's public documentation does not say whether answers can be streamed. DevFactory asks for them that
way when answering questions, so check it in the pilot.

### 3.3 What it guarantees

| It does | It does not |
|---|---|
| Apply AIP's rules: zero retention by the model provider and georestriction, if your company has them set up | Keep the code inside the company's network: it goes out to Foundry and from there to the model provider |
| Limit and record usage | Guarantee that a given model is available |
| Use the permissions of whoever makes the call | Publish prices: they depend on your contract |

> Before sending the company's code, the security team must approve it going out to Foundry. It is usually
> easier than approving a new provider, because there is already a contract.

## 4. How an external program signs in

| Method | Acts on behalf of | What for |
|---|---|---|
| **Authorization code with PKCE** | The person who signs in in the browser | **The extensions.** It needs no secret |
| Client credentials | A service user of the application | Unattended processes such as GitHub Actions. It has a secret |
| Personal token | Whoever created it, with all their permissions | Only manual tests. It expires and depends on one person |

This is how the extensions sign in:

![Sign-in](../img/sign-in-en.png)

It has three advantages: there is no secret to steal, each person uses their own permissions, and removing
someone's access in Foundry is enough to remove it in DevFactory.

## 5. Prepare Foundry for DevFactory

Pass this list to your Foundry administrator.

### 5.1 Models

1. AIP enabled, and the developers with access to use models.
2. The RIDs of **two models of the same family** (both GPT or both Claude): a capable one for code, and a fast
   one for documentation. You can use the same one for both.
3. Your contract's rates and the usage limits.

### 5.2 Public application, for the extensions

In **Developer Console**, a new application:

| Field | Value |
|---|---|
| Client type | **Public**, with no secret |
| Flow | *Authorization code* with PKCE |
| Redirect address | `http://127.0.0.1:51789/callback` |
| Permissions (*scopes*) | `api:use-language-models-execute`, `api:admin-read` and, if it exists, `offline_access` |
| Allowed operations | The LLM proxy's, and reading the current user |
| Users | The pilot's developers |

Write down its **client id**: it is not a secret.

### 5.3 Service application, only for GitHub Actions

Only if you want automatic reviews. Another application, separate from the previous one:

| Field | Value |
|---|---|
| Client type | Confidential, with a secret |
| Flow | *Client credentials* |
| Permissions | `api:use-language-models-execute` |
| Service user | With access to the two models, and nothing else |

The secret is stored only on the DevFactory server.

### 5.4 Three things to confirm

The public documentation does not settle them, so check them in the pilot:

| Question | If the answer is no |
|---|---|
| Does it accept a redirect to `127.0.0.1`? | Ask which local address it accepts and set it in `DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI` |
| Does `offline_access` exist? | Remove it from `DEVFACTORY_FOUNDRY_OAUTH_SCOPES`. Everything works, but each person signs in again when the token expires |
| Does `/api/v2/admin/users/getCurrent` answer with `api:admin-read`? | Set your version's route in `DEVFACTORY_FOUNDRY_WHOAMI_PATH` |

## 6. First call from your PC

It confirms that the address, the model and the permissions are right before involving DevFactory. Create a
personal token in your Foundry account, with the shortest expiry, and in PowerShell 7:

```powershell
$env:FOUNDRY_URL = "https://<company>.palantirfoundry.com"
$env:FOUNDRY_TOKEN = Read-Host "Foundry token" -MaskInput
$body = @{ model = "<model RID>"; max_tokens = 200; messages = @(@{ role = "user"; content = "Say hello" }) } | ConvertTo-Json -Depth 5
```

With a Claude model:

```powershell
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/anthropic/v1/messages" -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

With a GPT model:

```powershell
Invoke-RestMethod -Method Post -Uri "$env:FOUNDRY_URL/api/v2/llm/proxy/openai/v1/chat/completions" -Headers @{ Authorization = "Bearer $env:FOUNDRY_TOKEN" } -ContentType "application/json" -Body $body
```

If it answers with the text, it works. Otherwise, see [section 10](#10-troubleshooting). Delete the token in
Foundry when you finish.

## 7. Connect DevFactory

With what the administrator gave you, fill in the server's settings:

| What you were given | Variable |
|---|---|
| The instance's address | `DEVFACTORY_FOUNDRY_URL` |
| GPT or Claude | `DEVFACTORY_FOUNDRY_API`: `openai` or `anthropic` |
| RID of the capable model | `DEVFACTORY_MODEL_STRONG` |
| RID of the fast model | `DEVFACTORY_MODEL_FAST` |
| Client id of the public application | `DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID` |
| Client id and secret of the service application, if there is one | `FOUNDRY_CLIENT_ID`, `FOUNDRY_CLIENT_SECRET` |

Where they go, and how to install the server, is in the server manual (`server/docs/manual.en.md`). Try it
first on your own PC, with a single developer.

**Watch the usage.** An assistant request is usually one call to the model; a full task makes dozens. In the
first week, look at Resource Management daily, and lower `DEVFACTORY_ASSIST_CONCURRENCY` if you reach the limits.

## 8. Example: from an idea to a reviewed pull request

A developer has to add a discount for large orders to `src/Billing/Invoice.cs`.

1. **Understand.** In VS Code, they select `Total()` and ask *"What happens with an invoice with no lines?"*.
   The question and the file go to the server, and from there to the Foundry model with the developer's own
   token.
2. **Change.** They ask *"Apply a 5% discount from 1,000 euros"*. The proposal appears in the file, in colors;
   they keep two changes and discard one.
3. **Test.** With **Tests** mode, they ask for the cases right at the limit: 999.99, 1,000 and 1,000.01.
4. **Review.** With **Review changes**, the assistant warns that the discount is applied before taxes. The
   developer confirms with the business that this is right.
5. **Publish.** They commit and open the pull request.
6. **Automatic review.** The runner collects the job from GitHub, asks the server for a review and publishes a
   comment on the pull request.
7. **Human review.** A colleague approves it. The agents never approve or merge anything.

Foundry has recorded who used which model and how much, and at no point did anyone handle a secret.

**What to measure in the pilot:** how many proposals are kept, useful comments against noise in the automatic
reviews, weekly cost, and errors from usage limits.

## 9. What is feasible and what is not

| Aspect | Assessment |
|---|---|
| Using Foundry's models from your own server | **Feasible.** The API is documented and compatible with the usual SDKs |
| No Foundry secret outside Foundry | **Feasible** with sign-in from the IDE. **Not** for unattended processes: they need a stored credential |
| GitHub Actions connecting to the local server | **Not directly**: GitHub's machines cannot see your network. **Feasible** with a self-hosted runner, which goes out to GitHub to collect the work |
| Publishing comments and creating pull requests | **Feasible.** Pull requests created with the default token do not trigger other workflows; a GitHub App solves it |
| The code not leaving the company | **Not met**: it goes out to Foundry and the model provider. If it is a strict requirement, the alternative is an open model on your own server with a GPU |
| Predicting the cost | **Partly.** There are no public prices: ask for your rates and measure |
| Completing code as you type | **Not suitable.** Each request takes seconds or minutes |

## 10. Troubleshooting

| Answer | Meaning | What to do |
|---|---|---|
| 400 | The model does not accept a parameter, or the family is wrong | Check `DEVFACTORY_FOUNDRY_API` |
| 401 | Token expired or badly copied | Sign in again or create another token |
| 403 | No permission for AIP, for that model or for that operation | Review the scopes, the allowed operations and access to the model |
| 404 | Wrong route or RID | Copy the RID again from the Model Catalog |
| 429 | Usage limit | Wait, or ask for a higher limit |
| Redirect error when signing in | The address does not match the application's | Review [section 5.2](#52-public-application-for-the-extensions) |
| No answer | No outgoing connection | Ask IT to allow HTTPS to your instance, or set the corporate proxy |

## 11. Glossary

| Term | Meaning |
|---|---|
| AIP | Artificial Intelligence Platform, Foundry's AI layer |
| Ontology | Foundry's model of business objects, with their links and actions |
| RID | Resource identifier: the unique name of anything in Foundry, models included |
| Compute-second | The unit in which Foundry measures and charges for usage |
| Scope | A specific permission an application requests |
| PKCE | An addition to the OAuth sign-in that lets it work without an application secret |
| Client credentials | Sign-in of an application with its own identifier and secret, with no person |
| Self-hosted runner | Your own machine that runs GitHub Actions jobs |

## 12. Sources

Palantir's official documentation:

- [Foundry overview](https://www.palantir.com/docs/foundry/platform-overview)
- [APIs compatible with model providers](https://www.palantir.com/docs/foundry/aip/llm-provider-compatible-apis)
- [OpenAI proxy](https://palantir.com/docs/foundry/api/v2/llm-apis/models/openai-chat-completions-proxy/) and
  [Anthropic proxy](https://palantir.com/docs/foundry/api/v2/llm-apis/models/anthropic-messages-proxy/)
- [Writing OAuth2 clients](https://palantir.com/docs/foundry/platform-security-third-party/writing-oauth2-clients/)
- [Applications with client credentials](https://palantir.com/docs/foundry/consumer-mode/client-credentials-setup/)
- [Guidance for external applications and APIs](https://palantir.com/docs/foundry/platform-security-third-party/3pa-api-guidance/)
- [AIP compute usage](https://www.palantir.com/docs/foundry/aip/aip-compute-usage) and
  [capacity management](https://www.palantir.com/docs/foundry/aip/llm-capacity-management)

GitHub:

- [Communication with self-hosted runners](https://docs.github.com/actions/hosting-your-own-runners/managing-self-hosted-runners/communicating-with-self-hosted-runners)
