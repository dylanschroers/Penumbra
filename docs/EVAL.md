# Penumbra: Evaluation

How a model is measured as Penumbra's agent, and how a run seeds a fine-tune.
Cases, scoring, and trainset logic live in `packages/shared/src/eval`, beside
the tool contracts, so the eval cannot drift from what the app ships.

## What is measured

One turn: does the request produce the **right tool call with the right
arguments**, and **no** tool call during conversation? Tools are not executed.

| Metric | Notes |
|---|---|
| Tool-selection accuracy | The headline. |
| False positives | Tool called on chit-chat. The worst failure: an uninvited write. |
| False negatives | Prose when asked to act. Annoying, not destructive. |
| Arg JSON validity | |
| Arg correctness (spot) | Deterministic slots only (priority, status). |
| Latency | Tier 0 runs on the user's CPU. |

Not covered: multi-step loops (a single-turn pass can hide a duplicate
`create_task` in a live loop), tool execution (store tests), answer quality.

## Running it

```bash
pnpm tool-eval     # bundled llama-server on :8080
LLM_URL=http://10.144.68.30:8180 MODEL=qwen3-4b-instruct-2507-Q4_K_M API_KEY=… LABEL=serverbox pnpm tool-eval
```

| Variable | Default | Purpose |
|---|---|---|
| `LLM_URL` | `http://127.0.0.1:8080` | Any OpenAI-compatible server |
| `MODEL` | `qwen3-1.7b` | Model id |
| `API_KEY` | none | Bearer, when set |
| `LABEL` | `unlabeled` | Names the run |
| `BENCH_DIR` | `bench` | Output dir (git-ignored) |

Each run appends to `bench/results.jsonl`. Rows are comparable only while
`AGENT_POLICY`, `AGENT_SYSTEM` and `evalCases` stay the same: if one changes,
say so in the next run's label.

## Training data

The same run writes `bench/trainset.jsonl` (OpenAI chat format) by rejection
sampling: only turns the model got right. The rest go to
`bench/trainset-todo.json` with a reason, as the hand-labeling worklist. A wrong
turn is never emitted. The main use is distillation: run against a large model,
train the small Tier 0 one on what it got right.
