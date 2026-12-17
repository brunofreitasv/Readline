# Editorial review continuity

## Problem and scope

Applying an editorial suggestion creates a new immutable revision. A factual
finding in the prior revision must not vanish merely because its revision ID
changed while the quote is still present. The author also needs a way to guide
a factual check to a public source the predefined topics do not cover.

- Carry prior unsettled factual findings on the same article's current
  original. Show their provenance and mark changed or ambiguous context.
- Require exact acknowledgment of current findings and carried warnings on
  the server before publication. Keep the already-live retry and Buffer
  distribution semantics unchanged.
- Reuse evidence only for the same title and exact unique quote, surrounding
  block, preceding block and closest heading. Prior outcomes are not a new
  check. An insufficient fresh result cannot clear a prior contradiction.
- Let the owner supply up to three explicit public sources or ask for a
  recheck. Never send an article-derived search query or request an arbitrary
  URL; use the fixed Tavily endpoint and require exact match for a supplied
  HTTPS URL.
- Show optional grounded factual correction suggestions without an apply
  action. The author still edits and decides what to publish.

No new distribution, external posting, hosted migration execution or article
publication is part of this change.
