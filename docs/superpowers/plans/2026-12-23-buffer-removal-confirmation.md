# Per-send Buffer absence confirmation

Bruno approved individual confirmation instead of leaving ambiguous Buffer receipts unresolved forever. A failed or empty provider lookup is not proof of absence. The Studio owner may attest that the exact receipt is absent from the channel's queue, drafts and approval list. This is not confirmation that the post was removed from a social network.

- [x] Add a DB regression for two unresolved sends on the same channel; test the owner, exact receipt, archived deletion, version boundary, no active leases, and no known sending/published or missing receipt.
- [x] Add an authenticated and scoped SQL action. Record the individual disposition and check time, stop reconciliation for it and wake the existing removal worker. Only that worker finalizes permanent deletion after all receipts are resolved.
- [x] Add a per-send, localized Studio confirmation dialog with publication version/date and exact receipt ID. Confirm explicitly; cancel by button or Escape.
- [x] Exercise the Studio entry point on the loopback fixture, including cancel, confirm one send, confirm both and finish with the existing worker. Run unit, SQL, lint and type checks. Update PR #9 only; no production mutation.
