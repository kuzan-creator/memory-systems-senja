# Memory retrieval for memeval

A memory retrieval system for the memeval harness: given one case
(`{events, request}`), it answers with a ranked list of evidence ids.

Method: eligibility filtering from the bounty rules (own user, not
superseded/archived/resolved, not an open question, not pinned, in-scope),
then BM25 over the eligible events (content plus canonical name and
aliases), with a typo-tolerant matcher (prefix, transposition, insertion
and deletion — never a substitution, which is a different word), an
exact-alias bonus, a score gate that returns `[]` when nothing really
supports the query, and a small city-name fallback for "which city"
questions answered by a user turn.

Run: `node main.ts` reads the single `<id>.in` in `/input` (or
`$MAKEFUN_INPUT_DIR`) and writes `<id>.out` to `/output` (or
`$MAKEFUN_OUTPUT_DIR`). `node main.ts <input> <output>` also works.
