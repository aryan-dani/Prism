# Prism Expo — GPU model choice

Decision note for the generation model on the Expo machine. Same rule as
[`decisions.md`](decisions.md): every pick below was checked before it was
kept, and a model that was not loaded is marked as not loaded.

The 12-question laptop bench in
[`backend/eval/results/model_bench.md`](../backend/eval/results/model_bench.md)
was not rerun. The runs that were executed on the Expo GPU are in
[`expo/bench/choice.json`](../expo/bench/choice.json).

## Hardware budget (read this first)

Target machine: NVIDIA GeForce RTX 5080, **16303 MiB** VRAM, confirmed with
`nvidia-smi` on `dell@100.111.110.89`. Ollama is the only runtime
(`http://100.111.110.89:11434`).

Leave **3–4 GB free** after the model is loaded alone. On this card that
means `memory.used` stays at or under about **13231 MiB** (3 GB free) and
preferably under about **12207 MiB** (4 GB free). Partial CPU offload does
not count as fitting: `qwen3.8:27b` was already resident at 15436 MiB used,
544 MiB free, processor 23% CPU / 77% GPU. It was unloaded and not scored.
It was not loaded again for this note.

A measured ratio from this box, model alone, `num_ctx` 4096: an Ollama blob
of about 9 GB uses about 10.2–10.6 GB of VRAM. A published GPU-resident size
of **12 GB or more** therefore cannot leave 3–4 GB free, and those tags were
not pulled.

## Win bar

A candidate replaces `qwen2.5:14b-instruct` only when all three are true.
Speed is not spent to buy accuracy, and accuracy is not spent to buy speed.

1. **Accuracy.** On the support prompt below, the reply is at least as
   faithful as the baseline: it asks the customer to check the battery, clean
   the sensor window, and confirm the shutoff valve under the sink is open;
   it offers to keep troubleshooting; it invents no model number or part
   number; it stays a short support reply (about 4–6 sentences).
2. **Live support.** Decode of that short reply stays in the same band as
   the baseline (**89.3 tok/s**, about one second of generation for ~100
   tokens). The laptop bench already treated a ~3× slowdown
   (`qwen3:8b` at 18.4 s vs `qwen2.5:7b-instruct` at 6.4 s) as a miss. A
   model that is merely "more accurate, but slower" does not win.
3. **VRAM.** Loaded alone at 4096 context, 100% GPU, with at least 3 GB
   free and preferably about 4 GB.

Support prompt used for every scored model:

> You are a Kohler customer-support agent. A customer writes: "My touchless
> kitchen faucet stopped running water." Reply in 4 to 6 sentences. Ask them
> to check the battery, clean the sensor window, and confirm the shutoff
> valve under the sink is open. Offer to continue troubleshooting if those
> steps do not restore flow. Do not invent a model number or a part number.

A second, closed-book line was also run (purchase order of exactly 25000
rupees, director approval at or above that figure, payment term Net 45). It
is a sanity check, not a substitute for the 12-question finance bench.

Generation settings: `POST /api/generate`, `think: false`, `temperature: 0.2`,
`num_ctx: 4096`, `num_predict: 220`. VRAM is `nvidia-smi` while that model
was the only one in `ollama ps`. One earlier sample caught `gemma4:e2b`
still resident and was thrown out; the table below is model-alone.

## What was run

These seven tags were not in the laptop bench. Each is a bigger-parameter
or higher-precision variant of a model that bench already measured, plus
`qwen3.5:9b-q8_0`, the largest high-precision Qwen that still left ~5 GB
free. `qwen3.5` is the newest Qwen generation that has an Ollama tag in
this budget. Qwen 4 does not; see the next section.

| Model | Kind | VRAM used (MiB) | VRAM free (MiB) | tok/s | Support checks | Net 45 check |
|---|---|---:|---:|---:|---|---|
| **qwen2.5:14b-instruct** | 14B step up from the locked 7B | **10462** | **5518** | **89.3** | pass | pass |
| qwen3:14b | bigger than `qwen3:8b` | 10670 | 5310 | 83.6 | pass | pass |
| qwen3.5:9b-q8_0 | newest Qwen quant that fits | 10890 | 5090 | 86.3 | pass | pass |
| qwen3:8b-q8_0 | higher precision than `qwen3:8b` | 9948 | 6032 | 91.1 | pass | pass |
| qwen2.5:7b-instruct-q8_0 | higher precision than the locked 7B | 8948 | 7032 | 106.9 | pass | pass |
| llama3.1:8b-instruct-q8_0 | higher precision than the Q4_K_M bench row | 9652 | 6328 | 99.5 | pass | pass |
| mistral:7b-instruct-q8_0 | higher precision than the bench row | 9252 | 6728 | 105.8 | pass | pass |

All seven were 100% GPU at 4096 context. All seven left more than 4 GB free
once `gemma4:e2b` was unloaded. The baseline support reply:

> Hello and thank you for reaching out to Kohler Customer Support. I
> understand that your touchless kitchen faucet has stopped running water.
> First, please check if the battery is installed correctly and has
> sufficient power. Next, clean the sensor window on the faucet to ensure
> there's no buildup or obstruction. Additionally, please confirm that the
> shutoff valve under the sink is fully open. If these steps do not resolve
> the issue, we can continue troubleshooting together to get your faucet
> working again.

A later aerator/drip completion from the same model also returned through
the API (check the aerator, then contact support if it still drips). No
invented model number.

Llama’s reply added a "control box" the prompt did not mention. Mistral ran
long. Both still hit the required checks on this one item. They do not
overtake Qwen on the strength of that: the laptop bench had them at **33%**
finance exactness against **67%** for `qwen2.5:7b-instruct`, and this pass
was not allowed to rerun those 12 questions.

`qwen3:14b` and `qwen3.5:9b-q8_0` also passed both checks and left about
5 GB free. They are slightly slower than the 14B Qwen2.5 instruct model,
and the laptop bench did not show Qwen3 beating Qwen2.5 on facts or finance.
Equal accuracy plus a slower decode is not a win.

## Qwen 4 — quantization, MTP, fine-tunes

Qwen 4 is the current generation. The open checkpoint is
**Qwen4-35B-A3B** (about 3B active per token, hybrid attention, native 1M
context, vision). The file is larger than "35B" suggests: the weights also
carry a ~20B n-gram embedding table and a ~2B multi-token-prediction head,
so a 4-bit pack is about 33–37 GB, not a typical 35B-MoE Q4. Checked
8 Dec 2026 against the Ollama library and the Unsloth size table reported
the same week. **None of these were pulled.** None of them can load alone
on this Ollama box and still leave 3–4 GB free.

### Official library tags

`ollama.com/library/qwen4` lists seven tags. Smallest is 36 GB.

| Tag | Published size | Why it was not pulled |
|---|---:|---|
| `qwen4:latest`, `qwen4:35b-a3b` | 36–37 GB | Whole card, then CPU offload. Same failure mode as `qwen3.8:27b`. |
| `qwen4:35b-a3b-q4_K_M` | 37 GB | Default 4-bit. Still ~37 GB. |
| `qwen4:35b-a3b-nvfp4` | 36 GB | MLX build, not this NVIDIA box, and still 36 GB. |
| `qwen4:35b-a3b-bf16`, `qwen4:35b-a3b-gguf-bf16`, `qwen4:35b-a3b-mlx-bf16` | 114 GB | Full precision. |

`ollama run qwen4` pulls that 36–37 GB default. There is no official tag
under 12 GB.

### Quantization

Lower bits are the only theoretical way onto 16 GB. Unsloth’s dynamic
builds, as listed 4 Dec 2026, keep the n-gram table on SSD and quote an
"in memory" figure that **excludes** the context cache and the vision
projector:

| Unsloth build | Download | In memory, table on SSD | Publisher accuracy vs full precision (95.3%) |
|---|---:|---:|---:|
| UD-IQ1_M (1-bit) | 22.3 GB | 10.8 GB | 93.4%. Smallest builds sometimes loop. |
| UD-IQ2_S (2-bit) | 25.5 GB | 14.0 GB | 94.7% |
| UD-IQ3_XXS (3-bit) | 28.7 GB | 17.2 GB | 94.8% |
| UD-IQ4_XS (4-bit) | 32.0 GB | 20.5 GB | 95.2% |
| UD-Q4_K_XL | 36.2 GB | 24.7 GB | 95.0% |

Rejected, not pulled:

- **UD-IQ2_S at 14.0 GB in memory** already leaves under 2 GB on a 16 GB
  card before KV cache and the projector. That misses the reserve.
- **UD-IQ4_XS and above** are 20 GB-class even with the table off the GPU.
  Packaged Ollama copies match that: `smtek/Qwen4-35B-A3B:IQ4_XS` is 32 GB
  and aimed at 24 GB cards; `jetelain/Qwen4-35B-A3B:q4` is a 37 GB tag whose
  author quotes ~24–25 GB VRAM once the table is mapped on demand.
- **UD-IQ2_XXS** (11.9 GB GPU file + 11.5 GB table) is the build a secondary
  write-up measured at **12.8 GB VRAM on an RTX 5080** in llama.cpp, at a
  long context. That leaves about 3.1 GB before Ollama’s own overhead. On
  this box, overhead ran about a gigabyte above blob size, which would push
  a 12.8 GB load under the reserve. The same write-up says **Ollama cannot
  run that split**: library tags start at 36 GB, and the separate table is
  not supported. Not pulled.
- **UD-IQ1_M at 10.8 GB** is the only Unsloth row that might leave ~4 GB
  *if* the table stayed off the GPU and the context cache stayed tiny.
  Unsloth also says those smallest builds sometimes loop. A 1-bit quant
  that loops is not "at least as accurate" as the 14B Q4 instruct model
  that already passed the support prompt. Pulling it would be trading
  accuracy for a size that only maybe fits. Not pulled.

Community Q2/IQ3 packs of the same checkpoint (`batiai/qwen4-35b:iq3` at
25 GB, and the Q3/Q4/Q6 tags beside it) are larger than UD-IQ2_S. Not pulled.

### Multi-token prediction

MTP is already inside the checkpoint (the ~2B draft head). It does not
shrink the resident weights. Unsloth’s own note is that the head adds about
**1.3×** decode when the model already fits (`--spec-type draft-mtp`).
That figure was not reproduced here, because the weights do not fit.

Ollama packs that turn MTP on are the same size class or larger:

- `jetelain/Qwen4-35B-A3B` ships Engram + MTP + vision as the 37 GB / 63 GB
  tags. Author-quoted VRAM for the Q4 pack is ~24 GB.
- `smtek` says small builds set `draft_num_predict` to **0** to save VRAM,
  and turn the drafter on (`draft_num_predict` 4) only when the card can
  hold it. Enabling MTP spends memory to buy speed. There is no Qwen 4 MTP
  tag whose GPU-resident size leaves 3–4 GB free.

MTP packs of **Qwen 3.8**, not Qwen 4, show the same wall.
`jetelain/Qwen3.8-27B:iq3-mtp` is 13 GB and described as the 16 GB fit;
`jacokon/qwen3.8-27b-heretic-ara:iq3_m` is 13 GB "for 16 GB VRAM". Using the
ratio measured on this 5080, a 13 GB blob lands near 14.7 GB used and about
1.3 GB free. They also are not the Qwen 4 checkpoint. Not pulled, and
`qwen3.8:27b` itself was not loaded.

### Fine-tunes

There is no smaller Qwen 4 to fine-tune onto this card. The 27B dense
Qwen 4 has no weights. The fine-tunes that do exist are edits of
Qwen4-35B-A3B:

| Tag | What it is | Size | Why it was not pulled |
|---|---|---:|---|
| `orcarouter/Qwen4-35B-A3B-abliterated` | refusal removed | 31–33 GB download; author quotes 21–24 GB GPU at 32k | Misses the reserve. Wrong behavior for customer support. |
| `robit/qwen4-35b-a3b-obliterated` | refusal removed | 37.3 GB (35.5 GB Q4_K_M + vision) | Same. |
| `MobiusDevelopment/Qwen4-35B-A3B-Uncensored-A8E4-128K` | CHiPS edit of Unsloth GGUF | 40.5 GB file, ~20 GB on the GPU with the table in RAM | ~20 GB on the GPU. Misses the reserve. |

No Qwen 4 distill at 7B–14B showed up in the Ollama library. The small
"Qwen 4 architecture" models that did (`qwen3.8-flash-next`, 105 GB and up)
are a 125B-class MoE, not a 16 GB model.

## Follow-up after the 1800 stress run

The stress run finished. `qwen2.5:14b-instruct` was still resident (11382 MiB
used, 4598 MiB free, context 8192). It was unloaded before any new tag was
loaded. The card was empty (1153 MiB used, 14827 MiB free). Each tag below
was loaded alone, with `think` off, temperature 0.2, and `num_ctx` 4096.
The 1800 stress was not rerun. Qwen 4 and `qwen3.8:27b` were not loaded.
Chroma was not touched.

The bar for this pass: the support checklist has to match
`qwen2.5:14b-instruct`, decode has to be no slower than **89.32 tok/s**,
and at least 3–4 GB has to stay free.

| Tag | Quant | VRAM used | VRAM free | tok/s | Checklist | Replaces baseline? |
|---|---|---:|---:|---:|---|---|
| **qwen3.5:9b-q4_K_M** | Q4_K_M, 6.6 GB | **7662** | **8318** | **125.87** | pass | **yes** |
| qwen3:14b | Q4_K_M, 9.3 GB, same digest as `qwen3:14b-q4_K_M` | 10672 | 5308 | 83.26 | pass | no, slower |
| dengcao/Qwen3-14B:Q5_K_M | Q5_K_M, 10 GB | 11720 | 4260 | 79.30 | pass | no, slower |

`ollama pull qwen3:14b-q5_K_M` returns "file does not exist". The library
jumps from `qwen3:14b-q4_K_M` (9.3 GB) to `qwen3:14b-q8_0` (16 GB). The Q5
row is `dengcao/Qwen3-14B:Q5_K_M`, a straight Q5_K_M pack of Qwen3-14B, not
an abliterated edit. It was 100% GPU. 4260 MiB free is about 4.2 GB, so the
reserve held, and the speed did not.

The Q4 9B reply:

> I understand how frustrating it is when your touchless kitchen faucet
> suddenly stops running water. First, please check if the batteries in the
> sensor unit are low and replace them if necessary. Next, gently clean the
> sensor window with a soft cloth to ensure no soap scum or debris is
> blocking the infrared signal. You should also verify that the shutoff
> valve located under the sink is fully open to allow water flow. If you
> have completed these steps and the faucet still does not activate, please
> let me know so we can continue troubleshooting together.

Five sentences. Battery, sensor window, shutoff valve, offer to continue,
no model or part number.

## Pick

**`qwen3.5:9b-q4_K_M`.** It is the only tag in this pass that matched the
support checklist and was not slower than `qwen2.5:14b-instruct`, and it
left 8318 MiB free.

1. Accuracy matched the checklist the 14B instruct model already passed.
   Latency went the other way: 125.87 tok/s against 89.32, on the same
   prompt and the same 4096 context, with nothing else loaded.
2. `qwen3:14b` at Q4_K_M matched the checklist and left 5308 MiB free, at
   83.26 tok/s. That is slower, so it stays a measured miss. The same tag
   was 83.64 tok/s on the earlier pass.
3. Q5_K_M of Qwen3-14B matched the checklist and left 4260 MiB free, at
   79.30 tok/s. Higher precision did not buy speed, and the official tag
   for that quant is not published.
4. Qwen 4 still does not fit this card under the reserve. That section
   above is unchanged, and those tags were not loaded.
