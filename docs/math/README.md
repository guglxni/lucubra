# The maths behind Lucubra

Seven short notes. Each states the definitions, the formula the code implements, where in the code it lives, and the paper or spec it comes from. Formulas use GitHub's `$...$` math rendering.

| File | Question it answers | Code |
| --- | --- | --- |
| [01-reachability.md](01-reachability.md) | When can we claim vulnerable code is not in the execute path? | `src/oracle/jelly.ts`, `src/probe/` |
| [02-oracle-fusion.md](02-oracle-fusion.md) | How many independent checks before a claim is trusted, and why distinct kinds? | `src/vex/contract.ts`, `src/vex/promote.ts` |
| [03-temporal-validity.md](03-temporal-validity.md) | What was true, what did we say, and when? | `src/vex/supersede.ts`, Omega memory |
| [04-prioritisation.md](04-prioritisation.md) | What to look at first with a fixed nightly budget? | `src/triage/rank.ts`, `src/budget.ts` |
| [05-merkle-log.md](05-merkle-log.md) | How does anyone check the log was not rewritten? | `src/audit/merkle.ts`, `src/audit/dsse.ts` |
| [06-verification-ladder.md](06-verification-ladder.md) | How do we reject patches that only look right? | `src/verify/` |
| [07-evaluation.md](07-evaluation.md) | How good is the desk, and how sure are we of that number? | `src/report/`, calibration night |

Notation used throughout: $\mathbb{1}[\cdot]$ is the indicator function, $|X|$ the size of a set, $\Vert$ byte concatenation, $H$ SHA-256.

Numbers marked **illustrative** are worked examples, not measurements.
