# 03. Temporal validity

A VEX statement is true about a specific version of the code at a specific time, and it was said at a specific time. Those are different clocks. Nair's third fix (keep assessment time apart from document time) and fourth fix (withdrawal records) both come down to keeping two time axes.

## Two axes

For each statement record $r$:

- **Valid time** $[\,r.\text{validFrom},\ r.\text{validTo}\,)$: when the claim holds about the code. Starts at the oracle observation time; ends when the code changes in a way that matters or the freshness budget expires.
- **Transaction time** $[\,r.\text{recordedAt},\ r.\text{invalidatedAt}\,)$: when Lucubra believed and published it.

Intervals are half-open. An open end is $+\infty$. Omega's `createBitemporalEnvelope` carries exactly these fields (`validFrom`, `validTo`, `validFromPrecision`, `recordedAt`, `invalidatedAt`, `supersededBy`, `supersedes`).

## As-of query

"What did we say on 21 Dec at 09:00 about 20 Dec at 12:00?" is a query at transaction time $t_t$ and valid time $t_v$:

$$
\mathrm{visible}(r, t_v, t_t) \iff
r.\text{validFrom} \le t_v < r.\text{validTo}
\;\wedge\;
r.\text{recordedAt} \le t_t < r.\text{invalidatedAt}.
$$

Omega memory search takes `asOf` (valid time) and `transactionTime`. The customer question "what did you tell us on 20 Dec?" sets both to 20 Dec.

## Supersession

When re-proof at time $t$ produces a different answer $r'$ for the same (advisory, product):

$$
r.\text{validTo} \leftarrow t, \quad
r.\text{supersededBy} \leftarrow r'.\text{id}, \quad
r'.\text{supersedes} \leftarrow r.\text{id}, \quad
r'.\text{validFrom} \leftarrow t, \quad
r'.\text{recordedAt} \leftarrow t .
$$

$r$ is never deleted, and its `recordedAt` stays as it was. If $r$ turns out to have been wrong from the start (not just outdated), set $r.\text{invalidatedAt} \leftarrow t$ as well: it is then hidden for transaction times after $t$ but still visible to as-of queries before $t$. A `withdrawal` leaf in the log records the change (see [05](05-merkle-log.md)).

Invariant checked by `verify`: for each (advisory, product), the valid intervals of non-invalidated records do not overlap.

$$
\forall r_1 \ne r_2 :\ [r_1.\text{validFrom}, r_1.\text{validTo}) \cap [r_2.\text{validFrom}, r_2.\text{validTo}) = \emptyset .
$$

## Freshness

A statement is fresh at time $t$ iff $t - t_{\text{obs}} \le F$ where $t_{\text{obs}}$ is the oldest oracle observation in its receipt and $F$ is the contract's `freshnessMs` (24 hours for the demo). Omega's receipt-freshness rule enforces this at promotion; the nightly re-proof enforces it after publication.

## Re-proof triggers

Let $D$ be the set of files changed on `main` since the statement's base commit, and $\pi$ the evidence path (functions on the Jelly path from an entry point to the nearest point before $S$, plus the modules that import the vulnerable package). Re-proof is triggered when

$$
D \cap \mathrm{files}(\pi) \ne \emptyset
\;\;\vee\;\;
\text{lockfile} \in D
\;\;\vee\;\;
\text{new route added}
\;\;\vee\;\;
t - t_{\text{obs}} > F .
$$

The first three are cheap to compute from `git diff --name-only`. Any one of them sends the advisory back into the queue with the new base commit in its idempotency key.

## Sources

Omega memory docs (bitemporal envelopes, supersession planning); Rasmussen et al., Zep, arXiv 2501.13956; Nair, arXiv 2612.06042.
