# Learning tests

Tests that pin how the API uses TanStack DB collections. No test flow runs them: the rest of the API's tests run only through `bun run test:local:services`.

They need the external test services. Start them with `bun scripts/test-services-up.ts` at the repo root, run the command below, then stop them with `bun scripts/test-services-down.ts`.

```sh
cd apps/openlayer-api && bun run test:learning
```
