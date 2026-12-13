# Project instructions

This project uses TypeScript and React.

@docs/agent-rules.md

## Commands

- Run `pnpm build` to build.
- Run `pnpm typecheck` before every commit.

## Working style

- Write clean, readable code.
- Always write a failing test before the fix, so the test proves the fix.
- The router lives in `src/old-router.ts`; read it before touching navigation.

- Keep pull requests small and focused on one change, and describe what was verified in the description.

## Safety

- Never push to main or deploy to production without the owner's approval.
