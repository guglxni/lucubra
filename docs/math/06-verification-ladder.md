# 06. The verification ladder

## Why a ladder

Automatically generated patches often pass the tests they were checked against and are still wrong (Smith et al., FSE 2015; Ahmed et al., arXiv 2511.16858 on SWE-bench). Each rung is a filter that a bad patch has some chance of slipping through. The ladder only merges patches that pass all rungs.

Let $\text{bad}$ mean "the patch is wrong" and $\pi_r = P(\text{pass rung } r \mid \text{bad})$. If the rungs failed independently:

$$
P(\text{merge} \mid \text{bad}) = \prod_{r=1}^{8} \pi_r .
$$

They are not independent (a patch that fools the suite often fools coverage too), so treat this product as an optimistic lower bound and use rungs that look at **different things**: the diff text, a test the Fixer never saw, the whole suite, line coverage, mutation, a reviewer model, static analysis.

## Rung 1: diff policy (deterministic)

Reject if any of: a test file deleted or a test removed; `.skip`, `.only`, `xit`, `it.todo` added; `eval`, `Function(`, `Reflect.` or `__proto__` added; any path under `auth/`, `payments/`, `migrations/`, `.github/workflows/`; more than $L$ changed lines (default 200). Cost 0, false-reject rate low, catches the cheapest cheats.

## Rung 2: hidden reproduction

Let $t_r$ be the probe or repro test. It is generated before the fix and **not shown** to the Fixer. Pass iff

$$
\mathrm{fail}(t_r, P_{\text{base}}) \wedge \mathrm{pass}(t_r, P_{\text{patched}}).
$$

For a dependency upgrade there is no behaviour to reproduce, so the rung is replaced by: the advisory is absent from `osv-scanner` output on the branch and no new advisory appears.

## Rung 3: full suite

All tests pass with `npm ci --ignore-scripts` in a clean worktree.

## Rung 4: changed-line coverage

Let $C$ be the set of executable lines added or changed by the diff (from `git diff -U0` intersected with lines lcov reports as instrumentable), and $K \subseteq C$ those executed by at least one test (lcov `DA:<line>,<hits>` with hits $> 0$):

$$
\text{cov}_\Delta = \frac{|K|}{|C|}, \qquad \text{pass} \iff \text{cov}_\Delta = 1 \;\;(\text{or } C = \emptyset).
$$

100% on changed lines is achievable because diffs are small; it is the reason rung 6 exists.

## Rung 5: mutation on changed ranges

Stryker mutates only the changed ranges (`--mutate src/file.ts:12-30`). With $M$ valid mutants (excluding compile errors and timeouts as Stryker counts them) and $D$ detected (killed):

$$
\text{score} = \frac{D}{M}, \qquad \text{pass} \iff \text{score} \ge \text{thresholds.break}.
$$

Plus one hard requirement for security fixes: the mutant that deletes the guard (or reverts the version bump's effect) must be killed by $t_r$. Coverage says a line ran; mutation says a test would notice if the line were wrong.

## Rung 6: kill survivors

One Tirion round with the list of surviving mutants, asked only to add tests (hooks block edits outside `test/`). Then rung 5 again. One round only, so the night cannot loop.

## Rung 7: critic (veto only)

Tirion in `--mode ask` with the Critic agent reads the diff, the advisory and the ladder results and answers `approve` or `veto: <reason>`. A veto stops the merge; an approve adds nothing by itself. A model reviewer is a correlated, weak oracle, so it can only remove patches.

## Rung 8: SonarQube gate and merge

The PR analysis must report the quality gate as passed (`get_project_quality_gate_status` for the PR, or the check run). Then `gh api -X PUT repos/{owner}/{repo}/pulls/{n}/merge`. After merge, the `fixed` statement's subject is the merge commit.

## Recording

Each rung writes a `RungResult` with the SHA-256 of its artifact (diff, lcov, Stryker JSON report, critic transcript, gate response). The receipt's `ladder[]` lets anyone re-run a rung and compare hashes.

## Sources

Smith et al., FSE 2015; Ahmed et al., arXiv 2511.16858; Meta ACH, arXiv 2501.12862; StrykerJS docs (incremental, thresholds); Google AI-powered patching; DeepMind CodeMender.
