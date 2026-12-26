# Browser pack

## Set up

The Browser pack is Playwright and browser-flows: grant `browser_{screenshot,pdf,markdown,record}`, `browser_flows` and `web_read` (no key; Chromium runs locally). Nothing is pre-granted by `/init`. Better web search through Perplexity is its own pack, Search ([search](search.md)).

**Playwright + browser-flows** — the `browser_{screenshot,pdf,markdown,record}` capture tools and `browser_flows` (runs a plugin's browser flows in a visible browser; same bundled Chromium, no API key). The home's own flows run through `browser_home_flow`, which stays in `permissions.ask` and is never granted.

`AskUserQuestion`:

> **Activate Playwright + browser-flows?**
> Adds the browser capture tools and `browser_flows` to `permissions.allow`. No API key needed — Chromium runs locally from the plugin's bundled install.
>
> - Yes — grant permissions
> - Skip

If yes: add `browser_screenshot`, `browser_pdf`, `browser_markdown`, `browser_record`, `browser_flows`, and `web_read` to `permissions.allow` via §E.

Then verify the chromium binary is in place (the plugin's postinstall handles this):

```bash
bunx playwright --version 2>&1 || echo "PLAYWRIGHT_MISSING"
```

If `PLAYWRIGHT_MISSING`, tell the user:

```
Playwright isn't on the path — finish the plugin's initial install:
  cd <plugin root> && bun install
If chromium download fails (macOS sandbox/XPC walls), run that command in a normal terminal outside Claude Code.
```

**Linux / WSL2 only — install the system libraries.** The chromium *binary* downloads fine, but on a fresh Linux distro (including WSL2) it links against system shared libs (`libnss3`, `libgbm1`, `libasound2`, …) that aren't installed by default and don't ship with the OS the way they do on macOS. Without them the binary is present but `chromium.launch()` fails at runtime with a missing-`.so` error. This step can't run in postinstall (it needs `sudo`), so on `wsl`/`linux` homes tell the user to run it once:

```
sudo <plugin root>/node_modules/.bin/playwright install-deps chromium
```

(Skip this on macOS — the libraries are part of the OS there.)

Then print the Browser pack summary.

## Remove

- Revoke Browser-gated MCP tool grants from `permissions.allow` (§E remove helper): `web_read`, `browser_screenshot`, `browser_pdf`, `browser_markdown`, `browser_record`, `browser_flows`. Always-on core stays, and so does Search's `web_search`.
- Remind user: playwright + chromium stay installed (part of plugin base deps); only the permission grants get removed.
