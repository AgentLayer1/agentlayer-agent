---
paths:
  - "**/*.pbxproj"
  - "**/*.xcproj"
  - "**/*.xcconfig"
  - "**/*.entitlements"
  - "**/Info.plist"
  - "**/*.xctestplan"
  - "**/Package.swift"
  - "**/Package.resolved"
  - "**/*.swift"
  - "**/*.xcodeproj/**"
---

# Xcode Project Surgery

The project file is the most error-prone thing an agent touches. Prefer a tool call over a text
edit everywhere below.

## The project file

An `.xcodeproj` holds one of two formats; list the folder to see which.

- **`project.xcproj`**: JSON, the default for new projects since Xcode 27.2, opened by Xcode 27 and
  later only ([spec](https://github.com/apple/xcode-project-format)). Hierarchical, with ids only
  on targets and products: `files` is the group and folder tree, where a synchronized folder lists
  its targets in `target-membership` and, per target, `membership-exceptions` (`exclusions`,
  `inclusions`, and per-file `platforms`); `targets` carries each target's xcconfig per
  configuration, `dependencies` by name, `build-phases` and `package-product-members`.
- **`project.pbxproj`**: the old property list, a flat table of objects keyed by 24-character ids.

Edit either through a tool first:

- **The Xcode MCP** (`UpdateTargetBuildSetting`, `AddEntitlement`, `AddInfoPlist`, `XcodeNewTarget`).
- **Xcode's `xcodeproj` CLI** (Xcode 27.3+, `/Applications/Xcode.app/Contents/Developer/usr/bin/xcodeproj`,
  both formats): `target list`, `target info --target <t>`, `setting list --target <t>`, `pkg list`,
  and writes under `setting`, `target`, `group`, `config` and `pkg`. Reads work in the sandbox
  by full path. Writes fail there ("You don't have permission to save the file", even on a copy
  in the temp folder), so run them as a bare `xcrun xcodeproj …` under the Xcode pack's
  `xcrun xcodeproj *` sandbox exclusion; without it, a write becomes a hand edit.

Then by hand:

- **A `project.xcproj` may be hand-edited** where no tool reaches (a line in a folder's
  `exclusions` or `platforms`, a target dependency): only the lines the change needs, then
  `xcprojformatter --input <path>.xcodeproj` (same folder as `xcodeproj`, runs in the sandbox) must
  print the file back byte for byte, and the schemes the change touches must build.
- **Never hand-edit a pbxproj.** A project full of explicit file references turns "add a file" into
  surgery on a several-hundred-KB file; one real app measured 544 explicit refs against 3
  synchronized groups.
- **Converting to JSON is the operator's call**, in the File inspector (Project Format → JSON), as a
  commit with nothing else in it. Before it lands, check that it carried everything: diff
  `xcodeproj target info` and `setting list` for every target, and `pkg list`, between the old file
  (`git archive HEAD` into a temp folder) and the new one; confirm each shared scheme's
  `BlueprintIdentifier` is still a target `id`; then build every scheme and run the tests. Undo is
  restoring the pbxproj and deleting the xcproj.
- **Synchronized folders (Xcode 16+) make file adds zero-touch**: drop the file in the folder and it
  is in the target. Prefer converting a group to a folder (operator work in Xcode, cheapest on
  single-target folders first) over teaching an agent to edit refs.
- **New targets come from a template**, via `XcodeNewTarget`, not a project-file edit.
- **A hosted test target needs an explicit target dependency on the app** (Build Phases →
  Dependencies). `XcodeNewTarget` does not add it, and without it Xcode's dependency scan reports
  "missing a dependency on ..." for every module the app links.
- **A template test target is generic until finished**: no test host, every platform, the current
  SDK as its floor. Set `TEST_HOST = $(BUILT_PRODUCTS_DIR)/<App>.app/$(BUNDLE_EXECUTABLE_FOLDER_PATH)/<App>`
  and `BUNDLE_LOADER = $(TEST_HOST)` with `UpdateTargetBuildSetting`, plus platforms, floor, bundle id
  and team. No scheme picks it up until an `.xctestplan` names it and the scheme references the plan.
- A test file that is not wired into the project **silently runs zero tests**. Confirm the count.
- **A 0-run result is never a pass.** A simulator's test harness can wedge so every test reports
  "not run", even after a shutdown. Before suspecting the change, run a control at HEAD and the same
  suite on another simulator.

## Beyond build and test

Xcode MCP tools the main loop doesn't name, measured on Xcode 27.3:

- **The inner loop.** `XcodeRefreshCodeIssuesInFile` gives one file's diagnostics without a build.
  `RunSomeTests` runs the suites a change touches (`testIdentifier` is the suite name, or
  `Suite/test()`; `GetTestList` lists them) in seconds; the whole plan still runs before a handoff.
- **Coverage.** `GetCodeCoverage` reads the last test run's coverage without running anything. Filter
  with `symbols` (type or function names) or `files` (path suffixes); a `target` filter set to an
  app target's name matched nothing. Report the coverage of the types a change touched in the
  handoff, and treat 0% on new logic as a missing test.
- **Localization.** `LocalizationStatus` counts strings per catalog and locale (`translation`,
  `validation`). A `new` count is an untranslated string a user sees in the development language;
  before a release it is 0 for every shipping language, or the string is marked don't-translate
  (bundle names often are). `needs_review` strings need a native reader, not an agent's sign-off.
  `LocalizationPlanner` and the `StringCatalog*` tools add and write translations; read the
  `translation-coordinator` or `translation` skill and the locale's style guide first. A
  translation written through `StringCatalogWriteTranslation` lands as `machine_translated`, and
  the write moves the catalog's format version up (1.0 to 1.3 on Xcode 27.3).
- **Field data.** `GetTopCrashIssues`, `GetCrashIssueLogs`, `GetTopFieldPerformanceIssues` and
  `GetFieldPerformanceIssueLogs` (launches, hangs, disk writes, energy) read App Store Connect. From
  the headless service they listed versions only up to the one before the newest, the hang and
  launch logs failed even after the operator connected the app in Organizer, and the crash query
  answered success with no signatures, which doesn't tell "no crashes" from "no access". Until a
  call returns data, Organizer's Insights window is the source, and it has none for a Mac app.
- **`XcodeMessageSend`** needs a window tab and does nothing headless.

## Build settings

- **Settings live in `*.xcconfig`, never inside the project file.** Use `UpdateTargetBuildSetting` /
  `GetTargetBuildSettings` to inspect and change them, and `AddEntitlement` / `AddInfoPlist` for
  those files.
- Single-source the version in one xcconfig (`MARKETING_VERSION` + `CURRENT_PROJECT_VERSION`). A
  release bump edits both lines, always: the build number must increase monotonically.

## SPM dependencies

- **`Package.resolved` is the only thing making a branch-tracked dependency reproducible.** Never
  refresh package resolution as a side effect of something else; build with the committed file
  (`-disableAutomaticPackageResolution`) and resolve deliberately, in its own commit.
- **With a remote branch dependency, editing the local package checkout changes nothing** in the
  consuming build until re-resolution. An easy hour to lose.
- **A local package inside a `.xcworkspace` overrides the remote dependency of the same identity.**
  That is what lets app and package change together without branch switching, while a clean checkout
  or CI still resolves from the remote. Opening such a workspace also rewrites the *package's* own
  `Package.resolved` with the app's graph: that drift is never committed, restore it with
  `git checkout -- Package.resolved`.
- **Release order**: push the packages first, re-resolve so `Package.resolved` pins the new
  revisions (its own commit), then archive. An archive whose local packages have unpushed commits
  ships code no consumer can reproduce.
- **A stack of branch-tracked packages releases bottom-up, back to back**, each consumer re-pinned
  on its own branch before it merges: a package tracking another's `main` breaks a fresh resolve the
  moment the lower one merges. `swift package update <Dep>` moves one package's pin, but
  `xcodebuild -resolvePackageDependencies` never moves an existing one; delete the pins to move and
  resolve fresh.
- **Only the first workspace opened gets the local package.** Two workspaces that reference the same
  local checkout (two worktrees of one app) don't share it: the second resolves the pinned remote and
  silently builds without the local change. The build log says where each package compiled from.

## Previews, older systems and the iPhone Duo

- **Render previews one at a time.** Parallel `RenderPreview` calls came back with the wrong
  `displayName` (only `sourceLineNumber` matched the request) and left DerivedData missing build task
  contexts, so later builds failed with "failed to deserialize Info.plist task context" until the
  affected scheme (or the other run destination) built again. A re-render inside an existing preview
  session can also crash in `swift_release` as a finished `.task`'s closure is torn down, or keep
  showing the loading placeholder, while the app itself runs clean; close and reopen the workspace
  for a fresh session before suspecting the code. A widget preview's `timelineIndex` didn't select
  its entry either: to look at one moment, add a throwaway `#Preview` with that single entry.
- **An edit and the render that checks it never share a batch.** Sent in parallel, the render ran
  against the old source. A new file in a synchronized folder stays invisible to the headless server
  until the workspace is closed and reopened, and any write to the project file resets the active
  scheme (either format; on Xcode 27.3 even a rewrite with identical bytes), so re-select it and
  check the build log's first line names it.
- **A forked session inherits its parent's workspace identifier** and drives the parent's workspace
  with it. Each session opens and passes only its own.
- **Pick the preview's device instead of moving the run destination.** Since Xcode 27.2,
  `RenderPreview` returns `supportedOverrides.renderDestinations` and takes
  `preferredRenderDestination` (any of `identifier`, `deviceModelName`, `platformName`,
  `systemVersion`), so one call renders on an iPad, an iPhone Duo or an older OS without
  `XcodeSwitchRunDestination`. A destination that matches nothing silently falls back to the
  automatic one and says so in `errors`, so read `errors` before trusting the snapshot. The first
  render on a simulator that isn't booted can outlast the default 120 s timeout; pass `timeout: 300`
  rather than retrying blind. The destinations include older-OS simulators, so a preview is also the
  quickest look at a screen on the deployment floor.
- **Copy preview snapshots by name prefix.** `RenderPreview` names its PNGs with the time, and macOS
  puts a narrow no-break space (U+202F) before AM/PM, so a typed path never matches. List the folder
  and match the start of the name (`next(n for n in os.listdir(dir) if n.startswith(prefix))`), and
  copy each snapshot as soon as it renders.
- **Test an iPhone Duo's inner display through a preview.** The device-interaction tools have no
  fold command and the Duo simulator boots on its closed outer display (466×678 pt), so a run never
  reaches regular width there. Render on the Duo with the `Display` variant (`Outer`, `Inner`)
  alongside `Orientation`, `{"Display": "Inner"}` for the open display and its size classes. The Duo
  has a simulator runtime of its own (on Xcode 27.2, a separate `iOS 27.2` runtime only the Duo uses),
  so check it in `xcrun simctl list runtimes` rather than assuming the iPhones' runtime covers it. A
  preview shows one screen without the app's sidebar, so check the running app too: unfold the
  simulator in Device Hub, run it, and screenshot the inner display, which `DeviceInteractionSynthesize`
  can't see (it captures the dark outer one). `xcrun simctl io <udid> enumerate` lists it as `LCD-1`;
  pass its Unique ID to `xcrun simctl io <udid> screenshot --display=<id> <path>`, as a bare command of
  its own.
- **Launch on the oldest supported OS before a release.** A framework older than the deployment
  floor links strongly, and Swift can still import a newer symbol from it strongly even inside an
  `#available` block (an iOS 18 enum case used behind `#available(iOS 26, *)`, with an iOS 17 floor),
  so the app dies in dyld at launch on the older OS while every build and test stays green. dyld binds
  every strong symbol at load, so one clean launch on a floor-OS simulator proves the imports; the fix
  is `-weak_framework <Name>` in that target's `OTHER_LDFLAGS`, then `dyld_info -imports <binary>`
  shows the symbol as weak. Don't check with `nm -m`: it can list none of a binary's framework
  imports, so a strong newer symbol passes unseen. The device-interaction tools only offer
  simulators on the current OS family (on Xcode 27.2, iOS 27 and later), so launch an older one with
  `RunProject` on that destination and take the screenshot with
  `xcrun simctl io <udid> screenshot <path>`.

## After an Xcode update

- Bump `.xcode-version` only as its own reviewed change, then build every scheme in each
  configuration and run every test plan on the new toolchain before anything else lands.
- If the headless service reports simulators as a mismatched platform, reconnect the MCP client
  (`/mcp`) and restart the service (`sudo xcrun mcp-server stop`) before suspecting the project.
- A build that finishes in seconds after the update may be the operator's GUI build sitting in the
  shared DerivedData, which compiles nothing and so reports none of the new compiler's warnings. For
  the warning census, build once into a scratch `-derivedDataPath` with `xcodebuild` (an excluded
  command) in the background.
- An SDK update can change locale data under a test: the riyal sign moved to U+20C1 on macOS 27.2.
  Print the new value's Unicode scalars (`RunCodeSnippet`) before rewriting the one assertion.
- Before deleting an older simulator runtime, read `xcrun simctl list runtimes --json` and check
  the new runtime's `supportedDeviceTypes` cover every device on the old one. A point release can
  split runtimes by device (27.2 gave the iPhone Duo its own) and the next can fold them back (27.3
  did). Keep the runtimes for the deployment floor. `xcrun simctl runtime delete <id>` takes one id
  per call, from `xcrun simctl runtime list -v`, which also prints each one's size; try `--dry-run`
  first. On Xcode 27.3 it deleted runtimes stored as macOS-managed assets too (under
  `/System/Library/AssetsV2/`); on an earlier Xcode one answered "No runtime disk images or bundles
  found" and had to go from Xcode Settings → Components, by the operator.
- **A deleted runtime leaves its devices behind** as "Unavailable" in `xcrun simctl list devices`,
  each still holding its data folder (about 18 GB across 35 devices once).
  `xcrun simctl delete unavailable` removes them; check
  `du -sh ~/Library/Developer/CoreSimulator/Devices` before and after.
- Old runtimes for the deployment floor (watchOS 10 on Xcode 27.2) aren't offered by
  `xcodebuild -downloadPlatform`; the operator adds them from Xcode Settings → Components.
- Apple's skills live in a folder per Xcode build, so a new build needs its own export (below).

## Apple's skills

Xcode ships agent skills written by Apple's framework teams. They state that they supersede
general training on their topics. Read them as files, not as a plugin: the plugin Xcode exports
(`xcode-integration`) registers a second `xcode` server beside the home's, and
`xcrun mcpbridge run-agent` launches Xcode's own copy of the agent with its own config, outside
this home.

- **Where:** `~/Library/Developer/Xcode/CodingAssistant/ExportedPlugins/<build>/claude/skills/<skill>/SKILL.md`,
  with `<build>` from the second line of `xcodebuild -version` (`Build version 27B52` → `27B52`).
  Read the `SKILL.md`, then only the `references/` files it points to for the task in hand. List the
  folder rather than trusting the names below: the what's-new skills are renamed every year.
- **A missing folder** means this Xcode build hasn't exported its skills yet. The operator runs
  `xcrun agent plugin path --plugin-format claude` once per build; it needs a running Xcode, so it
  can't run from the sandbox.
- **A tool description that says to activate `xcode-integration:<skill>`** (the String Catalog
  tools do) means: read that skill's file before the call.
- When the repo's manual lists its own skills for the same area, read both: Apple's for API
  correctness and what's new, the repo's for its conventions.

| Before… | Read |
|---|---|
| SwiftUI code, layout, animation, performance | `swiftui-specialist`, `swiftui-whats-new-<year>` |
| App Intents, Siri, Shortcuts | `app-intents-specialist`, `app-intents-whats-new-<year>` |
| Letting Siri's model call the app's intents (tools, generable entities, a Skills bundle) | `siri-app-integration` (27.3+), then `xcrun sirimetadataanalyzer <built .app>` after each build, which prints the Siri Integration Advisor's findings |
| Testing how Siri picks and fills the app's intents | `siri-evaluations` (27.3+: a physical device or the Mac, never a simulator) |
| iPad, multiple windows, Stage Manager, the iPhone Duo | `app-resizability` |
| Any text a person reads: strings, numbers, dates, right-to-left layout | `localization` (27.3+) |
| Adding a language or translating String Catalogs | `translation-coordinator` (it hands strings to `translation`) |
| Apple's on-device or server language models | `foundation-models-specialist` (27.3+) |
| Touch input on a Mac (Sidecar) | `macos-touch-gestures` (27.3+) |
| Checking UI on a simulator or device | `device-interaction` (gesture syntax incl. the Digital Crown, hitPoints, a subagent per session; `DeviceInteractionStartWorkspaceSession` names it in `skillToTrigger`) |
| Slow screens, hangs, memory or energy | `xctrace` |
| Migrating or modernizing tests | `modernize-tests` |
| Accessibility before a release | `accessibility-voiceover-specialist`, `accessibility-dynamic-type-specialist`, `accessibility-sufficient-contrast-specialist` |
| Hardening build settings | `audit-xcode-security-settings` |
| C or Objective-C buffer safety | `adopt-c-bounds-safety` |
| A document-based app | `building-document-based-swiftui-applications` |
