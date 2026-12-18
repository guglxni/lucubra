# 01. Reachability

## Definitions

Let the target app plus its dependencies be a program $P$. A call graph is $G = (V, E)$ where $V$ is the set of functions and $(f, g) \in E$ means $f$ may call $g$.

- $A \subseteq V$: entry points, the functions an outside caller can trigger (HTTP route handlers, CLI commands, exported library API).
- $S \subseteq V$: vulnerable symbols named by the advisory (for GHSA-35jh-r3h4-6jhm, $S = \{\texttt{lodash.template}\}$).
- $\mathrm{Reach}_G(A) = \{ v \in V : \exists\, a \in A,\ a \leadsto_G v \}$, the nodes reachable from $A$ along edges of $G$.

The advisory is **statically reachable** iff $S \cap \mathrm{Reach}_G(A) \neq \emptyset$.

## Two approximations of the truth

Let $G^*$ be the true call relation over all real executions. No tool computes $G^*$ exactly.

| Oracle | Approximates | Safe direction |
| --- | --- | --- |
| Jelly call graph $G_J$ | Over-approximation if sound: $G^* \subseteq G_J$ | "Not reachable in $G_J$" implies not reachable in $G^*$, **only if** $G_J$ is sound |
| Probe test (an execution trace $\tau$) | Under-approximation: $G_\tau \subseteq G^*$ | "Reached in $\tau$" implies reachable in $G^*$, always |

So the two oracles are complementary:

$$
\text{probe reached } S \;\Rightarrow\; \texttt{affected candidate (certain reach)}
$$

$$
S \cap \mathrm{Reach}_{G_J}(A) = \emptyset \;\Rightarrow\; \texttt{not\_in\_execute\_path candidate (as good as } G_J\text{'s soundness)}
$$

JavaScript call graphs are not fully sound in practice (dynamic property access, `eval`, `require` with computed names). Jelly's approximate interpretation (`--approx`, PLDI 2024) adds dynamically observed edges to reduce this. Because static "not reachable" can be wrong in exactly the dangerous direction, Lucubra never promotes it alone (see [02](02-oracle-fusion.md)).

## Decision table used by `src/vex/promote.ts`

| Jelly | Probe | Refuter | Result before quorum |
| --- | --- | --- | --- |
| not reachable | not reached, mutation check passed | failed to refute | `not_affected` / `vulnerable_code_not_in_execute_path` candidate |
| not reachable | reached | any | conflict: `under_investigation` (static graph missed an edge; log a lesson) |
| reachable | reached | any | `affected` candidate |
| reachable | not reached | any | `under_investigation` unless taint analysis says the input is not attacker controlled |
| unknown (timeout) | any | any | probe alone cannot promote; `under_investigation` |

## The mutation check on the probe

A probe that never exercises the call site proves nothing. Let $m$ be a mutant that removes or short-circuits the call to $s \in S$ (or the guard in front of it). The probe $t$ is **sensitive** to $s$ iff

$$
\mathrm{out}(t, P) \neq \mathrm{out}(t, m(P)).
$$

For an `affected` claim the spy assertion must flip when the call is removed. For a `not_affected` claim the probe must at least drive every route in $A$ (route coverage $= 1$) so that "not reached" is a statement about all entry points, not about the one the agent tried. Stryker's `--mutate file:start-end` restricts mutation to the call site.

## Controllability

Reachability is necessary but not sufficient for exploitability. `vulnerable_code_cannot_be_controlled_by_adversary` needs a second fact: no attacker-controlled source flows into the vulnerable argument. For GHSA-r5fr-rjxr-66jc the vulnerable input is the key names of `options.imports`; if the app calls `_.template` with a constant `imports` object, the call is reachable but not controllable. SonarQube's taint analysis (source to sink flows in the `jssecurity`/`tssecurity` rules) is the oracle for this; a flow from a request parameter to the sink defeats the claim.

Formally, with sources $Src$ (request bodies, headers, query strings) and the vulnerable parameter $p_s$:

$$
\text{controllable}(s) \iff \exists\, x \in Src : x \rightsquigarrow_{\text{data}} p_s .
$$

## Fast path

`component_not_present` is decided without any graph: the package is listed only under dev dependencies in the lockfile, or no file from it appears in the production bundle. Pashchenko et al. (ESEM 2018) report that about one in five vulnerable dependencies falls in this class, so the fast path saves model spend on a large share of the queue.

## Sources

Nielsen, Torp, Møller, ISSTA 2021; Laursen, Xu, Møller, PLDI 2024; Ponta, Plate, Sabetta, arXiv 1806.05893; Pashchenko et al., ESEM 2018; Kang et al., ISSTA 2022 (Test Mimicry); VESTA, arXiv 2312.09564. Links in [../RESEARCH.md](../RESEARCH.md).
