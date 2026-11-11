# platform/adapters

The ONLY place provider SDKs may be imported (BRS 7.1). Business code imports the interfaces from
`@northgate/platform-adapters` and never an SDK. Enforced by the `no-restricted-imports` rule in
`eslint.config.mjs` and tested in `tests/lint/provider-sdk-boundary.test.ts`.

Layout: `src/<kind>/index.ts` holds the interface and factory. Provider implementations go in
`src/<kind>/<provider>/` when they are built. In Block 1 only the interfaces and factories exist;
unimplemented providers throw at construction so nothing silently falls back.
