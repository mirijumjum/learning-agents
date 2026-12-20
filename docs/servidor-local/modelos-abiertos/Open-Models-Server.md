# Open-weight models for the work server

Which free models can be installed, what hardware they need and what options each budget gives, with a per-token cost comparison against Palantir Foundry

Date: 20 December 2026 · Version 1.0

Status: decision document. None of the models or machines in this report has been tested on the company server yet.

## 1. Executive summary

This report answers three questions: **which free open-weight models exist today** that suit DevFactory (code, tests, documentation and agents), **what hardware to request** for each one, and **how much each token costs** on our own server compared with the models we already use through Palantir Foundry.

The essentials, in six points:

- **GPU memory decides the hardware.** The whole model (weights plus context) must fit in it. 32 GB holds models of 20 to 30 billion parameters; 96 GB holds those of 80 to 120 billion, which today are the best for coding on a single machine; above 300 GB come the large models that approach the commercial ones.
- **The sweet spot for a team is one 96 GB GPU** (NVIDIA RTX PRO 6000 Blackwell) running **Qwen3-Coder-Next** (Apache 2.0, 80B with 3B active, 256K context) or **gpt-oss-120b** (Apache 2.0). Such a server costs about **€22,500** and serves 5 to 15 people.
- **To start small**, an RTX 5090 with 32 GB running **Qwen3.8-27B** or **Devstral Small 2** (both Apache 2.0) costs about €12,000 for the whole machine and serves 1 to 3 people.
- **The highest local quality** (GLM-5.3-Flash, DeepSeek V4-Flash, MiMo-V2.6-Flash, all MIT) needs four 96 GB GPUs: about €80,000.
- **No open model that fits in a single server matches Claude Opus 5.5 or Sonnet 5.5.** The best local models perform roughly like the commercial models of one or two years ago. For bounded tasks (tests, documentation, review) they are usually enough; for long, hard tasks the gap shows.
- **On cost alone, an own server rarely wins.** Foundry already offers open models (gpt-oss-120b, Qwen3 235B, DeepSeek V4.1 Flash) at 0.04 to 0.12 USD per DevFactory task. Against Claude Sonnet 5.5 on Foundry (about 0.65 USD per task), the 96 GB server pays for itself above roughly **1,560 tasks a month**, but with a less capable model. The strong argument for an own server is not price: it is that **the code never leaves the company** and that the spend is fixed and predictable.

The three final proposals (section 11) are:

| Rank | For | Hardware | Main model | Approximate investment |
|---|---|---|---|---|
| **TOP 1** | Team of 5 to 15 people, best balance | 1x RTX PRO 6000 96 GB | Qwen3-Coder-Next (and gpt-oss-120b) | ~€22,500 |
| **TOP 2** | Pilot or 1 to 3 people, lowest investment | 1x RTX 5090 32 GB (or a 128 GB mini PC) | Qwen3.8-27B or Devstral Small 2 | ~€12,000 (€3,000-5,000 for the mini PC) |
| **TOP 3** | Over 15-20 people or top local quality | 4x RTX PRO 6000 Max-Q (384 GB) | GLM-5.3-Flash or DeepSeek V4-Flash | ~€80,000 |

## 2. Scope, assumptions and how to read the report

**In scope.** Language models whose weights are published and free to download, that can run on a company server without paying per use. "Free" does not mean "no cost": you pay for hardware, electricity and the hours of whoever maintains it, and some licences add conditions (section 6).

**Out of scope.** Training our own models. Fine-tuning is mentioned only as a future possibility.

**Dates and sources.** Model data comes from Hugging Face model cards, the Ollama library and four comparison guides updated between November and December 2026 (appendix 12.2). Foundry rates come from Palantir's official documentation, checked on 20 December 2026. New models appear every few weeks: **the model table goes stale quickly; the way of reasoning does not**.

**Figures.** Model scores (SWE-bench and similar) are almost always **vendor-reported**, with different test harnesses: use them to rank, not to compare to the decimal. Speeds are **estimates** derived from memory bandwidth, not our own measurements. Hardware prices are indicative and rose sharply in 2026; **get a quote** before deciding.

**How to read it.** Short on time: sections 1, 9.10 and 11. To request the server: sections 3, 4 and 10.2. To choose a model: sections 5 and 6. For cost: section 9.

## 3. Concepts for sizing the server

Five ideas are enough to understand why a model needs one piece of hardware and not another.

### 3.1 Parameters: dense and MoE models

A model's size is measured in **parameters** (the numbers it learned). "27B" means 27 billion. There are two architectures:

- **Dense.** Every generated token uses all parameters. Examples: Qwen3.8-27B, Devstral Small 2 (24B), Devstral 2 (123B).
- **Mixture of experts (MoE).** The model has many parameters, but each token activates only part of them. Written "80B-A3B": 80 billion in total, 3 billion active. Examples: Qwen3-Coder-Next (80B-A3B), gpt-oss-120b (117B-A5.1B), GLM-5.3-Flash (320B-A18B).

**In practice:** the **memory** needed depends on the total (all experts must be loaded), but **speed** depends on the active parameters. That is why an 80B MoE can be faster than a 27B dense model, as long as it fits in memory. Almost every good 2026 model is MoE.

### 3.2 Quantisation: how many bytes each parameter takes

Weights can be stored at higher or lower precision. Lower precision uses less memory and runs faster, at some cost in quality.

| Format | Bytes per parameter | A 30B model takes | Typical quality loss | Comment |
|---|---|---|---|---|
| BF16 / FP16 | 2 | ~60 GB | None (reference) | Original format of almost every model |
| FP8 / Q8_0 | ~1 | ~32 GB | Negligible | Good format for servers with recent GPUs |
| Q6_K | ~0.8 | ~25 GB | Very small | Good compromise if memory is spare |
| Q4_K_M / MXFP4 / NVFP4 | ~0.55 | ~17 GB | Small; somewhat larger on long coding tasks | The most used locally; gpt-oss ships in MXFP4 |
| Q2 / Q3 | ~0.3-0.4 | ~10-12 GB | Noticeable | Only to try a model that does not fit otherwise |

**Rule:** for code and agents, do not go below 4 bits. If a model only fits at 2-3 bits, a smaller model at 4-8 bits is better.

### 3.3 Context and the KV cache: the forgotten memory

The **context** is everything the model has in front of it: instructions, code files, conversation history. For every context token the model keeps a **KV cache** in GPU memory. That memory adds to the weights and **multiplies with the number of simultaneous requests**.

Examples (from model cards, at 16 bits):

| Model | KV cache at 64K tokens | Why |
|---|---|---|
| Qwen3.8-27B | ~4.3 GB | Only 16 of its 64 layers use full attention |
| Qwen3-Coder-30B-A3B | ~6.4 GB | 48 layers, 4 KV heads |
| Devstral Small 2 (24B) | ~10.7 GB (21.5 GB at 128K) | Classic attention in every layer |
| Qwen3-Coder-Next | ~1.6 GB (12.9 GB for four 128K sessions) | Linear attention in 36 of 48 layers |

DevFactory sends tasks of 20,000 to 85,000 input tokens. **Reserve memory for at least 32K-64K of context per request.** The cache can be stored at 8 bits (`OLLAMA_KV_CACHE_TYPE=q8_0`, or `--kv-cache-dtype fp8` in vLLM), which halves it.

> **Important:** Ollama uses a small default context (4,096 tokens with under 24 GB of GPU). With that the model does not see the whole code and quality drops without any error. Always set `OLLAMA_CONTEXT_LENGTH` (section 7).

### 3.4 Speed: bandwidth, prefill and decode

A model works in two phases:

- **Prefill (reading the input).** Processes all input tokens at once. Depends on the GPU's **compute power**. On a modern GPU this is thousands of tokens per second; on unified-memory machines, hundreds.
- **Decode (writing the answer).** Generates one token after another. Each token requires reading all active weights from memory. Depends on **memory bandwidth**.

A simple estimate of one request's writing speed:

```
tokens/s ≈ bandwidth (GB/s) × 0.7 ÷ GB of active weights per token
```

Example: Devstral 2 (dense, 62 GB at 4 bits) on an RTX PRO 6000 (1,790 GB/s) → 1,790 × 0.7 ÷ 62 ≈ **20 tokens/s**. The same model on a 273 GB/s machine (DGX Spark) → **~3 tokens/s**: useless for agents. An MoE with 3B active (about 1.7 GB per token), however, runs much faster on both.

For DevFactory both phases matter: agents read a lot of code (prefill) and write a fair amount (decode). A typical task reads 85,000 tokens and writes 48,000.

### 3.5 Concurrency: several people at once

With a server inference engine (vLLM, SGLang) the GPU serves **several requests at once** by batching them (*continuous batching*). Each individual request is a little slower, but total tokens per second rise 3 to 10 times. The limit is the memory left for the KV cache. Ollama also accepts parallel requests (`OLLAMA_NUM_PARALLEL`), but performs far worse with many at once.

### 3.6 Quick sizing rule

```
GPU memory needed ≈ quantised weights + KV cache × simultaneous requests + 10-20 % headroom
4-bit weights ≈ total parameters × 0.55 bytes
server RAM ≥ total GPU memory (1.5 to 2 times is better)
disk ≥ 3 times the size of the models you want to keep (versions, trials)
```

## 4. Hardware: tiers and options

### 4.1 The options map

![Hardware: memory against bandwidth](img/fig2-hardware-en.png)

Each machine sits on two axes. **Further right** (more memory): bigger models fit. **Higher up** (more bandwidth): the same model writes faster. NVIDIA GPUs sit high; unified-memory machines (Ryzen AI Max+ 395, DGX Spark) sit right but low: cheap, slow memory.

Indicative prices seen between September and December 2026 (in euros, European aggregators; in dollars, US guides). GPU and RAM prices rose sharply this year: treat them as orders of magnitude.

### 4.2 Tier 0: a server without a GPU

| Aspect | Detail |
|---|---|
| **What it is** | Use the existing server, with CPU and RAM only |
| **Which models** | Up to gpt-oss-20b or Qwen3-Coder-30B-A3B (MoE with 3B active) at 4 bits |
| **Speed** | 5 to 20 tokens/s writing with a small MoE and multi-channel DDR5. Very slow input reading: 85,000 tokens can take 5 to 20 minutes |
| **Cost** | €0 if the server already exists |
| **Pros** | No purchase; useful to test the installation and the flow |
| **Cons** | A DevFactory task makes at least 8 model calls: **tens of minutes to hours per task**. Not usable for real work |

**Verdict:** only to check that everything works. If the server has no GPU, the sensible option is to stay on Foundry.

### 4.3 Tier 1: one GPU with 24 to 32 GB

| Option | Memory | Bandwidth | Power | Indicative price | Notes |
|---|---|---|---|---|---|
| **RTX 5090** | 32 GB GDDR7 | 1,790 GB/s | 575 W | €6,000-9,000 (EU); USD 2,000-4,000 (US) | Fastest in its class; high power draw |
| Used RTX 3090 / 4090 | 24 GB | 936 / 1,008 GB/s | 350 / 450 W | Second-hand market | Cheap; no warranty; the 3090 has no FP8 |
| Radeon AI PRO R9700 (AMD) | 32 GB | ~640 GB/s | 300 W | ~USD 1,300 at launch (2025); check | Cheaper; software (ROCm) less mature than CUDA |

**Models that fit:** Qwen3.8-27B, Devstral Small 2 (24B), Gemma 4 31B, Qwen3-Coder-30B-A3B, gpt-oss-20b, all at 4 bits with 32K-64K of context.

**Estimated speed:** 60-90 tokens/s with Qwen3-Coder-30B-A3B on an RTX 5090; 25-35 with Devstral Small 2 on a 4090; ~80 with Qwen3.8-27B on a 5090.

**Pros:** moderate price; 2026 models of this size are surprisingly good (Devstral Small 2: 68% on SWE-bench Verified, per Mistral); simple installation with Ollama.

**Cons:** only one model loaded at a time; little room for several users with long context; the RTX 5090 is a consumer card: **the GeForce driver licence does not allow data-centre use** (a server in an office room is a grey area: check with IT or procurement); triple-slot cooling, hard to fit in a rack server.

### 4.4 Tier 2: 128 GB unified-memory machines

In these machines the CPU and GPU share one large memory. Lots of capacity for little money, but slow.

| Option | Memory usable by the model | Bandwidth | Software | Indicative price |
|---|---|---|---|---|
| **NVIDIA DGX Spark** (GB10) | 128 GB | 273 GB/s | CUDA, DGX OS (Ubuntu); two can be linked | USD 4,000-4,700 |
| **AMD Ryzen AI Max+ 395** ("Strix Halo"; Corsair, Beelink, AMD Ryzen AI Halo...) | Up to ~96 GB on Windows, somewhat more on Linux | 256 GB/s | ROCm or Vulkan with llama.cpp; limited vLLM | USD 2,700-4,000 |
| Apple Mac Studio M3 Ultra | Up to 96 GB in the current configuration | 819 GB/s | MLX, llama.cpp; macOS is not a server OS | ~USD 5,000 |

**Models that fit:** gpt-oss-120b (65 GB), Qwen3-Coder-Next (46-52 GB), Nemotron 3 Super (~60 GB). The 300B models do not fit well in 128 GB.

**Estimated speed:** with gpt-oss-120b, 30-50 tokens/s writing. **Reading the input is the weak point**: with 85,000 input tokens an agent may wait one or several minutes before it starts writing. The DGX Spark has considerably more compute than the Ryzen AI Max+ and reads input faster. A large dense model (Devstral 2) runs at 3-5 tokens/s: unusable.

**Pros:** cheap, quiet, draws 150-250 W; runs 120B models that do not fit on a 32 GB GPU; a good desktop option for one or two people.

**Cons:** slow with several people and long context; not server hardware (no remote management, no ECC in most, no rack); the Ryzen depends on less mature software.

**DGX Spark against Ryzen AI Max+ 395:** same memory and similar bandwidth. The DGX Spark costs more, but has CUDA (all software works as on large GPUs), more power for reading input and 200 GbE networking to link two. The Ryzen is cheaper and is an ordinary PC (Windows or Linux), but with less complete software support. **For DevFactory, the DGX Spark** if this category is chosen.

### 4.5 Tier 3: one 96 GB GPU (the sweet spot)

| Option | Memory | Bandwidth | Power | Form | Indicative price |
|---|---|---|---|---|---|
| **RTX PRO 6000 Blackwell Workstation** | 96 GB GDDR7 ECC | 1,790 GB/s | 600 W | Open-air cooling, for towers | €16,000-17,000 (EU); USD 8,500-14,500 (US) |
| **RTX PRO 6000 Blackwell Max-Q** | 96 GB | 1,790 GB/s | 300 W | Blower (exhausts the air out); for several GPUs together | Similar |
| **RTX PRO 6000 Blackwell Server Edition** | 96 GB | 1,790 GB/s | Up to 600 W | Passive, for rack servers with airflow | Similar, through an integrator |

**Models that fit:** Qwen3-Coder-Next (Q4, 52 GB, with room for several 128K sessions), gpt-oss-120b (65 GB), Nemotron 3 Super (NVFP4), Devstral 2 (62-75 GB, tight on context), and any tier 1 model with plenty of headroom.

**Estimated speed:** Qwen3-Coder-Next 60-150 tokens/s per request; with vLLM and several requests, several hundred tokens/s in total. gpt-oss-120b, 100-200 per request. Devstral 2, about 20.

**Pros:** the best generation of single-machine models fits; ECC memory; professional drivers without data-centre restrictions; room for several people at once; a second GPU can be added later.

**Cons:** high and volatile price; only one large model loaded at a time (Qwen3-Coder-Next plus gpt-oss-120b do not fit together).

**RTX PRO 6000 against RTX 5090:** same chip and **same bandwidth**, so the same speed with a model that fits on both. The difference is **memory (96 versus 32 GB)**, ECC, the usage licence and the 300 W server versions. Paying three times as much only makes sense if you want the 80-120B models or to serve several people.

### 4.6 Tier 4: two to four 96 GB GPUs

| Configuration | Memory | What it allows | Indicative price (complete server) |
|---|---|---|---|
| **2x RTX PRO 6000** | 192 GB | Two large models at once (e.g. Qwen3-Coder-Next for code and gpt-oss-120b for documentation), or twice the users on the same model | ~€41,000 |
| **4x RTX PRO 6000 Max-Q** | 384 GB | 280-320B MoE models at 4 bits: GLM-5.3-Flash, DeepSeek V4-Flash, MiMo-V2.6-Flash; or 4 medium models at once | ~€80,000 |

**Extra requirements:** a CPU with many PCIe 5.0 lanes (AMD EPYC, Threadripper PRO or Intel Xeon), a board with 4 x16 slots, 256-512 GB of RAM, redundant 2,000 W or larger power supplies, a 4U chassis with good airflow, and a socket and circuit ready for it (about 2 kW continuous). To split a model across GPUs, use vLLM's or SGLang's **tensor parallelism**. With no NVLink in this family, traffic goes over PCIe: fine for inference.

**Pros:** quality close to the best open models; many people at once; flexibility.

**Cons:** large investment; noise and heat (needs a server room); more administration.

### 4.7 Tier 5: a data-centre node (8 GPUs)

Eight H200s (141 GB each, 4,800 GB/s), B200s or B300s. This is what the open frontier models ask for: Kimi K3.1 Pro (2.8 trillion parameters, 1.56 TB in MXFP4), GLM-5.3 (744B), DeepSeek V4.1-Flash (552B, ~510 GB). A four-H200 cluster already exceeds USD 100,000; an eight-GPU node costs several hundred thousand euros, plus a data centre with suitable cooling.

**Verdict:** out of proportion for a development team. Included only to explain why those models are not proposed. If they were ever needed, they can be used through Foundry (which already offers Kimi K3.1 Pro, GLM 5.3 and DeepSeek V4.1 Flash) or by renting GPUs by the hour.

### 4.8 Similar options: how they differ

| Comparison | What is the same | What changes | When to choose each |
|---|---|---|---|
| RTX 5090 against RTX PRO 6000 | Chip and speed | 32 against 96 GB, ECC, licence, server forms, 2-3x price | 5090 for ~30B models and few people; PRO 6000 for 80-120B models or a team |
| 1x PRO 6000 against 4 used RTX 3090s (96 GB) | Total memory | The 3090s split the model over PCIe (slower), draw ~1,400 W, no warranty or FP8 | PRO 6000, unless the budget is minimal and someone enjoys building hardware |
| PRO 6000 Workstation against Max-Q | Memory and chip | 600 against 300 W; the Max-Q is somewhat slower (~10-15%) but fits two by two and exhausts heat | Workstation for one GPU in a tower; Max-Q for 2-4 GPUs |
| DGX Spark against PRO 6000 | Both run gpt-oss-120b | The PRO 6000 writes ~6 times faster and reads input much faster | Spark for one person at a desk; PRO 6000 for a shared service |
| Buying against renting GPUs by the hour | Same hardware | Renting has no investment, but the code goes to another provider and full-time monthly cost soon exceeds depreciation | Rent to **try** models before buying |

### 4.9 The rest of the server

The model lives on the GPU, but the rest of the machine matters too. For tier 3 (TOP 1), and as a reference for the others:

| Component | Tier 1 (32 GB) | Tier 3 (96 GB) | Tier 4 (384 GB) | Why |
|---|---|---|---|---|
| CPU | 8-16 cores | 16-24 cores (Threadripper, EPYC or Xeon W) | EPYC or Xeon with 128 PCIe lanes | Prepares requests, runs DevFactory and the tests in containers |
| RAM | 64 GB | 128 GB ECC | 512 GB ECC | Must be able to load the model before moving it to the GPU; helps if anything spills over |
| Main disk | 1 TB NVMe | 2 TB NVMe | 4 TB NVMe | Models (15 to 200 GB each), several versions, Docker images |
| Backup disk | 2 TB | 4 TB (can be a NAS) | 8 TB | Backups of configuration, results and audit |
| Power supply | 1,000 W | 1,200 W (1,600 W if a second GPU is planned) | 2x 2,000 W redundant | GPU power peaks |
| Network | 1 GbE | 10 GbE recommended | 10-25 GbE | Downloading 50-500 GB models; access from PCs |
| UPS | Recommended | 2,000 VA or more | 3,000 VA or more | An outage during a load corrupts little but takes the service down |
| OS | Ubuntu Server LTS | Ubuntu Server LTS | Ubuntu Server LTS | NVIDIA driver, CUDA, NVIDIA Container Toolkit, Docker |
| Remote management | Optional | IPMI / BMC | IPMI / BMC | Reboot and diagnose without going to the room |

**Tier 3 disk space, in detail:** OS and Docker 60 GB; Qwen3-Coder-Next Q4 52 GB and Q8 85 GB (for comparison); gpt-oss-120b 65 GB; three small models about 50 GB; room to try new models 500 GB; results of 10,000 tasks about 50 GB; 30% headroom. Total close to 1.2 TB: **request 2 TB**.

## 5. Model catalogue

### 5.1 Overview table

![Memory needed per model](img/fig1-memoria-en.png)

The table lists the open models relevant for coding and agents as of December 2026, ordered by the memory they need. "SWE-bench V." is SWE-bench Verified (resolving real GitHub issues), vendor-reported unless stated.

| Model | Maker | Parameters (total / active) | Context | Licence | Memory (4-bit + context) | Minimum tier | SWE-bench V. |
|---|---|---|---|---|---|---|---|
| gpt-oss-20b | OpenAI | 21B / 3.6B | 128K | Apache 2.0 | ~17 GB | 1 | 62 (variant not stated; also the 120b) |
| Qwen3.8-27B | Alibaba | 27B dense | 262K | Apache 2.0 | ~23 GB | 1 | No figure; SWE-bench Pro 61.7 |
| Gemma 4 31B | Google | 31B dense | 256K | Apache 2.0 | ~25 GB | 1 | No figure; LiveCodeBench 80 |
| Devstral Small 2 | Mistral | 24B dense | 256K | Apache 2.0 | ~26 GB | 1 | 68.0 |
| Qwen3-Coder-30B-A3B | Alibaba | 30.5B / 3.3B | 256K | Apache 2.0 | ~26 GB | 1 | ~64 (approximate) |
| Inkling 2 Mini | Thinking Machines | 26.4B / 3.4B | Sliding window | Apache 2.0 | ~20-28 GB | 1 | 79.2 (bash only, vendor card) |
| Nanbeige4.3-33B | Nanbeige | 33B dense | 512K | Apache 2.0 | ~21 GB + 14 GB KV at 64K | 1 | No figure; SWE-bench Pro 60.3 |
| Qwen3-Coder-Next | Alibaba | 80B / 3B | 256K | Apache 2.0 | ~65 GB | 3 | 70.6 |
| Nemotron 3 Super | NVIDIA | 120B / 12B | 1M | NVIDIA Open Model License | ~70 GB | 3 | 60.5 |
| gpt-oss-120b | OpenAI | 117B / 5.1B | 128K | Apache 2.0 | ~72 GB | 3 (or 2) | 62.4 (variant not stated) |
| Devstral 2 | Mistral | 123B dense | 256K | Modified MIT (revenue cap) | ~90 GB | 3 (tight) | 72.2 |
| Mistral Medium 3.5 | Mistral | 128B dense | 256K | Modified MIT (revenue cap) | ~92 GB | 3 (tight) | 77.6 |
| DeepSeek V4-Flash | DeepSeek | 284B / 13B | 1M | MIT | ~185 GB | 4 (4 GPUs) | 79.0 (max reasoning, preview) |
| MiMo-V2.6-Flash | Xiaomi | 309B / 15B | 1M | MIT | ~195 GB | 4 (4 GPUs) | No figure |
| GLM-5.3-Flash | Z.ai | 320B / 18B | 1M | MIT | ~195 GB | 4 (4 GPUs) | No figure; Terminal-Bench 4.1 32.8% |
| MiniMax-M3.1-Flash | MiniMax | 428B / 23B | 1M | Community licence (non-commercial base) | ~255 GB | 4 | No figure; DeepSWE 73.7 |
| GLM-5.3 | Z.ai | 744B / 40B | 1M | GLM-5.3 licence (MIT-like with a clause) | ~450 GB | 5 | No figure; Terminal-Bench 4.1 40.9% |
| DeepSeek V4.1-Flash | DeepSeek | 552B / 8-16B | 1M | MIT | ~545 GB | 5 | No figure; DeepSWE 74-77 |
| Kimi K3.1 Pro | Moonshot | 2.8T / 104B | 1M | Kimi K3.1-Pro (MIT with conditions) | ~1.6 TB | 5 (8x B300) | No figure; the open model closest to Opus 5.5 |

Commercial reference (not open): Claude Opus 5.5 scores 46.9% on FrontierCode-AA against 31.2% for the best open model (Tencent Hy4), and 59.1% on Terminal-Bench 4.1, beaten only by Kimi K3.1 Pro (68.2%), per the Artificial Analysis data collected by Pinggy (November 2026).

### 5.2 The Qwen family (Alibaba)

The most complete family for local coding, almost all under **Apache 2.0** (free commercial use).

**Qwen3-Coder-Next (80B-A3B, February 2026).** The best coding model for a single 96 GB GPU.
- Pros: 70.6% on SWE-bench Verified with only 3B active, so it is fast; 256K context; linear attention in most layers (the KV cache takes very little and several long sessions fit); built for agents and tool calls; Apache 2.0.
- Cons: non-thinking mode only (it does not reason before answering), which shows on design tasks; needs vLLM 0.15 or later (or SGLang 0.5.8) with the `qwen3_coder` parser for tool calls; 52 GB at 4 bits, so it does not fit in tier 1.

**Qwen3.8-27B (August 2026).** The most recent mid-size dense generalist.
- Pros: multimodal (reads screenshots and diagrams); 262K context, extendable to 1M; LiveCodeBench 90.3 and Terminal-Bench 2.1 73.0 (vendor); small KV cache; fits in 24-32 GB.
- Cons: reasons by default and writes a lot before answering (slower per task; can be turned off); being dense, slower than MoE models of the same memory; in independent agent tests it trails the 96 GB models (Artificial Analysis index 20).

**Qwen3-Coder-30B-A3B (July 2025).** The veteran.
- Pros: very fast (60-90 tokens/s on an RTX 5090); stable and well supported in Ollama, llama.cpp and vLLM.
- Cons: surpassed by Qwen3.8-27B and Devstral Small 2 in quality; over a year old.

**Qwen4-35B-A3B (3 December 2026).** Just released, Apache 2.0, 1M context, with vision. **No independent evaluations yet**: watch it and test it in January.

### 5.3 gpt-oss (OpenAI)

**gpt-oss-120b (117B-A5.1B) and gpt-oss-20b (21B-A3.6B), August 2025.**
- Pros: Apache 2.0 plus a usage policy; shipped in MXFP4 (65 and 14 GB), no quantising needed; very fast thanks to few active parameters; good reasoning (GPQA 80.1); adjustable reasoning levels (low, medium, high); the 120b fits on an 80-96 GB GPU or a 128 GB machine; Foundry offers it too, so it can be tried there before buying.
- Cons: 128K context (half of Qwen3-Coder-Next's); requires the "harmony" response format (recent engines include it; older versions break tool calls); trails Qwen3-Coder-Next in agentic coding; over a year old.

### 5.4 Mistral: Devstral and friends

**Devstral Small 2 (24B dense, December 2025, Apache 2.0).** The best coding model for 32 GB by SWE-bench Verified (68.0%).
- Pros: specialised for coding agents; 256K context; Apache 2.0 licence; runs on a 32 GB Mac.
- Cons: dense, so slower than an MoE (25-35 tokens/s on a 4090); its KV cache is large (21.5 GB at 128K context), so on 32 GB stay at 32K-64K.

**Devstral 2 (123B dense, December 2025) and Mistral Medium 3.5 (128B dense, April 2026).** Higher quality (72.2% and 77.6% on SWE-bench Verified), but:
- **A modified MIT licence that excludes companies with more than USD 20 million monthly revenue** without a commercial agreement. If the company exceeds that threshold, they are not free.
- Dense 123-128B: about 20 tokens/s on an RTX PRO 6000 and little room for context in 96 GB.

**Mistral Small 4 (119B-A6.5B, March 2026, Apache 2.0).** General-purpose MoE; ~75 GB at 4 bits. No comparable official scores; an alternative to gpt-oss-120b.

**Codestral 22B:** non-production licence. **Do not use at the company.**

### 5.5 Gemma 4 (Google)

**Gemma 4 31B (dense) and Gemma 4 26B-A4B (MoE), April 2026, Apache 2.0.**
- Pros: Apache 2.0 licence (earlier versions had their own); 256K context; LiveCodeBench 80; strong multilingual (useful for documentation translations); the MoE version fits in 16 GB.
- Cons: less focused on coding agents than Qwen or Devstral; no published SWE-bench score.

### 5.6 Nemotron (NVIDIA)

**Nemotron 3 Super (120B-A12B, March 2026).** Hybrid Mamba-Transformer, 1M context, NVFP4 format that fits on an RTX PRO 6000. SWE-bench 60.5%.
- Pros: huge context with little memory (Mamba layers have no KV cache); highly optimised for NVIDIA GPUs.
- Cons: **NVIDIA Open Model License** (allows commercial use, but it is a custom licence: review it); trails Qwen3-Coder-Next on code.

**Nemotron 3.5 Lightning (31.6B-A3.6B)** and **Nemotron 3.5 Super VL (120B-A12B, October 2026):** OpenMDW-1.1 licence, very fast (~314 tokens/s hosted), but with low agent quality indexes (6 and 14).

### 5.7 Other 2026 models for a single machine

| Model | Licence | Size | Strength | Weakness |
|---|---|---|---|---|
| Inkling 2 Mini (Thinking Machines) | Apache 2.0 | 26.4B-A3.4B, 18-20 GB | 79.2% SWE-bench V. bash only (card); fast per task | Very uneven results across tests (Terminal-Bench 4.1 5.6%) |
| Nanbeige4.3-33B | Apache 2.0 | 33B dense, 21 GB | Best 32 GB model on Terminal-Bench 4.1 (29.3%); 512K context | Not in Ollama (use llama.cpp); large KV cache |
| Arete-27B (Nous Research) | Apache 2.0 | 27B, ~15 GB | Qwen3.8-27B tuned for the terminal (70% against 67%) | Third-party tune, little tested |
| Muse Glimmer 30B (Meta) | Apache 2.0 | 29.6B dense | Multimodal; very fast with speculative decoding | Low agent quality (index 6) |
| Granite 4.2 30B (IBM) | Apache 2.0 | 30B dense | 57% SWE-bench V.; conservative vendor with good data documentation | Behind the ones above |
| Mellum2.1 Thinking (JetBrains) | Apache 2.0 | 12B-A2.5B, ~8 GB | Light, for autocompletion | Not for agents |

### 5.8 Large MoE models (tier 4)

**DeepSeek V4-Flash (284B-A13B, April 2026, MIT).** 167 GB as shipped (FP4 + FP8). The preview scored 79.0% on SWE-bench Verified at maximum reasoning. 1M context. Pros: MIT licence, very high quality, few active parameters. Cons: ships without a ready chat template (it must be configured); with four 96 GB GPUs there is little room for many 1M sessions.

**GLM-5.3-Flash (320B-A18B, August 2026, MIT).** Multimodal, 1M context, hybrid attention with a KV cache 4.4 times smaller than GLM-5.3. About 176 GB at 4 bits. Artificial Analysis index 28 and Terminal-Bench 4.1 32.8%. Pros: MIT; supported in llama.cpp and vLLM; good balance. Cons: Ollama only has a cloud version.

**MiMo-V2.6-Flash (309B-A15B, September 2026, MIT).** From Xiaomi; ~178 GB at 4 bits; text, image, video and audio; index 27. An alternative to the two above.

**MiniMax-M3.1-Flash (428B-A23B, October 2026).** Good quality (DeepSWE 73.7%), but a **community licence with a non-commercial base grant**: commercial use requires a notice, an email to MiniMax and, above USD 20 million annual revenue, written authorisation. Not recommended.

**Differences between DeepSeek V4-Flash, GLM-5.3-Flash and MiMo-V2.6-Flash:** all three are MIT, have 1M context and fit in 4x96 GB. DeepSeek has the best published SWE-bench score and fewer active parameters (faster); GLM-5.3-Flash has better llama.cpp support and a smaller KV cache (more sessions at once); MiMo is the most multimodal. **Choose with our own test** on 20 real tasks.

### 5.9 Open frontier models (beyond local reach)

| Model | Why it stands out | Why it is not proposed locally |
|---|---|---|
| Kimi K3.1 Pro (Moonshot, November 2026) | The open model closest to Claude Opus 5.5; Terminal-Bench 4.1 68.2% | 1.56 TB; an 8x B300 node; licence conditions above USD 20 M |
| GLM-5.3 (Z.ai, August 2026) | Index 32; Terminal-Bench 4.1 40.9% | 756 GB in FP8; 8x H200 |
| DeepSeek V4.1-Flash (September-October 2026) | Index 32; very cheap per task when hosted | ~510 GB; at least 4x H200 |
| Tencent Hy4 (770B-A49B) | Index 35; best open model on FrontierCode-AA (31.2%) | 786 GB in FP8; custom licence |
| Mistral Large 4 (~1T-A49B, October 2026) | Powers Mistral's Vibe tool | ~550 GB at 4 bits; licence restricts model-as-a-service |

Several of them (Kimi K3.1 Pro, GLM 5.3, DeepSeek V4.1 Flash) **are available on Foundry**, so they can be used without buying anything.

### 5.10 Auxiliary models: semantic search

If DevFactory ends up searching documentation or code (RAG), it will need embedding models, which are small and run on the same GPU or on the CPU:

| Model | Licence | Size | Comment |
|---|---|---|---|
| Qwen3-Embedding (0.6B / 4B / 8B) | Apache 2.0 | 1-16 GB | Multilingual, good on code |
| BGE-M3 | MIT | ~2 GB | Multilingual, widely used, runs on CPU |
| nomic-embed-text | Apache 2.0 | <1 GB | Available directly in Ollama |

### 5.11 Similar models: how they differ

**For 24-32 GB (tier 1):**

| | Qwen3.8-27B | Devstral Small 2 | Qwen3-Coder-30B-A3B | Gemma 4 31B | gpt-oss-20b |
|---|---|---|---|---|---|
| Architecture | Dense | Dense | MoE (3.3B active) | Dense | MoE (3.6B active) |
| Speed | Medium | Medium-low | High | Medium | Very high |
| Coding agents | Good | **The best** (68% SWE-V) | Fair | Fair | Fair |
| Reasoning | **High** (thinks first) | Medium | Medium | Medium | Adjustable |
| Usable context in 32 GB | **The longest** (small cache) | Short (large cache) | Medium | Medium | Medium |
| Images | Yes | No | No | Yes | No |
| Choose if... | You want one model for everything | Coding with agents is the main use | Speed matters | Multilingual matters | You have 16-24 GB or want the fastest |

**For 96 GB (tier 3):**

| | Qwen3-Coder-Next | gpt-oss-120b | Nemotron 3 Super | Devstral 2 |
|---|---|---|---|---|
| Architecture | MoE, 3B active | MoE, 5.1B active | Hybrid Mamba MoE, 12B active | Dense 123B |
| Memory | 52 GB (Q4) | 65 GB (MXFP4) | ~60 GB (NVFP4) | 62-75 GB |
| SWE-bench V. | **70.6** | ~62 | 60.5 | 72.2 |
| Context | 256K | 128K | **1M** | 256K |
| Speed | **Very high** | **Very high** | High | Low (~20 tokens/s) |
| Users at once in 96 GB | **Many** (minimal cache) | Several | Several | One or two |
| Licence | Apache 2.0 | Apache 2.0 | NVIDIA (custom) | Modified MIT with revenue cap |
| Choose if... | **Default option for code** | More general reasoning, documentation, or to test first on Foundry | Very long contexts (whole repositories) | The company is under the threshold and quality matters more than speed |

## 6. Licences: what "free" means

"Open weights" is not always "free". Before installing a model at the company, **someone must read its licence** on the Hugging Face model card. This is not legal advice.

| Type | Models | Commercial use | Conditions |
|---|---|---|---|
| **Apache 2.0** | Qwen3.8, Qwen3-Coder(-Next), Qwen4-35B, Devstral Small 2, Gemma 4, Mistral Small 4, Inkling 2, Nanbeige, Granite, Muse Glimmer | Free | Keep licence notices. gpt-oss adds an acceptable-use policy |
| **MIT** | DeepSeek V4 / V4.1, GLM-5.3-Flash, GLM-5.2, MiMo-V2.6 | Free | Keep the copyright notice |
| **Modified MIT with a threshold** | Devstral 2, Mistral Medium 3.5 | Free below USD 20 M monthly revenue | Above it, a commercial licence |
| **MIT with conditions** | Kimi K3.1 Pro, GLM-5.3 | Free for internal use | Conditions for those selling the model as a service or with very large products |
| **Permissive custom licences** | Nemotron (NVIDIA Open Model License, OpenMDW) | Allowed | Review attribution and use clauses |
| **Restrictive licences** | MiniMax M3 / M3.1 (non-commercial base), Muse Spark Open (banned uses, attribution), LFM Open License (excludes companies above USD 10 M a year), Codestral (non-production) | Limited or prohibited | **Avoid** unless agreed |

**Recommendation:** stay with **Apache 2.0 and MIT**. All final proposals follow that rule.

## 7. Software to serve the models

### 7.1 Inference engines compared

| Engine | What it is for | Several users | Hardware | Pros | Cons |
|---|---|---|---|---|---|
| **Ollama** | Up and running in minutes | Basic (`OLLAMA_NUM_PARALLEL`) | NVIDIA, AMD, Apple, CPU | Trivial install; models downloaded with one command; DevFactory already supports it | Small default context; weak with many requests; some new models arrive late |
| **llama.cpp** (`llama-server`) | Fine control on one machine | Moderate | Everything, including Vulkan and ROCm | First to support new models; splits between GPU and CPU; 8-bit KV cache | Many parameters; lower total throughput than vLLM |
| **vLLM** | Shared production service | **Excellent** (continuous batching, PagedAttention) | NVIDIA and data-centre AMD | The standard for serving a team; multi-GPU parallelism; official vendor recipes | Reserves almost all GPU memory; demanding configuration; each model needs its tool parser |
| **SGLang** | Like vLLM, strong for agents | **Excellent** (reuses common prefixes) | NVIDIA, AMD | Very efficient when many requests share the same instructions (DevFactory's case) | Smaller community; changes fast |
| **LM Studio** | Desktop with a UI | Basic | NVIDIA, AMD, Apple | Graphical interface; headless server mode | Meant for one workstation; check its terms for company use |

**Formats and API.** Ollama, llama.cpp and LM Studio use GGUF files (LM Studio also MLX on Mac) and offer OpenAI- and Anthropic-compatible APIs. vLLM and SGLang load the original weights (safetensors) and the GPU formats FP8, NVFP4, MXFP4, AWQ and GPTQ, with an OpenAI-compatible API.

### 7.2 Ollama against vLLM: the decision that matters

| | Ollama | vLLM |
|---|---|---|
| Install time | Minutes | An afternoon |
| Switching models | One command; loads and unloads by itself | Restart the service with other parameters |
| One person | Just as good | Just as good |
| 5-15 people at once | Degrades: each parallel request multiplies memory and batching is poor | Built for this: several times more total tokens per second |
| Formats | GGUF quantisations (4-8 bits) | Native FP8 and NVFP4 for Blackwell GPUs (better quality for the same memory) |
| Recommendation | **TOP 2** and trials | **TOP 1 and TOP 3** |

Both offer an OpenAI-compatible API, so DevFactory can switch from one to the other by changing only the server address.

### 7.3 Pieces around it

- **Gateway (LiteLLM or similar):** a single entry point that routes between the local model and Foundry, counts tokens per user and enforces limits. Useful for the mixed mode.
- **Chat interface (Open WebUI):** if people should also be able to ask the model from a browser.
- **Monitoring:** vLLM exposes metrics for Prometheus and Grafana (tokens per second, queue, memory use). `nvidia-smi` for temperature and power.

### 7.4 Fit with DevFactory

DevFactory already supports a local provider through Ollama (`server.modelo-local.env`) and the `foundry` provider. For vLLM, point the OpenAI-compatible provider at `http://localhost:8000/v1`. Required settings:

```
# Ollama
OLLAMA_CONTEXT_LENGTH=65536      # 96 GB; 32768 with 24-32 GB
OLLAMA_KV_CACHE_TYPE=q8_0        # the cache takes half the memory
OLLAMA_NUM_PARALLEL=2            # raise carefully: it multiplies memory

# vLLM (example for Qwen3-Coder-Next on one RTX PRO 6000)
vllm serve Qwen/Qwen3-Coder-Next-FP8 --max-model-len 131072 --kv-cache-dtype fp8 \
  --enable-auto-tool-choice --tool-call-parser qwen3_coder --gpu-memory-utilization 0.92
```

Check the exact model repository name and its FP8 version on Hugging Face before installing.

## 8. Complete options: hardware, model and software

Each option combines hardware, one or more models and an engine. Capacities are estimates with conservative assumptions (section 9.5).

### Option A: existing server without a GPU

- **Model:** gpt-oss-20b or Qwen3-Coder-30B-A3B with llama.cpp.
- **Cost:** €0. **Capacity:** one task every few tens of minutes.
- **Pros:** no purchase; validates installation and flow. **Cons:** useless for daily work.

### Option B: 128 GB mini PC (DGX Spark or Ryzen AI Max+ 395)

- **Model:** gpt-oss-120b (main), Qwen3-Coder-Next as an alternative; Ollama or llama.cpp.
- **Cost:** €3,000-5,000; about 230 USD a month with depreciation, power and maintenance. **Capacity:** ~500 tasks a month, 1-2 people.
- **Pros:** the 120B model for very little money; minimal power draw. **Cons:** slow with long context; not server hardware; does not scale.

### Option C: one 32 GB RTX 5090 (TOP 2)

- **Model:** Qwen3.8-27B (general) and Devstral Small 2 (code), gpt-oss-20b for quick tasks; Ollama.
- **Cost:** ~€12,000 for the machine; about 610 USD a month. **Capacity:** ~3,300 tasks a month with 30B models; comfortable for 1-3 people.
- **Pros:** fast; affordable; simple. **Cons:** 30B models (medium quality); GeForce licence; little room to grow.

### Option D: one 96 GB RTX PRO 6000 (TOP 1)

- **Model:** Qwen3-Coder-Next (main) on vLLM; gpt-oss-120b as second model (instead of the first, or on Foundry); Qwen3.8-27B for quick tasks if memory allows.
- **Cost:** ~€22,500; about 1,015 USD a month. **Capacity:** ~4,100 tasks a month; 5-15 people.
- **Pros:** the best single-GPU models; fast; many sessions at once; grows to two GPUs. **Cons:** medium-high investment; quality still below Sonnet 5.5.

### Option E: two RTX PRO 6000s (192 GB)

- **Model:** Qwen3-Coder-Next and gpt-oss-120b loaded at the same time (one per GPU), or one model with twice the users.
- **Cost:** ~€41,000; about 1,700 USD a month. **Capacity:** ~8,000 tasks a month.
- **Pros:** two specialists with no waiting; redundancy (if one GPU fails, the other carries on). **Cons:** gives no access to better models than option D; only more capacity.

### Option F: four RTX PRO 6000 Max-Qs (384 GB) (TOP 3)

- **Model:** GLM-5.3-Flash, DeepSeek V4-Flash or MiMo-V2.6-Flash (MIT) on vLLM with 4-way parallelism.
- **Cost:** ~€80,000; about 3,040 USD a month. **Capacity:** ~5,000 tasks a month with a large model.
- **Pros:** the best quality possible without a data centre; 1M context. **Cons:** high investment; server room; more administration.

### Option G: renting GPUs by the hour

- **Model:** any, including tier 5 ones.
- **Cost:** per hour; no investment. **Pros:** ideal to **try** models before buying. **Cons:** the code goes to another provider (the same issue as Foundry, with fewer contractual guarantees); expensive full time.

### Option H: mixed (local + Foundry)

- **How:** routine tasks (tests, documentation, translations) go to the local model; hard tasks, or those that fail twice, go to Claude Sonnet 5.5 or Opus 5.5 on Foundry. Needs a small extension in `src/devfactory/llm.py` (today there is one provider per server) or a gateway.
- **Pros:** low cost and high quality when needed. **Cons:** part of the code still leaves; two systems to maintain.

### Options summary

| Option | Investment | USD/month total | Tasks/month (capacity) | People | Relative quality | Code leaves |
|---|---|---|---|---|---|---|
| A. No GPU | €0 | ~100 (administration) | <100 | Trials | Low | No |
| B. 128 GB mini PC | €3-5 k | ~230 | ~500 | 1-2 | Medium-high, slow | No |
| C. RTX 5090 (TOP 2) | ~€12 k | ~610 | ~3,300 | 1-3 | Medium | No |
| D. RTX PRO 6000 (TOP 1) | ~€22.5 k | ~1,015 | ~4,100 | 5-15 | Medium-high | No |
| E. 2x RTX PRO 6000 | ~€41 k | ~1,700 | ~8,000 | 15-30 | Medium-high | No |
| F. 4x RTX PRO 6000 (TOP 3) | ~€80 k | ~3,040 | ~5,000 | 15-30 | High | No |
| G. Rental | €0 | Per hour | Unlimited | Any | Any | Yes, to the GPU provider |
| H. Mixed | As C or D | C or D + Foundry | Unlimited | Any | High | Partly |
| Reference: Foundry only | €0 | Per use | Unlimited | Any | Very high (Opus/Sonnet) | Yes, to Foundry |

## 9. Cost per token: Palantir Foundry against an own server

### 9.1 How Foundry charges

Foundry does not charge dollars per token but **compute-seconds**. Palantir's official documentation (*Compute usage with AIP*) sets, for each model, how many compute-seconds **10,000 input tokens** and **10,000 output tokens** cost:

```
compute-seconds = tokens × rate ÷ 10,000
```

Details that change the bill:

- **Three rate regions:** North America, EU / UK, and South America / APAC / Middle East. EU figures in compute-seconds are somewhat lower than North American ones (Sonnet 5.5: 30.8 against 36.4 per 10,000 input); the value of each compute-second may also vary by contract.
- **Size tiers:** several models cost double above a context threshold (for example, Claude 5.5 Haiku above 100,000 tokens, GPT-5.x above 272,000).
- **Regional surcharge since 1 November 2026:** if the Foundry enrollment restricts inference to a specific region (for example, the EU), Anthropic, OpenAI and Google models cost **1.1 times**, and open models served by Fireworks **1.5 times**.
- **No published discounts** for prompt caching or batching.
- **The rates are the default terms** for AWS-hosted enrollments; **they do not apply to all customers**. Anyone with a contract should confirm theirs with their Palantir representative.
- Usage can be exported from Control Panel as the *AIP Token Usage* dataset (in compute-seconds and in currency).

### 9.2 From compute-seconds to dollars

**Palantir does not publish what a compute-second is worth**: it depends on the contract. To compare, a value has to be inferred. Comparing the Claude 5.5 Sonnet rate on Foundry with its list price at Anthropic:

| | Input (per million) | Output (per million) |
|---|---|---|
| Foundry, North America | 36.4 × 100 = 3,640 compute-seconds | 181.8 × 100 = 18,180 compute-seconds |
| Anthropic, list price | 2 USD | 10 USD |
| Implied value | 2 ÷ 3,640 = **0.00055 USD** | 10 ÷ 18,180 = **0.00055 USD** |

The same ratio comes out for Opus 5.5 and Haiku 5.5. In other words, **at 0.00055 USD per compute-second, Foundry's rates equal each vendor's list price**. This report uses that value. **If the company's contract has a different price per compute-second, all Foundry figures scale proportionally** (for example, with a 20% discount, multiply by 0.8).

### 9.3 Price per million tokens on Foundry

North American rates, at 0.00055 USD per compute-second, without the regional surcharge:

| Model on Foundry | Compute-s per 10K input / output | USD per million input | USD per million output | Type |
|---|---|---|---|---|
| Claude 5.5 Opus | 72.7 / 363.6 | 4.00 | 20.00 | Commercial |
| Kimi K3.1 Pro (high speed) | 50.2 / 250.9 | 2.76 | 13.80 | Open (hosted) |
| Claude 5.5 Sonnet | 36.4 / 181.8 | 2.00 | 10.00 | Commercial |
| GPT-6.1 Sol | 32.7 / 163.6 | 1.80 | 9.00 | Commercial |
| GLM 5.3 | 25.5 / 80.0 | 1.40 | 4.40 | Open (hosted) |
| DeepSeek V4.1 Flash | 8.2 / 32.7 | 0.45 | 1.80 | Open (hosted) |
| Qwen3 235B A22B | 3.4 / 13.3 | 0.19 | 0.73 | Open (hosted) |
| GPT-OSS-120B | 2.5 / 9.8 | 0.14 | 0.54 | Open (hosted) |
| Claude 5.5 Haiku (up to 100K) | 1.8 / 9.1 | 0.10 | 0.50 | Commercial |
| GPT-6 Luna | 1.6 / 8.2 | 0.09 | 0.45 | Commercial |
| GPT-OSS-20B | 1.1 / 4.9 | 0.06 | 0.27 | Open (hosted) |

A striking fact: **Foundry already serves the same open models we would run locally** (gpt-oss-120b, the Qwen3 family, DeepSeek), at very low prices.

### 9.4 Cost of a DevFactory task on Foundry

Typical task (from `docs/servidor-local/02-modelos-y-costes.md`): analyst, programmer, testers, one review round, documentation and translations. **85,000 input tokens and 48,000 output tokens.**

| Model | Compute-seconds per task | USD per task | With 1.1x regional surcharge | 1,000 tasks a month |
|---|---|---|---|---|
| Claude 5.5 Opus | 2,363 | 1.30 | 1.43 | 1,300 USD |
| Kimi K3.1 Pro | 1,631 | 0.90 | 0.99 | 897 USD |
| Claude 5.5 Sonnet | 1,182 | **0.65** | 0.72 | 650 USD |
| GPT-6.1 Sol | 1,063 | 0.58 | 0.64 | 585 USD |
| GLM 5.3 | 601 | 0.33 | 0.36 | 330 USD |
| DeepSeek V4.1 Flash | 227 | 0.12 | 0.14 (0.19 at 1.5x) | 125 USD |
| Qwen3 235B A22B | 93 | 0.05 | 0.06 (0.08 at 1.5x) | 51 USD |
| GPT-OSS-120B | 68 | **0.04** | 0.04 (0.06 at 1.5x) | 38 USD |
| Claude 5.5 Haiku | 59 | 0.03 | 0.04 | 32 USD |

DevFactory's current setup (Sonnet for analyst, programmer and testers; Haiku for documentation and translations) comes to about **0.40 USD per task**.

### 9.5 Cost of an own server

Assumptions (all adjustable in `costes.py`):

- Hardware depreciated over **36 months**, with no residual value.
- Electricity at **€0.22/kWh** (the Spanish regulated price was around €0.21-0.25/kWh in December 2026); loaded 10 hours per working day and idle the rest.
- Administration: 2 to 6 hours a month at **€50/hour** (updates, backups, incidents, trying new models).
- Assumed exchange rate: **€1 = 1.15 USD**.
- Capacity: output tokens per second summed over simultaneous requests (conservative estimate) × 220 hours of use a month × 50% efficiency (queues, input reading, retries), divided by 48,000 output tokens per task.

| Server | Investment | Depreciation / month | Electricity / month | Administration / month | **Total / month** | Capacity (tasks/month) |
|---|---|---|---|---|---|---|
| 128 GB mini PC | €3,200 | €89 | €10 (48 kWh) | €100 | **€199 = 229 USD** | ~500 |
| 1x RTX 5090 32 GB | €12,000 | €333 | €47 (215 kWh) | €150 | **€531 = 610 USD** | ~3,300 |
| 1x RTX PRO 6000 96 GB | €22,500 | €625 | €58 (264 kWh) | €200 | **€883 = 1,015 USD** | ~4,100 |
| 2x RTX PRO 6000 | €41,000 | €1,139 | €95 (431 kWh) | €250 | **€1,484 = 1,706 USD** | ~8,250 |
| 4x RTX PRO 6000 Max-Q | €80,000 | €2,222 | €121 (549 kWh) | €300 | **€2,643 = 3,039 USD** | ~5,000 (large model) |

**Electricity is the smallest part** (5-7% of the total). What weighs is depreciation and administration hours.

### 9.6 Own-server cost per token by usage

An own server has a **fixed cost**: the more it is used, the cheaper each token. Cost per task and per million tokens (the input/output mix of a DevFactory task):

| Tasks a month | Mini PC | RTX 5090 | RTX PRO 6000 | 2x PRO 6000 | 4x PRO 6000 |
|---|---|---|---|---|---|
| 200 | 1.15 USD (8.6 $/M) | 3.05 (22.9 $/M) | 5.08 (38.2 $/M) | 8.53 (64.2 $/M) | 15.20 (114 $/M) |
| 500 | 0.46 (3.5 $/M) | 1.22 (9.2 $/M) | 2.03 (15.3 $/M) | 3.41 (25.7 $/M) | 6.08 (45.7 $/M) |
| 1,000 | Cannot (max ~500) | 0.61 (4.6 $/M) | 1.02 (7.6 $/M) | 1.71 (12.8 $/M) | 3.04 (22.9 $/M) |
| 2,000 | Cannot | 0.31 (2.3 $/M) | 0.51 (3.8 $/M) | 0.85 (6.4 $/M) | 1.52 (11.4 $/M) |
| 5,000 | Cannot | Cannot | Cannot | 0.34 (2.6 $/M) | 0.61 (4.6 $/M) |

Foundry per million tokens with the same mix: Opus 5.5 9.8 $/M; Sonnet 5.5 4.9 $/M; gpt-oss-120b 0.28 $/M.

**Volume reference:** 15 people launching 3 tasks a day over 22 days make about **1,000 tasks a month**.

### 9.7 Break-even point

![Monthly cost against number of tasks](img/fig3-equilibrio-en.png)

The break-even point is the number of tasks a month above which the own server is cheaper than Foundry:

| Own server | Against Opus 5.5 | Against Sonnet 5.5 | Against GPT-6.1 Sol | Against gpt-oss-120b on Foundry | Server capacity |
|---|---|---|---|---|---|
| 128 GB mini PC | 176 | 353 | 392 | 6,104 | ~500 |
| 1x RTX 5090 | 470 | 939 | 1,044 | 16,248 | ~3,300 |
| 1x RTX PRO 6000 | 781 | **1,562** | 1,736 | 27,035 | ~4,100 |
| 2x RTX PRO 6000 | 1,313 | 2,625 | 2,918 | 45,430 | ~8,250 |
| 4x RTX PRO 6000 | 2,338 | 4,675 | 5,198 | 80,924 | ~5,000 |

With Foundry's 1.1x regional surcharge, the break-even points against Opus, Sonnet and GPT drop by 9% (for example, 1,420 tasks instead of 1,562 for the RTX PRO 6000 against Sonnet).

**How to read this table:**

1. **Against the same open model hosted on Foundry, the own server never wins**: the break-even point (6,000 to 81,000 tasks) exceeds the server's own capacity. Foundry buys GPUs at scale and shares them across many customers.
2. **Against Claude Sonnet 5.5, the 96 GB server wins above about 1,560 tasks a month**, but **the comparison is not fair on quality**: Qwen3-Coder-Next or gpt-oss-120b do not perform like Sonnet 5.5. For the numbers to work you have to accept a somewhat weaker model on hard tasks.
3. **Against Opus 5.5, break-even comes earlier (about 780 tasks)**, with the same quality caveat, even larger.
4. **Small servers break even sooner**, but also deliver less quality. The mini PC ties with Sonnet at 350 tasks but cannot do more than about 500.

### 9.8 Comparison at 1,000 tasks a month

![Cost per task at 1,000 tasks a month](img/fig4-coste-tarea-en.png)

At 1,000 tasks a month (a team of about 15 people), the 96 GB server comes to ~1.02 USD per task, above Sonnet 5.5 on Foundry (0.65) and far above gpt-oss-120b on Foundry (0.04). The mini PC cannot reach that volume (about 500 tasks a month at most).

### 9.9 What the numbers leave out

**In favour of an own server:**

- **The code never leaves the company.** This is the underlying reason. Neither Foundry nor anyone else sees the source code, logs or test data.
- **Fixed, predictable cost:** no surprises from an agent stuck in a loop or from rate changes (like the November 2026 regional surcharge).
- **No request limits** and no dependence on the Internet connection.
- **The hardware serves other purposes:** semantic search, model trials, fine-tuning, other teams. And it can be resold (professional GPUs keep part of their value).

**In favour of Foundry:**

- **Much higher quality** available immediately (Opus 5.5, Sonnet 5.5, GPT-6.1 Sol) and access to open models that do not fit locally (Kimi K3.1 Pro, GLM 5.3).
- **Zero administration** and no risk of obsolete hardware: when a better model comes out, you change an identifier.
- **Governance already in place:** permissions, audit and a contract with the provider already exist at the company.
- **Elastic scale:** one task a month costs the same per task as ten thousand, with no queues.
- **Opportunity cost:** hours spent maintaining a GPU server are not spent improving DevFactory.

**Own-server risks not in the numbers:** under-use (the biggest risk: at 200 tasks a month, each task costs 5 USD on the RTX PRO 6000); GPU prices continuing to change; the chosen model being overtaken within six months (the hardware is reused with the next model).

### 9.10 Cost analysis conclusion

- **If the code may go to Foundry, Foundry is cheaper** at any realistic volume, especially by using its open models (0.04-0.12 USD per task) for simple tasks and Sonnet 5.5 for hard ones.
- **An own server is justified by code sovereignty, not by price.** If one is bought, it should come with a usage volume that pays for it (over 1,000-1,500 tasks a month for the 96 GB one) and the acceptance of somewhat lower quality than Sonnet 5.5.
- **The most efficient combination** is mixed: local for routine and confidential work, Foundry for hard work.

## 10. How to choose and test before buying

![How to choose](img/fig5-decision-en.png)

### 10.1 A two-week test plan (without buying anything)

1. **Pick 20 real tasks** from last month (tests, documentation, a fix, a small feature) and write down what a good result would be.
2. **Try the open models on Foundry**: gpt-oss-120b and Qwen3 235B are there, behaving as they would locally. Run the 20 tasks with DevFactory (the `foundry` provider) and measure how many are accepted unchanged, with minor changes, or discarded.
3. **Repeat with Claude Sonnet 5.5** as the reference.
4. **If Qwen3-Coder-Next, Devstral Small 2 or Qwen3.8-27B need testing** (not available on Foundry), rent a 96 GB GPU by the hour for a couple of days, or use a PC with a 24-32 GB GPU for the small ones. Use test code, not sensitive code.
5. **Decide with numbers**: if the open model gets accepted at least 70-80% as often as Sonnet 5.5, the local server makes sense; if not, the quality gap will outweigh the savings.

### 10.2 Checklist for requesting the server

- GPU memory as per the chosen proposal (32, 96 or 384 GB), Max-Q or Server Edition if it goes in a rack or carries several GPUs.
- RAM equal to or greater than GPU memory, ECC if possible.
- 2 TB NVMe for models (4 TB for TOP 3) and a backup disk or NAS.
- Power supply and UPS sized for peak draw, with headroom for one more GPU.
- Free PCIe 5.0 x16 slots to grow; a chassis with suitable airflow.
- 10 GbE networking and outbound access to Hugging Face and container registries to download models (or a procedure to bring them in).
- Remote management (IPMI) and placement in a cooled room (TOP 1 and TOP 3).
- Ubuntu Server LTS with the NVIDIA driver, CUDA and NVIDIA Container Toolkit.
- Written sign-off from security and legal on the chosen model's licence.
- A budget of administration hours (2-6 hours a month).

## 11. Conclusion: the top three proposals

All three proposals use models under Apache 2.0 or MIT, an API compatible with DevFactory and hardware that can be ordered today. Each answers a different goal.

### TOP 1: the best balance for a team (recommended)

**For:** a team of 5 to 15 people who want a shared service, with the code inside the company and quality good enough for tests, documentation, review and bounded features.

| Aspect | Detail |
|---|---|
| **Hardware** | 1x NVIDIA RTX PRO 6000 Blackwell 96 GB (Max-Q or Server Edition if racked), 16-24 core CPU (Threadripper, EPYC or Xeon W), 128 GB ECC RAM, 2 TB NVMe + 4 TB backup, 1,600 W power supply ready for a second GPU, 10 GbE, IPMI |
| **Software** | Ubuntu Server LTS, Docker, **vLLM** (or SGLang) |
| **Main model** | **Qwen3-Coder-Next** (Apache 2.0; 80B-A3B; 256K; 70.6% SWE-bench V.) |
| **Secondary models** | gpt-oss-120b (Apache 2.0) for documentation and general reasoning, loaded when needed or used from Foundry; Qwen3.8-27B for quick tasks if memory allows |
| **Investment** | ~€22,500 (get a quote) |
| **Total monthly cost** | ~1,015 USD (€883) with depreciation, power and administration |
| **Capacity** | ~4,100 tasks a month; several 128K sessions at once |
| **Breaks even against Sonnet 5.5** | Above ~1,560 tasks a month (lower quality) |

**Why it wins:** it is the step where the best models that fit on one GPU live; the MoE architecture with 3B active gives ample speed for several people; Qwen3-Coder-Next's minimal KV cache allows long contexts; and it leaves a growth path (a second GPU) without redoing anything.

**Risks:** GPU price; quality below Sonnet 5.5 on long tasks (mitigate with the mixed mode: tasks that fail twice go to Foundry).

### TOP 2: the lowest investment to get started

**For:** a pilot, one to three people, or a budget that does not stretch to the 96 GB GPU.

| Aspect | Detail |
|---|---|
| **Hardware** | 1x RTX 5090 32 GB in a workstation (8-16 core CPU, 64 GB RAM, 1 TB NVMe, 1,000 W power supply) |
| **Software** | Ubuntu, **Ollama** (already supported by DevFactory) |
| **Models** | **Qwen3.8-27B** (general, multimodal, reasons) and **Devstral Small 2** (coding agents, 68% SWE-bench V.); gpt-oss-20b for fast answers. All Apache 2.0 |
| **Investment** | ~€12,000 |
| **Total monthly cost** | ~610 USD |
| **Capacity** | ~3,300 tasks a month with 30B models; comfortable for 1-3 people |

**Variant within TOP 2: a 128 GB mini PC** (DGX Spark preferred for CUDA; Ryzen AI Max+ 395 for the lowest price). It costs €3,000-5,000 and runs **gpt-oss-120b**, a better model than the 30B ones, but much slower at reading long context and limited to about 500 tasks a month. **Key difference:** the RTX 5090 is fast with medium models; the mini PC is slow with larger ones. For agents that read a lot of code, the RTX 5090; for one person who puts quality first and does not mind waiting, the mini PC.

**Why it makes the top three:** it validates DevFactory locally at low risk; if it works, moving to TOP 1 reuses everything except the GPU.

**Risks:** the GeForce driver licence in server settings; medium quality; little room to grow.

### TOP 3: the highest local quality and many users

**For:** over 15-20 people, or an organisation where code may **never** leave and that wants the best possible quality without a data centre.

| Aspect | Detail |
|---|---|
| **Hardware** | 4x RTX PRO 6000 Blackwell Max-Q (384 GB in total) in a 4U server with AMD EPYC (128 PCIe lanes), 512 GB ECC RAM, 4 TB NVMe, redundant 2,000 W power supplies, 10-25 GbE, IPMI, server room |
| **Software** | Ubuntu Server LTS, **vLLM** with tensor parallelism across 4 GPUs |
| **Model** | **GLM-5.3-Flash** (MIT; 320B-A18B; 1M context) or **DeepSeek V4-Flash** (MIT; 284B-A13B; 79% SWE-bench V. in the preview). MiMo-V2.6-Flash (MIT) as a third option. Choose with the test in section 10.1 |
| **Investment** | ~€80,000 |
| **Total monthly cost** | ~3,040 USD |
| **Capacity** | ~5,000 tasks a month with the large model; or four medium models at once |

**Why it makes the top three:** it is the maximum open quality reachable with workstation hardware; the models are 2026-generation, MIT-licensed, with 1M context.

**Risks:** an investment justified only by heavy use (break-even against Sonnet 5.5: about 4,700 tasks a month); needs a server room, expert administration and a prepared power circuit.

### And if the only goal is the lowest cost

Buy nothing: **use the open models Foundry already offers** (gpt-oss-120b at 0.04 USD per task, Qwen3 235B at 0.05, DeepSeek V4.1 Flash at 0.12) for routine work, and Claude Sonnet 5.5 for hard work. It is the cheapest option at any realistic volume, provided the code may go to Foundry.

### Final table

| Goal | Proposal | Investment | USD/month | People | Quality | Code stays inside |
|---|---|---|---|---|---|---|
| Balance for a team | **TOP 1:** RTX PRO 6000 + Qwen3-Coder-Next | ~€22.5 k | ~1,015 | 5-15 | Medium-high | Yes |
| Start small | **TOP 2:** RTX 5090 + Qwen3.8-27B / Devstral Small 2 | ~€12 k | ~610 | 1-3 | Medium | Yes |
| Highest local quality | **TOP 3:** 4x RTX PRO 6000 + GLM-5.3-Flash / DeepSeek V4-Flash | ~€80 k | ~3,040 | 15-30 | High | Yes |
| Lowest cost | Open models on Foundry | €0 | 40-120 per 1,000 tasks | Any | Medium-high | No |

**Final recommendation:** run the two-week test on Foundry first (section 10.1). If the open models give the quality needed and company policy requires that code stay inside, request **TOP 1**. If the usage volume is uncertain, start with **TOP 2** and move to TOP 1 once you pass about 1,000 tasks a month.

## 12. Appendices

### 12.1 Glossary

| Term | Meaning |
|---|---|
| Parameters (B, T) | The numbers that make up the model. B = billion; T = trillion |
| Dense | A model that uses all its parameters for every token |
| MoE (mixture of experts) | A model that activates only part of its parameters per token ("A3B" = 3B active) |
| Quantisation | Storing weights with fewer bits (8, 4) to take less space and run faster |
| GGUF | llama.cpp and Ollama file format for quantised models |
| FP8, NVFP4, MXFP4 | 8- and 4-bit formats that modern GPUs compute directly |
| Context | Everything the model reads in one request, measured in tokens |
| KV cache | Memory holding the processed context; grows with context and with simultaneous requests |
| Prefill / decode | Reading the input / writing the answer |
| Bandwidth | How fast memory is read (GB/s); limits tokens per second |
| Tensor parallelism | Splitting a model across several GPUs |
| Compute-second | Palantir Foundry's billing unit |
| SWE-bench Verified | A test of whether a model resolves real issues from GitHub repositories |
| Terminal-Bench, DeepSWE, FrontierCode | Other coding-agent tests; not comparable across versions |

### 12.2 Sources

Consulted between 8 and 20 December 2026:

- Palantir, *Compute usage with AIP*: palantir.com/docs/foundry/aip/aip-compute-usage (per-model rates, regions and regional surcharge).
- Digital Applied, *Best Open-Weight Coding Models to Self-Host in 2026* (updated 4 December 2026): GPU prices, speed estimates.
- VDF AI, *Best Local LLM for Coding in 2026* (updated 13 November 2026): model cards and licences.
- Thunder Compute, *Best Open Source LLMs* (updated 1 December 2026).
- Pinggy, *Best Open Source LLMs for Coding to Self-Host in 2026* (updated 25 November 2026): Artificial Analysis indexes, engines and memory.
- The Ollama model library and each model's Hugging Face card (sizes and licences).
- Tom's Hardware, Notebookcheck and Wccftech: prices of Ryzen AI Max+ 395 machines and the DGX Spark.
- Electricity price: Spanish regulated (PVPC) tariffs published in December 2026.
- The project's own documentation: `docs/servidor-local/01-servidor.md`, `02-modelos-y-costes.md` and `08-foundry-y-extensiones.md`.

### 12.3 Calculation assumptions

All cost figures come from `costes.py`, in this same folder, and the charts from `graficos.py`. To recalculate with other assumptions (the real contract's compute-second price, the real server quote, a different electricity price or a different typical task), change the constants at the top of `costes.py` and run:

```
python costes.py
python graficos.py
python ..\manual\build_pdf.py Open-Models-Server.md --title "Open-weight models for the work server" --footer "Open-weight models for the work server" --page Page --toc Contents
```
