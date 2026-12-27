Issue #598 (Phase E6): web demo accessibility. Wallet status, "Loading…", "Waiting for the wallet…"
and action results are in polite `role="status"` regions; failures render outside them and receive
focus. The refund countdown is no longer in a live region; only the "opens soon" and "now open"
threshold changes are announced. Disabled Release, Accept and Cancel buttons point at their
explanation with `aria-describedby`. `npm run test:a11y` (Playwright + `@axe-core/playwright`, dev
dependencies only) runs axe against the built demo with no contract configured, in English and
Spanish, and the `web-demo` CI job runs it. The `#b45309` on `#fffbeb` notice colours measure 4.84:1,
so they stay. Also added `resolve.dedupe` to the demo's Vite config: the production bundle held two
copies of react-query and crashed with "No QueryClient set". No contract change.
