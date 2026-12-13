# Post drafts

**Status: drafts, not approved, not published.** Each post needs the owner's approval of the text and the channel before anything is posted. Every number below comes from the [transcripts](transcripts/); link the repository only once it is public at a reviewed revision.

## 1. Stale receipt

### LinkedIn

> My coding agent said "tests pass". They did, on the previous commit.
>
> It ran the tests, kept editing, committed again and reported done. Nothing was lying on purpose; the evidence was just for code I was no longer looking at.
>
> r8stack writes a receipt bound to the exact revision it checked. When I asked whether the current commit was verified, it answered `state: stale`: the receipt was for a different revision. One more `r8stack verify` on the new commit and it said `state: current`, `verdict: passed`.
>
> The point is not catching the agent out. It is knowing which code the green check belongs to.
>
> Full transcript and a script to reproduce it: [link to the repository]

### GitHub (discussion or release note)

> **Receipts are bound to a revision.** `r8stack verify` records which commit and tree state it checked. `r8stack assess` compares that with `HEAD`: in the recorded demo, a commit made after verification gives `state: stale` and exit 2, and re-verifying gives `state: current`. Reproduce with `node scripts/content-demos.mjs`; transcript in `docs/content/transcripts/stale-receipt.txt`.

## 2. A test that protects nothing

### LinkedIn

> "The cart total is covered by a test." It was. The test also passed when the total ignored quantities entirely.
>
> r8stack's proof runs the same test three times in throwaway worktrees: on the working code, on a deliberately broken copy, and on the restored code. Working passed, broken passed, restored passed: `missed`. The test protected nothing about quantities.
>
> After adding one assertion with a quantity of 2, the same proof gave working passed, broken failed at that assertion, restored passed: `caught`.
>
> A passing test tells you the code runs. A test that fails when its bug comes back tells you it protects something.
>
> Transcript and reproduction: [link to the repository]

### GitHub

> **Regression proof: does the test notice its bug?** `r8stack proof` runs a named test against working, broken and restored code in disposable worktrees. In the recorded demo the sample shop's test passed against a `total()` that dropped quantities (`missed`, exit 1); the strengthened test failed at the intended assertion (`caught`, exit 0). Transcript: `docs/content/transcripts/weak-test.txt`.

## 3. Layout shift

### LinkedIn

> The agent added a promo banner to checkout and said the page looked fine. In a screenshot, it did.
>
> The banner arrives a moment after load and pushes the Pay button down. A screenshot taken after it settles cannot show that. r8stack's frontend check measures layout shift while the page loads: 0.016 on desktop and 0.021 on mobile, against a budget of 0.01 I set for checkout. Fail on both.
>
> The fix was one line of CSS reserving the banner's space. Same check: passed.
>
> Transcript and reproduction: [link to the repository]

### GitHub

> **Frontend checks measure what a screenshot cannot.** `r8stack frontend` loads local pages at desktop and mobile sizes and fails on measured layout shift above the configured budget. In the recorded demo a late banner shifted checkout by 0.016 (desktop) and 0.021 (mobile) against 0.01; reserving its space passed. Transcript: `docs/content/transcripts/layout-shift.txt`.
