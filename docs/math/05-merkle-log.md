# 05. The evidence log: DSSE envelopes in an RFC 9162 Merkle tree

## Leaves: signed envelopes

Each statement, receipt or withdrawal is an in-toto Statement v1 (JSON), wrapped in a DSSE envelope. DSSE signs the **pre-authentication encoding**, not the raw payload:

$$
\mathrm{PAE}(\text{type}, \text{body}) = \texttt{"DSSEv1"} \;\Vert\; \texttt{SP} \;\Vert\; \mathrm{LEN}(\text{type}) \;\Vert\; \texttt{SP} \;\Vert\; \text{type} \;\Vert\; \texttt{SP} \;\Vert\; \mathrm{LEN}(\text{body}) \;\Vert\; \texttt{SP} \;\Vert\; \text{body}
$$

where SP is one space byte and LEN is the byte length in ASCII decimal with no leading zeros. Type is `application/vnd.in-toto+json`. The signature is Ed25519 over the PAE bytes (`crypto.sign(null, pae, privateKey)` in Node). Binding the type into the signed bytes stops an attacker from replaying a valid signature under a different payload type.

The leaf data $d_j$ is the canonical bytes of envelope $j$ (as written to `evidence/leaves/NNNNNN.dsse.json`).

## The tree (RFC 9162 section 2.1.1)

For an ordered list $D_n = (d_0, \dots, d_{n-1})$:

$$
\mathrm{MTH}(\{\}) = H(\,)
$$

$$
\mathrm{MTH}(\{d_0\}) = H(\texttt{0x00} \Vert d_0)
$$

$$
\mathrm{MTH}(D_n) = H\big(\texttt{0x01} \Vert \mathrm{MTH}(D[0:k]) \Vert \mathrm{MTH}(D[k:n])\big), \quad k = \text{largest power of 2 smaller than } n .
$$

The `0x00` and `0x01` prefixes separate leaf hashes from interior hashes, so no leaf can be passed off as an interior node (a second-preimage attack on the tree shape).

## Inclusion proof (section 2.1.3)

$\mathrm{PATH}(m, D_n)$ is the list of sibling hashes from leaf $m$ to the root:

$$
\mathrm{PATH}(0, \{d_0\}) = \{\}
$$

$$
\mathrm{PATH}(m, D_n) =
\begin{cases}
\mathrm{PATH}(m, D[0:k]) \,:\, \mathrm{MTH}(D[k:n]) & m < k \\
\mathrm{PATH}(m - k, D[k:n]) \,:\, \mathrm{MTH}(D[0:k]) & m \ge k
\end{cases}
$$

Size is at most $\lceil \log_2 n \rceil$ hashes. Verification (section 2.1.3.2) walks the path with the leaf index and tree size, using the bit pattern of the index to decide left or right at each level, and compares the result to the signed root. Port the algorithm from the RFC text, not from memory; `transparency-dev/merkle/proof/verify.go` (`VerifyInclusion`) is the reference to diff against.

## Consistency proof (section 2.1.4)

Shows that the tree of size $m$ is a prefix of the tree of size $n$, so nothing earlier was changed or removed:

$$
\mathrm{PROOF}(m, D_n) = \mathrm{SUBPROOF}(m, D_n, \text{true})
$$

$$
\mathrm{SUBPROOF}(m, D[0:m], b) = \begin{cases} \{\} & b = \text{true} \\ \{\mathrm{MTH}(D[0:m])\} & b = \text{false} \end{cases}
$$

$$
\mathrm{SUBPROOF}(m, D_n, b) =
\begin{cases}
\mathrm{SUBPROOF}(m, D[0:k], b) \,:\, \mathrm{MTH}(D[k:n]) & m \le k \\
\mathrm{SUBPROOF}(m - k, D[k:n], \text{false}) \,:\, \mathrm{MTH}(D[0:k]) & m > k
\end{cases}
$$

for $m < n$. Verification is section 2.1.4.2; reference `VerifyConsistency`.

## Signed tree heads

After each night: $\mathrm{STH} = \mathrm{Sign}_{sk}(\text{size}, \text{root}, \text{timestamp})$, written to `evidence/sth/NNNNNN.json`. `lucubra verify`:

1. Checks every envelope signature against `keys/lucubra.pub`.
2. Rebuilds the root from all leaves and compares it to the latest STH.
3. Checks a consistency proof between every pair of consecutive STHs (no rewrite between nights).
4. For each statement, checks its inclusion proof.
5. For each `fixed` statement, checks that its subject commit is an ancestor of `main` (`git merge-base --is-ancestor`).
6. For each superseded statement, checks that a withdrawal leaf names it.

## Test vectors

- RFC 9162 section 2.1.5 worked example: a seven-leaf tree with its inclusion and consistency proofs.
- `transparency-dev/merkle/testonly`: leaf inputs, node hashes, root hashes for many sizes. Port them to `test/vectors/rfc9162.ts`.
- DSSE: a fixed payload and a fixed test key; assert PAE bytes exactly and that a one-byte change in type or body fails verification.

## What the log does not prove

It proves that nothing was rewritten **after** a tree head was seen by someone, and that each statement was signed by the holder of the key. It does not prove the statement is true (that is the oracles' job) and does not stop the key holder from forking the log before anyone saw a tree head. Publishing each STH hash in the repo's commit history (and, as a stretch, in a public transparency log such as Rekor) narrows that window.

## Sources

RFC 9162 sections 2.1.1 to 2.1.5; DSSE `protocol.md`; in-toto Statement v1; Crosby and Wallach, USENIX Security 2009; transparency-dev/merkle.
