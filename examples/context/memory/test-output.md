---
name: test-output
description: New test files need a plain-English heading in test/reporter.mjs, and test names describe behavior in plain English.
tags: [testing]
---

# Test output

`pnpm test` runs every `test/*.test.mjs` file through `test/reporter.mjs`, which prints one heading per file from its `AREAS` list. A new test file adds its line there.
