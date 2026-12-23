# RESEARCH

Papers and reports this design draws on, what each says, and exactly where it shows up in Lucubra. Links were opened or found through search between 17 and 18 Dec 2026. Preprints are marked; treat their numbers as the authors' claims.

## 1. The problem: VEX quality

| Source | What it says | Used in |
| --- | --- | --- |
| Nair, "Not Affected, Says Who? An Empirical Study of the Transparency and Verifiability of Vulnerability Exploitability eXchange (VEX) Claims", [arXiv 2612.06042](https://arxiv.org/pdf/2612.06042) (preprint, Dec 2026, single author) | 129,986 vendor VEX documents: SUSE gives no reason on 8.8 million `not_affected` statements; suppliers disagree on 9.2% to 28.9% of comparable cases; Red Hat removed 281,259 files with no withdrawal record. Asks for justification, evidence, assessment time and withdrawal records | The four statement properties (DESIGN section 3), `verify` checks, morning report |
| OpenSSF, ["Signal in the noise"](https://openssf.org/blog/2026/01/08/signal-in-the-noise-an-industry-wide-perspective-on-the-state-of-vex/) (8 Jan 2026) | "Trust is currently based on where the file is hosted rather than cryptographic proof" | DSSE signatures and the Merkle log |
| CISA, [VEX minimum requirements](https://cisa.gov/news-events/alerts/2023/04/21/cisa-releases-two-sbom-documents) | Minimum elements of a VEX document and statuses | OpenVEX field coverage |
| [OpenVEX spec](https://github.com/openvex/spec/blob/main/OPENVEX-SPEC.md) | Fields, four statuses, five justifications | Statement schema |
| European Commission, [CRA reporting](https://digital-strategy.ec.europa.eu/en/policies/cra-reporting) | From 11 Sep 2026 manufacturers report actively exploited vulnerabilities: early warning in 24 h, notification in 72 h | KEV-first queue, report section |

## 2. Reachability and exploitability

| Source | What it says | Used in |
| --- | --- | --- |
| Nielsen, Torp, Møller, "Modular call graph construction for security scanning of Node.js applications", ISSTA 2021 ([paper page](https://cs.au.dk/~amoeller/papers/jam), DOI [10.1145/3460319.3464836](https://doi.org/10.1145/3460319.3464836)) | Call-graph-based scanning reduces false positives by 81% versus `npm audit` with no false negatives in their study | Tracer oracle (Jelly) |
| Laursen, Xu, Møller, approximate interpretation, PLDI 2024 (DOI [10.1145/3656424](https://doi.org/10.1145/3656424)) | Dynamic hints improve JS call graph recall | Jelly `--approx` option |
| Chakraborty et al., "Indirection-bounded call graph analysis", ECOOP 2024 (DOI [10.4230/LIPIcs.ECOOP.2024.10](https://doi.org/10.4230/LIPIcs.ECOOP.2024.10)) | Trade precision for speed by bounding indirection | Jelly `--max-indirections` when the night runs long |
| Ponta, Plate, Sabetta, "Beyond metadata", [arXiv 1806.05893](https://arxiv.org/abs/1806.05893) | Combine static and dynamic reachability for open source vulnerabilities | Two oracle kinds (static plus execution) |
| Pashchenko et al., "Vulnerable open source dependencies: counting those that matter", ESEM 2018, [arXiv 1808.09753](https://arxiv.org/pdf/1808.09753) | About 20% of vulnerable dependencies are not deployed; separating them changes priorities | Fast path (`component_not_present`) |
| Kang et al., "Test Mimicry to assess the exploitability of library vulnerabilities", [ISSTA 2022](https://conf.researchr.org/details/issta-2022/issta-2022-technical-papers/41/Test-Mimicry-to-Assess-the-Exploitability-of-Library-Vulnerabilities) | Generate client tests that mimic the library's own vulnerability tests to show exploitability | Prober starts from the fix commit's test |
| VESTA, [arXiv 2312.09564](https://www.arxiv.org/abs/2312.09564) (ICSE 2024) | Search-based test generation guided toward vulnerable library code | Probe search from entry points |
| Shi et al. (13 authors), "VEX-Bench", [arXiv 2609.08040](https://arxiv.org/abs/2609.08040v1) (repo lists EMNLP 2026; acceptance stated only in the README) | 75 cases in Python, Java and Go; 9 models across 3 harnesses; best near 80% F1 on vulnerable or not; only one model passes 70% macro-F1 on the justification | Justifier and Refuter debate on the reason; calibration night |
| Iranmanesh et al., "ZeroFalse", [arXiv 2510.02534](https://arxiv.org/abs/2510.02534) | LLM adjudication of static analysis alerts with flow context and CWE-specific prompts sharply cuts false alarms | CWE-specific prompts for Justifier and Refuter |

## 3. Verifying agent output

| Source | What it says | Used in |
| --- | --- | --- |
| Du et al., "Improving factuality and reasoning through multiagent debate", [ICML 2024](https://proceedings.mlr.press/v235/du24e.html) | Several agents debating over rounds beats one agent | Omega society `assignmentPolicy: "debate"` |
| Smith, Barr, Le Goues, Brun, "Is the cure worse than the disease?", [FSE 2015](https://people.cs.umass.edu/~brun/pubs/pubs/Smith15fse.pdf) | Automated patches often overfit the tests they were checked against | Hidden repro test, mutation rung, critic |
| Meta, "Mutation-guided LLM-based test generation (ACH)", [arXiv 2501.12862](https://arxiv.org/abs/2501.12862) | Generate tests that kill specific mutants | Kill-survivors rung, probe mutation check |
| Wu et al., "How effective are neural networks for fixing security vulnerabilities", ISSTA 2023, [arXiv 2305.18607](https://arxiv.org/abs/2305.18607) | LLMs fixed about 20% of Java vulnerabilities in their benchmark | Why most nights end in a statement, not a fix |
| Google, [AI-powered patching](https://research.google/pubs/ai-powered-patching-the-future-of-automated-vulnerability-fixes/) | About 15% of sanitizer bugs fixed automatically in their study, with heavy validation | Ladder design, honest fix-rate expectations |
| DeepMind, [CodeMender](https://deepmind.google/discover/blog/introducing-codemender-an-ai-agent-for-code-security/) | Security agent that validates patches with critique and tests | Critic rung (veto only) |
| Ahmed et al. (IBM), "Investigating test overfitting on SWE-bench", [arXiv 2511.16858](https://arxiv.org/abs/2511.16858) | Agent patches that pass the visible tests can still overfit them | Hidden repro test kept from the Fixer |
| Agentless, [arXiv 2407.01489](https://arxiv.org/abs/2407.01489); SWE-agent, [arXiv 2405.15793](https://arxiv.org/abs/2405.15793); AutoCodeRover, [arXiv 2404.05427](https://arxiv.org/abs/2404.05427) | Localise, repair, validate; agent tool design | Fixer task file shape |
| Sonar, ["The coding personalities of leading LLMs"](https://www.sonarsource.com/resources/the-coding-personalities-of-leading-llms/) (Aug 2025) | LLM code carries security and maintainability issues that static analysis catches | Why the SonarQube gate is the last rung |

## 4. Memory and learning between nights

| Source | What it says | Used in |
| --- | --- | --- |
| Shinn et al., "Reflexion", [arXiv 2303.11366](https://arxiv.org/abs/2303.11366) | Agents improve from verbal reflections on failures | Learner lessons |
| Lin, Snell et al., "Sleep-time compute", [arXiv 2504.13171](https://arxiv.org/abs/2504.13171) | Precompute and consolidate while idle | Omega dream run between nights |
| Rasmussen et al., "Zep: a temporal knowledge graph", [arXiv 2501.13956](https://arxiv.org/abs/2501.13956) | Bitemporal edges with validity and transaction time | Statement supersession and as-of recall |

## 5. Prioritisation

| Source | What it says | Used in |
| --- | --- | --- |
| Jacobs et al., "Exploit Prediction Scoring System", [arXiv 1908.04856](https://arxiv.org/abs/1908.04856) | Probability of exploitation in the next 30 days | Queue order after KEV |
| Jacobs et al., "Enhancing vulnerability prioritization: data-driven exploit predictions with community-driven insights" (EPSS v3), [arXiv 2302.14172](https://arxiv.org/abs/2302.14172) | Improved model; efficiency and coverage trade-off | [math/04-prioritisation.md](math/04-prioritisation.md) |
| CISA KEV catalog | Known exploited vulnerabilities, authoritative list | Always first in the queue |

## 6. Logs and signatures

| Source | What it says | Used in |
| --- | --- | --- |
| [RFC 9162](https://www.rfc-editor.org/rfc/rfc9162) Certificate Transparency v2 | Merkle tree hash, inclusion and consistency proofs (sections 2.1.1 to 2.1.5) | `src/audit/merkle.ts`, test vectors |
| Crosby and Wallach, "Efficient data structures for tamper-evident logging", USENIX Security 2009 | History trees and consistency proofs | Signed tree heads |
| Torres-Arias et al., "in-toto", USENIX Security 2019 | Supply chain metadata and attestations | Receipt format |
| Newman et al., "Sigstore", CCS 2022 ([sigstore.dev](https://www.sigstore.dev/)) | Keyless signing and transparency | Stretch anchoring only |
| [DSSE protocol](https://github.com/secure-systems-lab/dsse/blob/master/protocol.md) | Envelope and PAE | `src/audit/dsse.ts` |

## 7. Statistics

| Source | Used in |
| --- | --- |
| Wilson, "Probable inference, the law of succession, and statistical inference", JASA 22(158):209-212, 1927, DOI [10.2307/2276774](https://doi.org/10.2307/2276774) | Confidence intervals on calibration accuracy ([math/07-evaluation.md](math/07-evaluation.md)) |

## 8. Sources deliberately not cited

- Condorcet jury theorem citations: the math docs state the binomial majority result directly instead of citing a secondary source we have not read.
- Snodgrass on temporal databases: the bitemporal model is described from Omega's own docs and Zep.
