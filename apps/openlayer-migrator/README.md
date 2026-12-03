# openlayer-migrator

Applies the Drizzle migrations in `packages/db/drizzle` to `DATABASE_URL`:

```sh
DATABASE_URL=postgres://... bun apps/openlayer-migrator/index.js packages/db/drizzle
```

The compose `migrate` service runs its bundle once per boot, and devstack runs this file, so dev and production apply migrations with the same code.

It lives outside `packages/db` because that package is isomorphic: its schemas load in the browser, so its source imports no Postgres driver.
