# Browser control panel

[Back to README](../README.md) · [Scheduler](SCHEDULER.md)

Manage stores and schedules through forms, without editing JSON. The control service includes a small local HTTP server and the scheduler. It starts with no stores and makes no store requests until you save an enabled schedule.

## Start with Docker

```bash
./start.sh
```

The launcher starts Docker Desktop when needed, waits for Docker and the panel healthcheck, and opens the published URL. `./start.sh --no-open` prints it without opening a browser. A running panel is reused without a restart or rebuild; apply source updates with `docker compose --profile managed up -d --build control` after active runs finish. If the file-based scheduler is running, the launcher reports the conflict without stopping it.

Open the displayed URL. Add a store, enter its address and two product handles, choose checks and intervals, enable it, then save. New stores are paused until enabled explicitly. The UI uses hours for intervals and seconds for request pauses; the underlying scheduler continues using minutes/milliseconds.

The page includes:

- Store details, language and timezone.
- Per-store enable/pause and multiple checks.
- Check mode, browsers and random interval bounds.
- Optional multi-category selection for manual and scheduled runs: SEO, UX, Modern Web and the other existing suite groups.
- Optional local start windows and weekdays.
- Shared startup spreading, watchdog and cooldown settings.
- Shared/per-store request pacing and basic spelling settings.
- Current run, next eligible checks and last outcomes.
- A Reports section with a submenu by store, a list of saved runs and an embedded preview in the same page. Switching sections preserves unsaved settings.

Use **Save changes** to apply edits. The scheduler reloads validated settings within roughly five seconds while idle, or after the active run finishes. Pausing/removing a store prevents subsequent runs; it does not abort a run already in progress. Removing a store retains its existing reports.

## Local hosting and a domain

There is no login or password in this version. Compose publishes the UI on `127.0.0.1` by default. On a remote machine, forward its port to your computer:

```bash
ssh -L 8080:127.0.0.1:8080 user@host
```

Then open localhost:8080 on your computer. For a domain, configure your reverse proxy to forward to the machine's localhost:8080, preserving the request Host header. Browser writes check the page origin and a same-origin request token.

To bind the host port to a different network address or port:

```bash
CONTROL_BIND_ADDRESS=0.0.0.0 CONTROL_PORT=8081 \
  docker compose --profile managed up -d control
```

This makes the editor available to clients that can reach that address; access control, if needed, belongs to your network or reverse proxy. The service itself remains password-free.

Settings, Reports and Runs have direct links at `/settings`, `/reports` and `/runs`. Reloading keeps the current section; browser Back and Forward follow your navigation. Report links also retain the selected store and run.

## Manual runs and live activity

Open **Runs** to select a saved store, check mode and browsers, then **Add to queue**. Manual runs work even when the store's automatic schedule is paused. Save edits in Settings before enqueueing; each queued run retains the saved store settings from that moment.

Choose a **Quick** (Smoke, Desktop Chrome), **Standard** (all regular checks, Desktop Chrome) or **Full** (all regular checks, all five browsers) profile. Standard keeps regular cart/checkout coverage while using one browser. Profiles only fill the existing controls: changing checks or browsers clears the profile selection, and nothing is queued until you submit. Full can take substantially longer.

Run details show **Time & requests by stage**, grouped by browser/spec and sorted by test time. Counts include repeated main-document request attempts (including reloads/redirects), all HTTP browser requests and separately wrapped API calls. Hash-only navigation is not a document request. Measurements are passive and add no store requests. Test durations include hooks/pacing and retries; overlapping durations are not wall-clock time. Setup/teardown outside tests, uninstrumented clients, transferred bytes and cache savings are not measured. Unmeasured attempts are reported explicitly. Full measurements persist in `run-metadata.json`; the live panel uses recent activity and may not show older measurements after they leave the bounded event log.

In **Runs → Test categories**, select one or several existing suite groups, for example **SEO** and **UX**, before submitting. UX includes navigation, mobile/responsive, keyboard, accessibility and buyer-journey suites; **Modern Web** is separately selectable. Category choices replace the Checks preset, so its selector automatically switches to Full and is disabled while categories are selected. This Full value records the run mode; it does not add unrelated suites. Selecting Quick/Standard/Full clears the category checkboxes. With no categories selected, the existing preset behavior is unchanged.

In each store's scheduled check, open **Choose test categories (optional)** for the same selection. Save/reload preserves it, and the closed disclosure shows how many categories are selected. Clear all category checkboxes to re-enable **What to check**. Queue/history, scheduled checks, Activity and report cards display the selected category labels. Selection is recorded in `run-metadata.json` under `selection.categories`.

Categories select complete existing spec files rather than guessing from partial topic tags. Overlapping categories are deduplicated. Existing platform and browser restrictions, configuration skips, pacing, setup/teardown and baseline policies still apply. A category without applicable suites in a chosen platform/browser yields no tests; it never broadens to other categories. The fixed allowlist and suite mapping live in [test-categories.js](../scripts/test-categories.js). Adding a new numbered storefront suite requires updating that mapping; the authored inventory test covers this contract.

The scheduler executes one run at a time. Manual requests use FIFO order and take priority over upcoming scheduled checks after the current run ends. Request pacing, the gap between runs and store cooldowns still apply; the queue shows the eligibility time and reason when waiting. **Remove** cancels a waiting request. **Stop run** interrupts an active manual or scheduled run and closes its runner/browser process group; stopping does not pause future scheduled checks. Deliberate cancellation does not add a failure cooldown.

The **Activity** panel remains visible in Settings, Reports and Runs. It updates every second with the current test, browser, page/API URL and recent steps/results. The Runs detail panel also shows completed/total checks and runner output. Activity is retained after completion, and the latest 50 runs are available in the local control history. Full generated reports remain in Reports. Queued runs survive worker restarts; an active run interrupted by a restart is marked interrupted rather than rerun automatically.

## Existing configurations

Stop the file-based scheduler before starting the control service; both use the same scheduler state and reports:

```bash
docker compose --profile scheduled stop scheduler
docker compose --profile managed up -d --build control
```

In the sidebar, open **Import existing configuration**, choose the existing store and scheduler files, review the forms and save. Importing into the editor does not apply the schedule until you save. Existing advanced options, such as selectors, accepted spelling findings and inventory settings, remain intact when editing common fields.

The editor writes one atomic configuration bundle in `managed-config/configuration.json` rather than independently replacing two files. This keeps stores and their schedules consistent. The original `sites.json`/`scheduler.json` files are not overwritten. The file-based scheduler and one-shot commands remain supported; the browser service uses its own managed configuration.

## Persistence and operations

Compose mounts `managed-config/`, `scheduler-state/` and `reports/`. Keep them when updating the container. They are gitignored and excluded from Docker build context.

```bash
docker compose --profile managed logs -f control
docker compose --profile managed stop control
```

Configuration saves are validated before writing. Invalid edits leave the previous configuration intact. If another tab saved first, the editor asks you to reload rather than overwrite its changes. Browser edits preserve cooldowns and future due times for existing job IDs. Restarting the service retains its saved configuration and timing state.

The healthcheck verifies the HTTP service and scheduler heartbeat. The service restarts an exited scheduler after five seconds. Run one control service per state directory; do not run the file-based scheduler concurrently.

## Development checks

Category picker implementation (2026-12-07): regression tests were authored for allowlist validation, overlap deduplication, real project/platform configuration intersections, queue/worker/CLI/history propagation, saved schedule restoration, keyboard/profile interaction, and desktop/mobile category screenshots. Per the user's implementation-only instruction, none were executed. CSS build, lint/type-check, browser runs and screenshot inspection are deferred. Modern Web Guidance was refreshed and its forms/checkbox recommendations informed the native controls and fieldset/legend grouping. No active service was restarted and no store run was launched.

Run owned loopback fixtures in the isolated Docker validation service:

```bash
docker compose run --build --rm -T checks pnpm test:control:local
docker compose run --build --rm -T checks pnpm check
```

Loopback tests cover setup, editing, save/reload, pause, advanced setting preservation, mobile layout and axe checks. API tests cover validation, revision conflicts, cross-origin writes and report path confinement. Scheduler tests verify live reload without store traffic.

## Approving visual baselines

Choose Reports, a store and a finished run. The visual section shows each captured candidate, the baseline used for that comparison and an available diff. Select the correct screenshots and use **Approve selected screenshots**. Confirming creates a new approved version for that store and leaves other stores and unselected screenshots unchanged. Capturing a new run never changes approval. See [Visual baselines](RUNNING.md#visual-baselines) for environment compatibility and first-run setup.

## WooCommerce stores

Select WooCommerce in Platform, enter one public product URL per line and adjust catalogue/cart/checkout paths. Specify cart tax display if auto detection is unavailable. These stores use the same schedules, reports and approvals as Shopify stores, with separate platform suites and API behavior. See [WooCommerce](WOOCOMMERCE.md).

**Checkout expectations** sets whether checkout is recognizable/expected, blocked or unsupported, and whether the contact/shipping fields are required, not applicable or not verified yet. The reason is saved with the settings. Custom field selectors and the list of address fields are set in the configuration; see [Checkout expectations](CONFIGURATION.md#checkout-expectations).

## Monitoring

See [monitoring, expectations, trends and staging comparisons](MONITORING.md).

See [Checkout, analytics, markets and operations](OPERATIONS-AND-COMMERCE.md) for the setup assistant, Problems view, new per-store checks, report pinning and backup/restore.
