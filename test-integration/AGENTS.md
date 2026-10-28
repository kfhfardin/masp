# test-integration

The only place integration tests live. An integration test is anything that runs more than one package, a real process, or real I/O (database file, network, OpenCode).

## Rule (T6)

Do not create a file here unless its id has `status: approved` in `TESTING.md`. Propose first: add a row with id, file name, what it exercises, why it must exist, what it proves, status `pending`. Wait for the owner.

## Naming

`I<n>-<slug>.test.ts`, matching the `TESTING.md` row exactly. One file per approved id.

## Running

`npm run test:integration` (vitest project `integration`, 60 s timeout). Tests must start what they need (a `masp serve` on a temp data dir, an OpenCode service) and stop it, leaving nothing behind.

## Do not

- Put helpers that core code could import here; nothing under `src/` may import from this directory.
- Hit the network beyond `127.0.0.1`.
- Fold a new path or operation into an existing test to avoid an approval. Each unique path or operation is covered by exactly one approved test, as recorded in the coverage matrix.
