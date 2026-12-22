# Contributing

## Development checks

```bash
npm ci
npm audit
npm run typecheck
npm test
npm run build
npm run test:mcp
```

Run the real packaging integration tests on an Ubuntu worker with the prerequisites from the README:

```bash
RUN_DEBIAN_INTEGRATION=1 RUN_ROOT_INTEGRATION=1 PIUPARTS_BASETGZ=/path/to/base.tgz npm run test:integration
```

The root integration test installs and purges `hello-native`; run it only in a disposable CI environment.

## Change guidelines

- Keep workspace path validation and single-use elevation tokens intact.
- Do not log credentials, tokens, environment variables, or sudo passwords.
- Add unit coverage for schema, parser, safety, and diagnostic changes.
- Add integration coverage for packaging behavior changes.
- Update the README when tool inputs, outputs, or confirmation flows change.
- Record prioritization and upgrade trade-offs in `docs/ENHANCEMENTS.md`.
