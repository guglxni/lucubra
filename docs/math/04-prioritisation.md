# 04. Prioritisation under a nightly budget

## The queue

Each advisory $i$ in the queue has:

- $\text{kev}_i \in \{0, 1\}$: listed in the CISA Known Exploited Vulnerabilities catalog,
- $e_i \in [0, 1]$: EPSS score, the modelled probability of exploitation activity in the next 30 days (FIRST API, `https://api.first.org/data/v1/epss?cve=<id>`),
- $s_i$: CVSS base score, used only to break ties,
- $c_i$: expected dollar cost to assess it tonight (see below).

Sort order in `src/triage/rank.ts`:

$$
\text{key}_i = \big(\, -\text{kev}_i,\ -\tfrac{e_i}{c_i},\ -s_i \,\big)
$$

KEV always comes first because it records observed exploitation, which also drives the EU CRA 24-hour early warning. Inside the rest, EPSS per dollar.

## Why EPSS per dollar: a knapsack

With a budget $B$ for the night, choose $x_i \in \{0, 1\}$ to

$$
\max \sum_i e_i\, x_i \quad \text{subject to} \quad \sum_i c_i\, x_i \le B .
$$

This is the 0-1 knapsack problem (NP-hard in general). The greedy rule "take items in order of $e_i / c_i$" is fast and, if you also compare against the single most valuable item that fits and keep the better of the two, guarantees at least half the optimum. With dozens of advisories and costs far below $B$, greedy is close to optimal in practice. The objective counts expected exploitation-relevant advisories resolved, not severity.

## Estimating cost

| Path | Typical cost $c_i$ |
| --- | --- |
| Fast path (`component_not_present`) | about 0 (no model call) |
| Static plus probe | Tirion probe session plus Refuter call |
| Fix with full ladder | Probe, Fixer session, kill-survivors round, critic |

Start with flat estimates per path, then replace them each morning with the running mean of actual spend per path from the spend ledger (Tirion `usage` from `result-json` plus Omega model calls). Fast-path items cost nothing, so they always run first within their tier, which is why the queue drains most of the noise before any money is spent.

## EPSS quality terms

The EPSS v3 paper (arXiv 2302.14172) measures a threshold $\theta$ on the score with:

$$
\text{coverage}(\theta) = \frac{TP}{TP + FN}, \qquad \text{efficiency}(\theta) = \frac{TP}{TP + FP},
$$

where a positive is a CVE with exploitation activity. These are recall and precision under other names. Lucubra does not threshold EPSS (it ranks by it), so no choice of $\theta$ is needed; the terms are here so the report can quote them correctly.

## Stopping

The run stops when the queue is empty or when the spend ledger raises `OmegaSpendBudgetExceededError`. Because the queue is sorted, what is left undone is the lowest-priority work; the report lists it with its rank.

## Sources

Jacobs et al., EPSS, arXiv 1908.04856; EPSS v3, arXiv 2302.14172; CISA KEV catalog; European Commission CRA reporting page.
