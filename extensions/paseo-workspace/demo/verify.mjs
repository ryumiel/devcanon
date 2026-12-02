import assert from "node:assert/strict";
import { createPaseoClient } from "@getpaseo/client";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repository, scenario } from "./scenarios.mjs";

// The JSON editor writes settings. Only run against a fresh home from setup.mjs.
const root = await realpath(process.argv[2]);
const scratch = await realpath(
  fileURLToPath(new URL("../../../.ephemeral", import.meta.url)),
);
assert.equal(dirname(root), scratch);
assert.match(basename(root), /^overview-/);
const fixture = JSON.parse(await readFile(join(root, "demo.json")));
const home = join(root, "daemon");
const cli = (...args) =>
  execFileSync(process.env.PASEO_CLI || "paseo", ["--home", home, ...args], {
    encoding: "utf8",
  });
const status = JSON.parse(cli("daemon", "status", "--json"));
assert.equal(status.home, home);
assert.equal(status.serverId, fixture.serverId);
assert.equal(status.listen, fixture.listen);
assert.match(fixture.listen, /^127\.0\.0\.1:\d+$/);
assert.equal(status.relay.enabled, false);
assert.equal(status.daemonVersion, "0.18.2");
const html = `http://${fixture.listen}`;
const output = join(root, "screens");
await mkdir(output, { recursive: true });
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href
    : "playwright-core"
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
});
let page = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  colorScheme: "light",
});
page.setDefaultTimeout(10000);
const button = (name) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const visible = (text) =>
  page
    .getByText(text, { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor();
const evidence = {};
const settingsFile = join(
  home,
  "plugin-settings/devcanon-workspace/workspace.json",
);
const file = (path) => readFile(path, "utf8");
const ledgerFile = join(root, "ledger.json");
const readInventory = () =>
  JSON.parse(cli("ls", "--json"))
    .map(({ id }) => id)
    .sort();
const inventory = readInventory();
function userInputs() {
  return inventory.map((id) =>
    JSON.parse(cli("logs", id, "--json")).items.filter(
      (item) =>
        item.type === "user_message" || item.agentMessage?.event === "message",
    ),
  );
}
const beforeInputs = userInputs();
assert.deepEqual(
  inventory,
  Object.values(fixture.agents)
    .map((a) => a.agentId)
    .sort(),
);
const refresh = () => button("Refresh sources").click();
async function sidebar() {
  await page.setViewportSize({ width: 1280, height: 900 });
  await button("DevCanon").click();
}
async function configure(value) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(html);
  await sidebar();
  if (!(await button("Open configuration").isVisible())) {
    const all = button("All projects");
    if (await all.isVisible()) await all.click();
  }
  await button("Open configuration").click();
  await button("Edit configuration JSON").click();
  await page
    .getByLabel("Workspace configuration JSON")
    .fill(JSON.stringify(value));
  await button("Save configuration").click();
  await visible("Configuration saved.");
  await page.goto(html);
  await sidebar();
  if (value.projects.length > 1) await button(repository).click();
  await button("Refresh sources").waitFor();
}
async function select(name) {
  const { configuration, ledger } = scenario(name, root, fixture);
  if (ledger) await writeFile(ledgerFile, JSON.stringify(ledger));
  if (name === "batch")
    configuration.projects.push({
      repository: "example-org/other-project",
      issues: [],
    });
  await configure(configuration);
  return ledger;
}
async function capture(name, width = 1280) {
  await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
  const overflowing = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  assert.equal(overflowing, false, name);
  const controls = await page
    .locator('[role="button"][id^="issue-"],[id^="ask-"],[id^="permission-"]')
    .filter({ visible: true })
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { left, right, height } = element.getBoundingClientRect();
        return { left, right, height };
      }),
    );
  for (const control of controls) {
    assert(
      control.left >= 0 && control.right <= width && control.height >= 44,
      JSON.stringify({ name, control }),
    );
  }
  const heading = page.locator("#devcanon-heading:visible");
  if (await heading.count()) await heading.scrollIntoViewIfNeeded();
  if (width < 600) {
    // Native drawer close and its dimming overlay animate after selection.
    // Its left edge can still obscure text while the center CTA is clickable.
    await page.waitForFunction(() => {
      const controls = [
        ...document.querySelectorAll(
          '[role="button"][id^="ask-"],[role="button"][id^="issue-"]',
        ),
      ].filter((el) => el.getBoundingClientRect().height);
      return (
        controls.length > 0 &&
        controls.every((el) => {
          const rect = el.getBoundingClientRect();
          const y = Math.min(innerHeight - 1, rect.y + rect.height / 2);
          return (
            rect.y >= innerHeight ||
            rect.bottom < 0 ||
            [rect.left + 2, rect.left + rect.width / 2, rect.right - 2].every(
              (x) => el.contains(document.elementFromPoint(x, y)),
            )
          );
        })
      );
    });
    await page.waitForTimeout(650);
    await button("Open requesting coordinator").click({ trial: true });
    await heading.scrollIntoViewIfNeeded();
  }
  await page.screenshot({
    path: join(output, name + ".png"),
    animations: "disabled",
  });
  evidence[name] = { width, route: new URL(page.url()).pathname };
  console.log("Captured", name);
}
async function nativeRoundTrip(
  control,
  role,
  expectedReturn = repository.split("/")[1],
) {
  const target =
    typeof control === "string" ? button(control).first() : control;
  const opener = await target.getAttribute("id");
  await target.click();
  await page.waitForURL((url) =>
    url.pathname.endsWith("/workspace/" + fixture.agents[role].workspaceId),
  );
  await sidebar();
  await visible(expectedReturn);
  if (opener)
    await page.waitForFunction(
      (id) => document.activeElement?.id === id,
      opener,
    );
}
async function checkFallbackTitle(number, title, source) {
  const row = page.locator(`#issue-${number}:visible`);
  await row.getByText(title, { exact: true }).waitFor();
  await row.getByText(/GitHub details unavailable/).waitFor();
  assert((await row.innerText()).includes(source + " · "));
  assert(
    (await row.getAttribute("aria-label")).includes(
      "GitHub details unavailable",
    ),
  );
}
async function testBatch() {
  const ledger = await select("batch");
  const request = ledger.items[0].decision_request;
  const stableSettings = await file(settingsFile);
  await visible(request.question);
  await visible("Requested by Batch coordinator");
  await visible("Design the CSV format");
  await visible("Implement CLI export");
  await visible("Write usage examples");
  await button(/^#242 ·/).waitFor();
  await checkFallbackTitle(241, "Design the CSV format", "Ledger");
  await capture("batch-desktop");
  const desktop = page;
  for (const width of [390, 320]) {
    page = await browser.newPage({
      viewport: { width, height: 844 },
      colorScheme: "light",
    });
    page.setDefaultTimeout(10000);
    try {
      await page.goto(html);
      await button("Open menu").click();
      await button("DevCanon").click();
      await button(repository).click();
      await button("Open requesting coordinator").waitFor();
      await checkFallbackTitle(241, "Design the CSV format", "Ledger");
      await capture("batch-" + width, width);
      await button(/^#242 ·/).click();
      await visible("Depends on #241");
      await button("Back to project").click();
      await button("Open requesting coordinator").waitFor();
    } finally {
      await page.close();
      page = desktop;
    }
  }
  await nativeRoundTrip("Open requesting coordinator", "coordinator");
  const issue = button(/^#241 ·/);
  const issueId = await issue.getAttribute("id");
  await issue.focus();
  await page.keyboard.press("Enter");
  await button("Open owner").waitFor();
  await nativeRoundTrip("Open owner", "owner", "Open owner");
  await visible(request.question);
  await capture("batch-issue");
  await page.keyboard.press("Escape");
  await issue.waitFor();
  await page.waitForFunction(
    (id) => document.activeElement?.id === id,
    issueId,
  );
  // The operator's source advances while settings and the current view remain intact.
  delete ledger.items[0].decision_request;
  await writeFile(ledgerFile, JSON.stringify(ledger));
  await button("Open requesting coordinator").click();
  await visible("No current request observed");
  assert.equal(await button("Open requesting coordinator").count(), 0);
  assert(!page.url().includes("/workspace/"));
  ledger.items[0].decision_request = request;
  await writeFile(ledgerFile, JSON.stringify(ledger));
  await refresh();
  await button("Open requesting coordinator").waitFor();
  await rename(ledgerFile, ledgerFile + ".away");
  try {
    await refresh();
    await visible("Current workflow state unavailable");
    assert.equal(await button("Open requesting coordinator").count(), 0);
    await capture("last-observation");
    await button(/^#242 ·/).click();
    await visible("Current workflow state unavailable");
    await capture("last-observation-issue");
  } finally {
    await rename(ledgerFile + ".away", ledgerFile);
  }
  assert.equal(await file(settingsFile), stableSettings);
  const accepted = scenario("accepted", root, fixture).ledger;
  await writeFile(ledgerFile, JSON.stringify(accepted));
  await button("Back to project").click();
  await refresh();
  await visible("Accepted CSV contract");
  assert.equal(await file(settingsFile), stableSettings);
  await capture("accepted");
  await button("Review evidence").click();
  await visible(
    "The CLI owner accepted the header row. Final product verification is pending.",
  );
}
async function testDisconnect() {
  const ledger = await select("batch");
  await visible(ledger.items[0].decision_request.question);
  await button("Open requesting coordinator").waitFor();
  const stableLedger = await file(ledgerFile);
  const stableSettings = await file(settingsFile);
  try {
    cli("daemon", "stop");
    await visible("Host offline. Showing last observed sources.");
    await visible("Current workflow state unavailable");
    assert.equal(await button("Open requesting coordinator").count(), 0);
    await capture("offline-host");
  } finally {
    cli("daemon", "start");
  }
  assert.equal(await file(ledgerFile), stableLedger);
  assert.equal(await file(settingsFile), stableSettings);
}
async function testEmpty() {
  await select("empty");
  await visible("What would you like to investigate?");
  await capture("empty");
  await nativeRoundTrip("Open main discussion", "main");
}
async function testSingle() {
  const handoff = scenario("single", root, fixture).configuration.projects[0]
    .issues[0].context;
  await select("single");
  await checkFallbackTitle(244, handoff.scope, "Handoff");
  await visible("Launcher reproduction result");
  await capture("investigation");
  await button("Review evidence").click();
  await visible("The requester decides whether to delegate a fix.");
  await capture("evidence");
  await nativeRoundTrip(
    "Open current Main Discussion",
    "main",
    "The requester decides whether to delegate a fix.",
  );
  await page.keyboard.press("Escape");
  await button(/^#244 ·/).click();
  await visible(
    "Delegated scope · Investigate path splitting in the installed launcher. Fixes and merge are outside this handoff.",
  );
  await button("View focused discussion").click();
  await visible("Original question · Where is the path split?");
  await visible(
    "Reported conclusion · The installed launcher split one path into two arguments.",
  );
  await capture("focused-discussion");
  await nativeRoundTrip(
    "Open focused discussion",
    "discussion",
    "Original question · Where is the path split?",
  );
  await nativeRoundTrip(
    "Open current owner",
    "owner",
    "Original question · Where is the path split?",
  );
}
async function testNativeQuestions() {
  const client = createPaseoClient({ url: `ws://${fixture.listen}/ws` });
  await client.connect();
  let coordinator, owner, tool;
  try {
    async function request(role, kind) {
      const { agent } = await client.agents
        .ref(fixture.agents[role].agentId)
        .refresh();
      assert.equal(agent.id, fixture.agents[role].agentId);
      const pending = agent.pendingPermissions.filter((r) => r.kind === kind);
      assert.equal(
        pending.length,
        1,
        `Expected one native ${kind} envelope on ${role}.`,
      );
      if (kind === "question")
        assert.equal(pending[0].name, "request_user_input_async");
      return pending[0];
    }
    coordinator = await request("coordinator", "question");
    owner = await request("owner", "question");
    tool = await request("focused", "tool");
  } finally {
    await client.close();
  }
  const coordinatorQuestions = coordinator.input.questions;
  assert.equal(coordinatorQuestions.length, 2);
  const [header, delimiter] = coordinatorQuestions;
  assert.equal(owner.input.questions.length, 1);
  const [lineEnding] = owner.input.questions;
  assert.equal(
    new Set([header.question, delimiter.question, lineEnding.question]).size,
    3,
  );
  const ledger = await select("native-questions");
  const record = ledger.items[0].decision_request;
  const originalQuestion = record.question;
  assert.notEqual(record.id, coordinator.id);
  assert(
    !coordinatorQuestions.some(
      (q) => q.id === record.id || q.question === originalQuestion,
    ),
  );
  const save = async () => {
    await writeFile(ledgerFile, JSON.stringify(ledger));
    await refresh();
  };
  const prompt = (text) =>
    page.getByText(text, { exact: true }).filter({ visible: true });
  const controls = (prefix) =>
    page.locator(`[role="button"][id^="${prefix}"]:visible`);
  const ledgerAction = controls("ask-"),
    nativeAction = controls("question-"),
    permissionAction = controls("permission-");
  async function ready() {
    await visible("Coordination ledger · ready");
    await page
      .getByText(/unconfirmed .*state/)
      .filter({ visible: true })
      .waitFor({ state: "hidden" });
  }
  async function one(text) {
    await prompt(text).first().waitFor();
    assert.equal(await prompt(text).count(), 1, text);
  }
  async function overviewGroup() {
    await one(originalQuestion);
    await one(header.question);
    await one(delimiter.question);
    await one(lineEnding.question);
    await ledgerAction.waitFor();
    await nativeAction.waitFor();
    await permissionAction.waitFor();
    await ready();
    assert.equal(await ledgerAction.count(), 1);
    assert.equal(await nativeAction.count(), 1);
    assert.equal(await permissionAction.count(), 1);
    assert((await permissionAction.getAttribute("id")).endsWith(tool.id));
    for (const [envelope, question] of [
      [coordinator, header],
      [coordinator, delimiter],
      [owner, lineEnding],
    ]) {
      await visible(`Request ${envelope.id} · Question ${question.id}`);
      await visible(
        `Choices · ${question.options.map((option) => option.label).join(" / ")}`,
      );
    }
    await page
      .locator("#issue-242:visible")
      .getByText("Question pending", { exact: true })
      .waitFor();
    await page
      .locator("#issue-243:visible")
      .getByText("Permission pending", { exact: true })
      .waitFor();
    await visible("Command · touch permission-probe.txt");
  }

  await overviewGroup();
  async function captureOrigin(view, heading, filename, expectedActions) {
    const card = view
      .getByText(heading, { exact: true })
      .filter({ visible: true })
      .locator("..");
    assert.equal(await card.getByRole("button").count(), expectedActions);
    const overflow = await card.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (
            rect.width &&
            (rect.left < Math.max(0, bounds.left) - 1 ||
              rect.right > Math.min(innerWidth, bounds.right) + 1)
          )
            return node.textContent;
        }
      }
      return null;
    });
    assert.equal(
      overflow,
      null,
      `Clipped text at ${view.viewportSize().width}px`,
    );
    const viewport = view.viewportSize();
    const bounds = await card.boundingBox();
    // Keep the tested width. A tall card inside the native scroll container
    // needs a taller capture canvas so the shell header cannot cover its top.
    if (bounds.height + 300 > viewport.height)
      await view.setViewportSize({
        width: viewport.width,
        height: Math.ceil(bounds.height) + 300,
      });
    try {
      await card.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      await card.screenshot({
        path: join(output, filename + ".png"),
        animations: "disabled",
      });
    } finally {
      await view.setViewportSize(viewport);
    }
  }
  await capture("native-questions-independent");
  // Capture only the extension card for publication; all displayed IDs were
  // issued to these disposable fixture sessions.
  await captureOrigin(
    page,
    "Questions · Demo coordinator",
    "grouped-question-card",
    1,
  );
  await captureOrigin(
    page,
    "Questions · Demo owner",
    "native-question-card",
    1,
  );
  for (const width of [390, 320]) {
    const compact = await browser.newPage({
      viewport: { width, height: 844 },
    });
    try {
      await compact.goto(html);
      await compact
        .getByRole("button", { name: "Open menu", exact: true })
        .click();
      await compact
        .getByRole("button", { name: "DevCanon", exact: true })
        .click();
      const origin = compact.locator("#ask-241:visible");
      await origin.click({ trial: true });
      await compact.getByText(delimiter.question, { exact: true }).waitFor();
      assert(
        await compact.evaluate(
          () => document.documentElement.scrollWidth === innerWidth,
        ),
      );
      await captureOrigin(
        compact,
        "Questions · Demo coordinator",
        "grouped-question-card-" + width,
        1,
      );
    } finally {
      await compact.close();
    }
  }
  // Disconnect a separate viewer after it has read the same genuine SDK
  // state; leave the daemon and its other browser connections running.
  const offlineView = await browser.newPage();
  const connections = [];
  let offline = false;
  try {
    await offlineView.routeWebSocket("**/*", (socket) => {
      if (offline) {
        socket.close({ code: 1001 });
        return;
      }
      socket.connectToServer();
      connections.push(socket);
    });
    await offlineView.goto(html);
    await offlineView
      .getByRole("button", { name: "DevCanon", exact: true })
      .click();
    await offlineView.locator("#ask-241:visible").waitFor();
    await offlineView
      .locator(`#question-${fixture.agents.owner.agentId}:visible`)
      .waitFor();
    offline = true;
    await Promise.all(
      connections.map((socket) => socket.close({ code: 1001 })),
    );
    await offlineView
      .getByText("Host offline. Showing last observed sources.", {
        exact: true,
      })
      .waitFor();
    await offlineView
      .getByText("Last observed questions · Demo owner", { exact: true })
      .waitFor();
    await offlineView.getByText(lineEnding.question, { exact: true }).waitFor();
    assert.equal(
      await offlineView
        .locator(
          "[role=button]:is([id^=question-],[id^=permission-],[id^=ask-]):visible",
        )
        .count(),
      0,
    );
  } finally {
    await offlineView.close();
  }
  await nativeRoundTrip(ledgerAction, "coordinator");
  await nativeRoundTrip(nativeAction, "owner");
  await button(/^#241 ·/).click();
  await one(originalQuestion);
  assert.equal(await prompt(header.question).count(), 0);
  assert.equal(await prompt(delimiter.question).count(), 0);
  await button("Back to project").click();
  await button(/^#242 ·/).click();
  await one(lineEnding.question);
  assert.equal(await permissionAction.count(), 0);
  await button("Back to project").click();

  // An owner's role on #242 must never inherit a native prompt explicitly
  // linked to #241, including when the ledger can no longer be read.
  const originalRequester = record.session;
  const unchangedSettings = await file(settingsFile);
  record.session = {
    serverId: fixture.serverId,
    agentId: fixture.agents.owner.agentId,
  };
  record.native_question = { request_id: owner.id, question_id: lineEnding.id };
  const issue242 = page.locator("#issue-242:visible");
  const ownerNative = page.locator(
    `#question-${fixture.agents.owner.agentId}:visible`,
  );
  async function checkOtherIssue() {
    assert.equal(
      await issue242.getByText("Question pending", { exact: true }).count(),
      0,
    );
    await issue242.click();
    await button("Open owner").waitFor();
    assert.equal(await prompt(lineEnding.question).count(), 0);
    assert.equal(await controls("question-").count(), 0);
    assert.equal(await controls("ask-").count(), 0);
    await button("Back to project").click();
  }
  await save();
  await ready();
  await button(/^#241 ·/).click();
  await one(lineEnding.question);
  await button("Back to project").click();
  await checkOtherIssue();
  await rename(ledgerFile, ledgerFile + ".away");
  try {
    await refresh();
    await visible("Current workflow state unavailable");
    await ownerNative.waitFor();
    await one(lineEnding.question);
    await checkOtherIssue();
    await nativeRoundTrip(ownerNative, "owner");
  } finally {
    await rename(ledgerFile + ".away", ledgerFile);
  }
  await refresh();
  await ready();
  await button(/^#241 ·/).click();
  await one(lineEnding.question);
  await button("Back to project").click();
  assert.equal(await file(settingsFile), unchangedSettings);
  record.session = originalRequester;
  delete record.native_question;
  await save();

  // Equal display text does not establish identity. Preserve both source
  // records under the single coordinator destination until the ledger links them.
  record.question = header.question;
  await save();
  await ready();
  await ledgerAction.waitFor();
  await prompt(header.question).nth(1).waitFor();
  assert.equal(await prompt(header.question).count(), 2);
  assert.equal(await ledgerAction.count(), 1);
  record.question = originalQuestion;
  record.native_question = {
    request_id: coordinator.id,
    question_id: header.id,
  };
  await save();
  // Explicit identity allows a link even when the two sources use different
  // wording. Both source texts survive.
  await overviewGroup();
  await button(/^#241 ·/).click();
  await one(originalQuestion);
  await one(header.question);
  assert.equal(await prompt(delimiter.question).count(), 0);
  await button("Back to project").click();
  record.question = header.question;
  await save();
  await one(header.question);
  await one(delimiter.question);
  await one(lineEnding.question);
  await ledgerAction.waitFor();
  await ready();
  assert.equal(await prompt(originalQuestion).count(), 0);
  assert.equal(await nativeAction.count(), 1);
  await capture("native-questions-correlated");
  await captureOrigin(
    page,
    "Questions · Demo coordinator",
    "correlated-question-card",
    1,
  );

  // A native-only question remains available when a separate ledger file
  // disappears. Its response action still requires a live origin/session.
  await rename(ledgerFile, ledgerFile + ".away");
  try {
    await refresh();
    await visible("Current workflow state unavailable");
    await one(lineEnding.question);
    assert.equal(await ledgerAction.count(), 0);
  } finally {
    await rename(ledgerFile + ".away", ledgerFile);
  }
  await refresh();
  await ledgerAction.waitFor();
  await ready();

  // Retire only these isolated question envelopes. A rejection cancels the
  // question without choosing a product option or authorizing an operation.
  cli(
    "permit",
    "deny",
    fixture.agents.owner.agentId,
    owner.id,
    "--interrupt",
    "--message",
    "Cancel isolated question",
  );
  await nativeAction.click();
  await prompt(lineEnding.question).waitFor({ state: "hidden" });
  assert(!page.url().includes("/workspace/"));
  cli(
    "permit",
    "deny",
    fixture.agents.coordinator.agentId,
    coordinator.id,
    "--interrupt",
    "--message",
    "Cancel isolated question",
  );
  await ledgerAction.click();
  await ledgerAction.waitFor({ state: "hidden" });
  await permissionAction.waitFor();
  await ready();
  assert(!page.url().includes("/workspace/"));
  assert.equal(await nativeAction.count(), 0);
  assert.equal(await permissionAction.count(), 1);
  assert.equal(await ledgerAction.count(), 0);
  await capture("native-questions-cleared");
  // After explicit correlation is removed, the independently current ledger
  // can still direct the operator to the verified coordinator.
  delete record.native_question;
  record.question = originalQuestion;
  await save();
  await one(originalQuestion);
  await ledgerAction.waitFor();
  await nativeRoundTrip(ledgerAction, "coordinator");
}
async function testPermission() {
  const agent = fixture.agents.focused.agentId;
  const permissions = () =>
    JSON.parse(cli("inspect", agent, "--json")).PendingPermissions;
  const before = permissions();
  assert(
    before.length > 0,
    "Generate a pending request in the isolated verification session first.",
  );
  await select("permission");
  await button("Open requesting session").waitFor();
  await visible("Command · touch permission-probe.txt");
  await visible("Path · " + join(root, "focused"));
  await capture("permission");
  await button(/^#244 ·/).click();
  await button("Open requesting session").waitFor();
  await visible("Command · touch permission-probe.txt");
  await capture("permission-issue");
  assert.equal(await button("Review evidence").count(), 0);
  await nativeRoundTrip("Open requesting session", "focused", "Open owner");
  assert.deepEqual(permissions(), before);
  cli("stop", agent);
  await refresh();
  await page
    .getByText(/No pending permissions in/)
    .first()
    .waitFor();
  assert.equal(await button("Open requesting session").count(), 0);
  assert.equal(permissions().length, 0);
  await capture("cleared-permission");
  await assert.rejects(
    readFile(join(root, "focused", "permission-probe.txt")),
    { code: "ENOENT" },
  );
}
// Keep one overview mounted throughout both reads. A second browser view
// exercises the first acknowledgement's button without resetting that state.
async function testPermissionEvidence(source) {
  const name = "permission-" + source;
  const isHandoff = source === "handoff";
  const result = isHandoff ? "Earlier parser trace" : "Earlier launcher log";
  const actor =
    "Next actor · " +
    (isHandoff ? "Investigation reviewer" : "Launcher reviewer");
  const detail = isHandoff
    ? "The prior parser run preserved the quoted argument."
    : "The prior launcher run received two arguments.";
  const confirmation = /^No pending permissions in /;
  const text = (view, label) =>
    view
      .getByText(label, { exact: typeof label === "string" })
      .filter({ visible: true })
      .first();
  const action = (view, label) =>
    view.getByRole("button", { name: label, exact: true });
  const verifierRequest = (view) =>
    view.locator(
      `[role="button"][id^="permission-${fixture.agents.focused.agentId}-"]:visible`,
    );
  async function settled(view) {
    if (!isHandoff) {
      // The sibling requester only enters the readable SDK scope once the
      // ledger is ready. Check its live destination before asserting clearance.
      await text(view, "Coordination ledger · ready").waitFor();
      await view.locator("#ask-245:visible").waitFor();
    }
    await text(view, /unconfirmed permission state/).waitFor({
      state: "hidden",
    });
  }
  async function openEvidence(view) {
    await text(view, result).waitFor();
    await text(view, actor).waitFor();
    await action(view, "Review evidence").click();
    await text(view, "Issue #244 · Evidence").waitFor();
    await text(view, detail).waitFor();
    await text(view, actor).waitFor();
  }

  await select(name);
  const firstClick = await browser.newPage();
  try {
    await firstClick.goto(html);
    await action(firstClick, "DevCanon").click();
    for (const view of [page, firstClick]) {
      await verifierRequest(view).waitFor();
      await settled(view);
      await text(view, "Command · touch permission-probe.txt").waitFor();
    }

    cli("stop", fixture.agents.focused.agentId);
    for (const view of [page, firstClick]) {
      await action(view, "Refresh sources").click();
      await settled(view);
      await text(view, confirmation).waitFor();
      await text(view, result).waitFor();
      await text(view, actor).waitFor();
      assert.equal(await verifierRequest(view).count(), 0);
    }
    await capture(name + "-cleared");
    await openEvidence(firstClick);

    await refresh();
    await text(page, confirmation).waitFor({ state: "hidden" });
    await settled(page);
    await text(page, result).waitFor();
    assert.equal(await text(page, confirmation).count(), 0);
    assert.equal(await text(page, "Permission cleared").count(), 0);
    assert.equal(await verifierRequest(page).count(), 0);
    await capture(name + "-current");
    await openEvidence(page);
    await assert.rejects(
      readFile(join(root, "focused", "permission-probe.txt")),
      { code: "ENOENT" },
    );
  } finally {
    await firstClick.close();
  }
}
try {
  const cases = process.argv.slice(3);
  for (const name of cases.length ? cases : ["empty", "batch", "single"]) {
    const action = {
      batch: testBatch,
      disconnect: testDisconnect,
      empty: testEmpty,
      single: testSingle,
      permission: testPermission,
      "native-questions": testNativeQuestions,
      "permission-handoff": () => testPermissionEvidence("handoff"),
      "permission-ledger": () => testPermissionEvidence("ledger"),
    }[name];
    assert(action, "Unknown scenario");
    await action();
    console.log("Passed", name);
  }
  assert.deepEqual(readInventory(), inventory);
  assert.deepEqual(userInputs(), beforeInputs);
  await writeFile(
    join(output, "observations.json"),
    JSON.stringify(evidence, null, 2),
  );
} catch (error) {
  console.error(await page.locator("body").innerText(), page.url());
  throw error;
} finally {
  await browser.close();
}
