# 07. Evaluation and calibration

Two places Lucubra measures itself: the seeded target app (known ground truth, every night) and the calibration night on VEX-Bench (independent benchmark, once).

## Verdict metrics (binary)

Positive class: **vulnerable** (affected). On $n$ cases with true positives $TP$, false positives $FP$, false negatives $FN$:

$$
\text{precision} = \frac{TP}{TP + FP}, \quad
\text{recall} = \frac{TP}{TP + FN}, \quad
F_1 = \frac{2\,\text{precision}\cdot\text{recall}}{\text{precision} + \text{recall}} .
$$

The costly error for a VEX desk is a **false negative**: saying `not_affected` when it is affected. Report it on its own line:

$$
\text{false-not-affected rate} = \frac{FN}{TP + FN} = 1 - \text{recall}.
$$

On the seeded app the target is zero.

## Justification metrics (multiclass)

For the reason, with classes $j = 1..J$ (VEX-Bench's 12 categories, or OpenVEX's five justifications after the mapping in DESIGN section 7) and per-class $F_{1,j}$:

$$
\text{macro-}F_1 = \frac{1}{J} \sum_{j=1}^{J} F_{1,j}, \qquad
\text{weighted-}F_1 = \sum_{j=1}^{J} \frac{n_j}{n} F_{1,j}.
$$

Macro-F1 treats rare justifications as equally important, which is the point: VEX-Bench found agents weakest exactly there. Report both, and say which classes had fewer than five cases.

## Confidence intervals: Wilson score

With $k$ correct out of $n$, $\hat p = k/n$ and $z = 1.96$ for 95%:

$$
\frac{\hat p + \frac{z^2}{2n}}{1 + \frac{z^2}{n}} \;\pm\; \frac{z}{1 + \frac{z^2}{n}} \sqrt{\frac{\hat p (1 - \hat p)}{n} + \frac{z^2}{4n^2}}
$$

(Wilson, JASA 1927). It behaves well at small $n$ and near 0 or 1, unlike $\hat p \pm z\sqrt{\hat p(1-\hat p)/n}$.

**Illustrative:** 16 correct of 20 gives $[0.584, 0.919]$; 60 of 75 gives $[0.696, 0.875]$. With about 20 calibration cases, the interval is roughly 0.33 wide, so the report must not claim Tirion "beats" a published number unless the intervals do not overlap.

For F1 itself there is no closed form; bootstrap it (resample cases with replacement 1,000 times, take the 2.5th and 97.5th percentiles).

## Calibration of stated confidence

If the report shows a confidence score (see [02](02-oracle-fusion.md)), check it with the Brier score over $n$ claims with predicted probability $f_i$ and outcome $y_i \in \{0, 1\}$:

$$
\text{Brier} = \frac{1}{n} \sum_{i=1}^{n} (f_i - y_i)^2 ,
$$

and a reliability table (bin $f_i$ into tenths, compare mean $f$ with observed frequency per bin). Lower Brier is better; always predicting 0.5 scores 0.25.

## Cost

$$
\text{cost per correct verdict} = \frac{\text{total USD}}{TP + TN}.
$$

VEX-Bench reports cost per run for its harnesses; Lucubra reports the same for Tirion from the summed `usage` in `result-json`.

## What the calibration night reports

| Line | Formula |
| --- | --- |
| Cases run, languages | $n$, breakdown |
| Verdict F1 with bootstrap 95% CI | above |
| False-not-affected rate with Wilson CI | above |
| Justification macro-F1 and weighted-F1 | above |
| Cost total and per correct verdict | above |
| Comparison to published harnesses | only the paper's numbers, cited, with our CI |

## Sources

VEX-Bench (arXiv 2609.08040 and repo `evaluate metrics`); Wilson 1927, DOI 10.2307/2276774.
