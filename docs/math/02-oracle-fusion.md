# 02. Oracle fusion and promotion

## The question

A claim $c$ (for example "GHSA-35jh-r3h4-6jhm is `not_affected` because `lodash.template` is not in the execute path") is checked by oracles $o_1, \dots, o_n$. Each oracle returns a verdict $v_i \in \{\text{support}, \text{refute}, \text{unknown}\}$ and has a kind $k_i$ (static analysis, execution, model judge, external). When is $c$ trusted enough to publish?

## Error model

For oracle $i$ let

- $\alpha_i = P(v_i = \text{support} \mid c \text{ false})$, its false support rate,
- $\beta_i = P(v_i = \text{refute} \mid c \text{ true})$, its false refute rate.

If the oracles err **independently**, the chance that $q$ supporting oracles all wrongly support a false claim is

$$
P(\text{false promotion}) = \prod_{i=1}^{q} \alpha_i .
$$

**Illustrative:** with $\alpha_{\text{jelly}} = 0.10$ and $\alpha_{\text{probe}} = 0.20$, two independent oracles give $0.02$; adding a refuter that misses with probability $0.30$ gives $0.006$.

## Why distinct kinds

Independence is the assumption that fails in practice. Two static analyses of the same source share blind spots (both miss a call made through `obj[name]()`). Model the shared failure with a common cause: with probability $\rho$ both err together, otherwise they err independently. For two oracles with equal rate $\alpha$:

$$
P(\text{both wrong}) = \rho\,\alpha + (1 - \rho)\,\alpha^2 .
$$

At $\rho = 1$ this is $\alpha$: the second oracle adds nothing. Execution evidence (a probe) and static evidence (a call graph) fail for different reasons, so their $\rho$ is lower. That is the reason for the contract fields:

```ts
quorum: { minDecisiveOracles: 2, minDistinctKinds: 2, minIndependentOracles: 2, requireRefutation: true }
```

`jelly` and `depcruise` are both `static_analysis`; together they never meet `minDistinctKinds = 2`.

## Refutation

`requireRefutation: true` means at least one oracle was asked to break the claim and failed. A refuter is an adversarial check: its value comes from searching for a counterexample (a route that reaches the sink, an input that controls it). In Omega, any decisive failed verdict fails the quorum receipt, so one successful refutation blocks promotion regardless of how many oracles supported.

Decision rule implemented by `decidePromotion` with the contract above:

$$
\text{promote}(c) \iff
\Big|\{i : v_i = \text{support}\}\Big| \ge 2
\;\wedge\;
\Big|\{k_i : v_i = \text{support}\}\Big| \ge 2
\;\wedge\;
\nexists\, i : v_i = \text{refute}
\;\wedge\;
\exists\, j \in \text{Refuters} : v_j \ne \text{refute}
\;\wedge\;
\text{now} - \min_i t_i \le F
$$

where $t_i$ is oracle $i$'s observation time and $F$ the freshness budget (24 hours). When the rule fails, `insufficientDisposition: "needs_human"` sends the claim to the morning report as `under_investigation`.

## A score for the report (not for the decision)

The decision is a rule, not a threshold on a number. For the morning report we still show a confidence score so a reader can sort. Using likelihood ratios under the independence assumption (naive Bayes):

$$
\operatorname{logit} P(c \mid v_{1..n}) = \operatorname{logit} P(c) + \sum_{i} \log \Lambda_i(v_i),
\qquad
\Lambda_i(\text{support}) = \frac{1 - \beta_i}{\alpha_i},\;
\Lambda_i(\text{refute}) = \frac{\beta_i}{1 - \alpha_i},\;
\Lambda_i(\text{unknown}) = 1 .
$$

The $\alpha_i, \beta_i$ come from the calibration night and the seeded target app. Until they are measured, the report prints the oracle list only and no score. Because independence overstates confidence, the score is labelled an upper bound.

## Debate between Justifier and Refuter

The verdict (affected or not) and the reason (which justification) are separate claims. VEX-Bench shows agents are much weaker on the reason. Lucubra runs an Omega society with `assignmentPolicy: "debate"` (up to three members, two rounds, majority, at most six calls per subtask).

If $n$ agents each pick the right justification with probability $p > 1/2$ independently, a strict majority is right with probability

$$
P_{\text{maj}}(n, p) = \sum_{k = \lfloor n/2 \rfloor + 1}^{n} \binom{n}{k} p^k (1 - p)^{n - k}.
$$

**Illustrative:** $P_{\text{maj}}(3, 0.7) = 0.784$, $P_{\text{maj}}(5, 0.7) = 0.837$, $P_{\text{maj}}(3, 0.8) = 0.896$. Agents running the same model are correlated, so the real gain is smaller; Du et al. (ICML 2024) report gains from debate empirically rather than from this formula. That is why debate output is a **model_judge** oracle that counts once toward the quorum, never three times.

## What gets written

Every oracle verdict and the promotion decision go into the receipt predicate (`oracles[]`, `promotion{}` in DESIGN section 4), so a reader can recompute the rule from the log.

## Sources

Omega ground-truth contract and quorum fields (Omega source, 18 Dec 2026); Du et al., ICML 2024; VEX-Bench, arXiv 2609.08040; ZeroFalse, arXiv 2510.02534.
