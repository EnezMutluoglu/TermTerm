import { test, expect } from "@playwright/test";
async function choose(page: any, side: number, name: string) {
  await page
    .locator(`[data-file-pane="${side}"]`)
    .getByRole("button", {
      name: side ? "Right connection" : "Left connection",
      exact: true,
    })
    .click();
  await page
    .getByRole(name === "local" ? "dialog" : "region", name === "local" ? {} : { name: "Hosts in this folder" })
    .getByRole("button", {
      name: name === "local" ? "Local computer" : `Connect to ${name}`,
      exact: true,
    })
    .click();
}
async function dragRow(page: any, from: number, to: number) {
  const source = await page
    .locator(`[data-file-pane="${from}"] .file-row`)
    .first()
    .boundingBox();
  const dest = await page
    .locator(`[data-file-pane="${to}"] .file-list`)
    .boundingBox();
  await page.mouse.move(source.x + 60, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(dest.x + 60, dest.y + dest.height / 2, { steps: 10 });
  await page.mouse.up();
}
test.beforeEach(async ({ page }) => {
  await page.goto("/tests/ui/sftp-picker-harness.html");
});

test("upload chooser cancels cleanly and uploads unique files to the selected remote pane", async ({ page }) => {
  await expect(page.getByRole("button", { name: "Upload files…" })).toHaveCount(0);
  await choose(page, 1, "Kök makine");
  const upload = page.getByRole("button", { name: "Upload files…" });
  await upload.click();
  await expect(upload).toBeEnabled();
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "file_transfer"))).toHaveLength(0);
  await page.evaluate(() => { (window as any).dialogPaths = ["C:\\incoming\\one.txt", "C:\\incoming\\two.txt", "C:\\incoming\\one.txt"]; });
  await upload.click();
  await expect(page.locator(".transfer-row")).toHaveCount(2);
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.find((c: any) => c.command === "plugin:dialog|open").options).toMatchObject({ multiple: true, directory: false });
  const id = calls.find((c: any) => c.command === "sftp_connect").id;
  expect(calls.filter((c: any) => c.command === "file_transfer").map((c: any) => [c.source, c.dest])).toEqual([
    [{ connection: "local", path: "C:\\incoming\\one.txt" }, { connection: id, path: "/home/test/one.txt" }],
    [{ connection: "local", path: "C:\\incoming\\two.txt" }, { connection: id, path: "/home/test/two.txt" }],
  ]);
});

test("upload chooser reports dialog failure and allows retry on a compact remote left pane", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 760 });
  await choose(page, 0, "Kök makine");
  const left = page.locator('[data-file-pane="0"]');
  const upload = left.getByRole("button", { name: "Upload files…" });
  await page.evaluate(() => { (window as any).dialogFailure = "File chooser unavailable"; });
  await upload.click();
  await expect.poll(() => page.evaluate(() => (window as any).notice)).toBe("File chooser unavailable");
  await expect(upload).toBeEnabled();
  await page.evaluate(() => { const w = window as any; w.dialogFailure = ""; w.dialogPaths = ["C:/incoming/one.txt"]; });
  await upload.click();
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  expect(await left.locator(".file-actions").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.find((c: any) => c.command === "file_transfer").dest).toEqual({
    connection: calls.find((c: any) => c.command === "sftp_connect").id, path: "/home/test/one.txt",
  });
});

for (const change of ["navigation", "revocation"]) {
  test(`upload chooser rejects stale destination after ${change}`, async ({ page }) => {
    await choose(page, 1, "Kök makine");
    await page.evaluate(() => { (window as any).deferDialog = true; });
    await page.getByRole("button", { name: "Upload files…" }).click();
    await expect.poll(() => page.evaluate(() => typeof (window as any).resolveDialog)).toBe("function");
    if (change === "navigation") {
      const path = page.getByRole("textbox", { name: "Right path" });
      for (const directory of ["/other", "/home/test"]) {
        await path.fill(directory);
        await path.press("Enter");
        await expect(page.locator('[data-file-pane="1"] .file-row')).toHaveCount(1);
      }
    } else {
      await page.evaluate(() => { const w = window as any; w.emitEvent("sftp-closed", { id: w.calls.find((c: any) => c.command === "sftp_connect").id }); });
    }
    await page.evaluate(() => (window as any).resolveDialog(["C:\\incoming\\one.txt"]));
    await expect.poll(() => page.evaluate(() => (window as any).notice)).toBe("The directory changed. Choose the file again.");
    await expect(page.locator(".transfer-row")).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "file_transfer"))).toHaveLength(0);
  });
}

test("native drops preserve local copies, explain off-target and do not duplicate active uploads", async ({ page }) => {
  await choose(page, 1, "Kök makine");
  const local = await page.locator('[data-file-pane="0"] .file-list').boundingBox();
  await page.evaluate(({ x, y }) => {
    (window as any).emitEvent("tauri://drag-drop", { paths: ["C:/incoming/one.txt"], position: { x: x * devicePixelRatio, y: y * devicePixelRatio } });
  }, { x: local!.x + 10, y: local!.y + 10 });
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).calls.find((c: any) => c.command === "file_transfer").dest)).toEqual({ connection: "local", path: "C:/test\\one.txt" });
  await page.evaluate(() => { const w = window as any; w.notice = ""; w.emitEvent("tauri://drag-drop", { paths: ["C:/incoming/one.txt"], position: { x: -10, y: -10 } }); });
  await expect.poll(() => page.evaluate(() => (window as any).notice)).toBe("Drop files on a connected remote panel.");
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  await page.evaluate(() => { const w = window as any; w.deferTransfer = true; w.dialogPaths = ["C:/incoming/one.txt"]; });
  await page.getByRole("button", { name: "Upload files…" }).click();
  await expect(page.locator(".transfer-row")).toHaveCount(2);
  const remote = await page.locator('[data-file-pane="1"] .file-list').boundingBox();
  await page.evaluate(({ x, y }) => {
    (window as any).emitEvent("tauri://drag-drop", { paths: ["C:/incoming/one.txt"], position: { x: x * devicePixelRatio, y: y * devicePixelRatio } });
  }, { x: remote!.x + 10, y: remote!.y + 10 });
  await page.evaluate(() => (window as any).resolveTransfer());
  await expect(page.locator(".transfer-row")).toHaveCount(2);
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "file_transfer"))).toHaveLength(2);
});

test("a new drop preserves completion updates queued in the same browser task", async ({ page }) => {
  await choose(page, 1, "Kök makine");
  await page.evaluate(() => { const w = window as any; w.deferTransfer = true; w.dialogPaths = ["C:/incoming/one.txt"]; });
  await page.getByRole("button", { name: "Upload files…" }).click();
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  const remote = await page.locator('[data-file-pane="1"] .file-list').boundingBox();
  await page.evaluate(async ({ x, y }) => {
    const w = window as any;
    w.deferTransfer = false;
    w.resolveTransfer();
    for (let n = 0; n < 30; n++) await Promise.resolve();
    w.emitEvent("tauri://drag-drop", { paths: ["C:/incoming/two.txt"], position: { x: x * devicePixelRatio, y: y * devicePixelRatio } });
  }, { x: remote!.x + 10, y: remote!.y + 10 });
  await expect(page.locator(".transfer-row")).toHaveCount(2);
  for (const row of await page.locator(".transfer-row").all()) await expect(row).toContainText("Done");
});

for (const destination of ["remote", "local"]) {
  test(`existing ${destination} file requires a separate approval for every collision`, async ({ page }) => {
    await choose(page, 1, "Kök makine");
    await page.evaluate(() => {
      const w = window as any;
      w.conflictPaths = ["/destination/first.txt", "/destination/second.txt"];
      w.dialogPaths = ["C:/incoming/one.txt"];
    });
    if (destination === "remote") await page.getByRole("button", { name: "Upload files…" }).click();
    else {
      await page.locator('[data-file-pane="1"] .file-row').click();
      await page.getByRole("button", { name: "Copy to left panel" }).click();
    }
    const dialog = page.getByRole("dialog", { name: "Replace existing file?" });
    await expect(dialog).toContainText("/destination/first.txt");
    await dialog.getByRole("button", { name: "Replace file", exact: true }).click();
    await expect(dialog).toContainText("/destination/second.txt");
    expect(await page.evaluate(() => (window as any).replacedPaths)).toEqual(["/destination/first.txt"]);
    await dialog.getByRole("button", { name: "Skip file", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".transfer-row")).toContainText("Done · 1 skipped");
    const calls = await page.evaluate(() => (window as any).calls);
    expect(calls.find((c: any) => c.command === "file_transfer")).toMatchObject({ overwrite: false, confirmOverwrite: true });
    expect(calls.filter((c: any) => c.command === "prompt_answer").map((c: any) => c.answers)).toEqual([["replace"], ["skip"]]);
    await expect(page.getByRole("checkbox", { name: "Overwrite existing files" })).toHaveCount(0);
  });
}

test("skipping a file remains Skipped when summary and completion arrive after IPC", async ({ page }) => {
  await choose(page, 1, "Kök makine");
  await page.evaluate(() => { const w = window as any; w.dialogPaths = ["C:/incoming/one.txt"]; w.conflictPaths = ["/home/test/one.txt"]; w.lateSummary = true; });
  await page.getByRole("button", { name: "Upload files…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Skip file" }).click();
  await expect(page.locator(".transfer-row")).toContainText("Done");
  await page.evaluate(() => { const w = window as any; w.emitEvent("transfer-summary", w.lastSummary); w.emitEvent("transfer-state", { id: w.lastSummary.id, state: "done" }); });
  await expect(page.locator(".transfer-row")).toContainText("Skipped");
  expect(await page.evaluate(() => (window as any).replacedPaths ?? [])).toEqual([]);
});

for (const dismiss of ["close", "navigate", "revoke"]) {
  test(`overwrite approval fails closed on ${dismiss}`, async ({ page }) => {
    await choose(page, 1, "Kök makine");
    await page.evaluate(() => { const w = window as any; w.dialogPaths = ["C:/incoming/one.txt"]; w.conflictPaths = ["/home/test/one.txt"]; });
    await page.getByRole("button", { name: "Upload files…" }).click();
    const dialog = page.getByRole("dialog", { name: "Replace existing file?" });
    await expect(dialog).toBeVisible();
    if (dismiss === "close") await dialog.getByRole("button", { name: "Close dialog" }).click();
    else if (dismiss === "navigate") {
      const path = page.getByRole("textbox", { name: "Right path" });
      await path.fill("/different"); await path.press("Enter");
    } else await page.evaluate(() => { const w = window as any; w.emitEvent("sftp-closed", { id: w.calls.find((c: any) => c.command === "sftp_connect").id }); });
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".transfer-row")).toContainText("Cancelled");
    expect(await page.evaluate(() => (window as any).replacedPaths ?? [])).toEqual([]);
    expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "prompt_answer").map((c: any) => c.answers))).toEqual([["cancel"]]);
  });
}

test("retry after directory refresh retains the current destination approval binding", async ({ page }) => {
  await choose(page, 1, "Kök makine");
  await page.evaluate(() => { const w = window as any; w.dialogPaths = ["C:/incoming/one.txt"]; w.transferFailure = "Permission denied"; });
  await page.getByRole("button", { name: "Upload files…" }).click();
  await expect(page.locator(".transfer-row")).toContainText("Permission denied");
  await expect(page.getByRole("button", { name: "Upload files…" })).toBeEnabled();
  await page.evaluate(() => { const w = window as any; w.transferFailure = ""; w.conflictPaths = ["/home/test/one.txt"]; });
  await page.getByRole("button", { name: "Retry transfer" }).click();
  const dialog = page.getByRole("dialog", { name: "Replace existing file?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Replace file", exact: true }).click();
  await expect(page.locator(".transfer-row")).toContainText("Done");
});

test("external editor replacement requires explicit approval after the remote file changes", async ({ page }) => {
  await choose(page, 1, "Kök makine");
  await page.evaluate(() => { (window as any).editConflict = true; });
  await page.locator('[data-file-pane="1"] .file-row').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in external editor" }).click();
  await page.getByRole("button", { name: "Upload saved changes" }).click();
  const dialog = page.getByRole("dialog", { name: "Replace existing file?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "file_edit_save" && c.overwrite))).toHaveLength(0);
  await page.getByRole("button", { name: "Upload saved changes" }).click();
  await dialog.getByRole("button", { name: "Replace file", exact: true }).click();
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "file_edit_save" && c.overwrite))).toHaveLength(1);
});

test("pasted Windows file paths select a file and copy in either pane direction", async ({
  page,
}) => {
  await choose(page, 1, "Kök makine");
  const left = page.locator('[data-file-pane="0"]');
  await left
    .getByRole("textbox", { name: "Left path" })
    .fill('"C:/test/file.txt"');
  await left.getByRole("textbox", { name: "Left path" }).press("Enter");
  await expect(left.getByRole("textbox", { name: "Left path" })).toHaveValue(
    "C:/test",
  );
  await expect(left.locator(".file-row")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await left.getByRole("button", { name: "Copy to right panel" }).click();
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  await choose(page, 0, "Kök makine");
  await choose(page, 1, "local");
  const right = page.locator('[data-file-pane="1"]');
  await right.locator(".file-row").click();
  await right.getByRole("button", { name: "Copy to left panel" }).click();
  const transfers = await page.evaluate(() =>
    (window as any).calls.filter((c: any) => c.command === "file_transfer"),
  );
  expect(transfers).toHaveLength(2);
  for (const t of transfers) {
    expect(t.source).toEqual({ connection: "local", path: "C:/test/file.txt" });
    expect(t.dest.connection).not.toBe("local");
    expect(t.dest.path).toBe("/home/test/local.txt");
  }
});

test("row pointer drags copy both pane directions and report transfer failures", async ({
  page,
}) => {
  await choose(page, 1, "Kök makine");
  await dragRow(page, 0, 1);
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  await choose(page, 0, "Kök makine");
  await choose(page, 1, "local");
  await page.evaluate(() => {
    (window as any).transferFailure = "Permission denied";
  });
  await dragRow(page, 1, 0);
  await expect(page.locator(".transfer-row")).toHaveCount(2);
  await expect(page.locator(".transfer-row").last()).toContainText(
    "Permission denied",
  );
});

test("copy control explains an unavailable target and bad local paths remain visible", async ({
  page,
}) => {
  const left = page.locator('[data-file-pane="0"]');
  await left.locator(".file-row").click();
  await expect(
    left.getByRole("button", { name: "Copy to right panel" }),
  ).toBeDisabled();
  await expect(left).toContainText("Connect the destination panel first.");
  await left
    .getByRole("textbox", { name: "Left path" })
    .fill("C:/missing/file.txt");
  await left.getByRole("textbox", { name: "Left path" }).press("Enter");
  await expect(left).toContainText("Path does not exist");
  await expect(left.locator(".file-row")).toHaveCount(0);
});

test("native file drops use physical coordinates and the chosen pane", async ({ page }) => {
  await choose(page, 0, "Kök makine");
  await choose(page, 1, "local");
  const target = await page.locator('[data-file-pane="0"] .file-list').boundingBox();
  await page.evaluate(({ x, y }) => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
    (window as any).emitEvent("tauri://drag-drop", {
      paths: ["C:\\Users\\test\\İstanbul report.txt"], position: { x: x * 2, y: y * 2 },
    });
  }, { x: target!.x + 60, y: target!.y + 20 });
  await expect(page.locator(".transfer-row")).toHaveCount(1);
  const call = await page.evaluate(() => (window as any).calls.find((c: any) => c.command === "file_transfer"));
  expect(call.source).toEqual({ connection: "local", path: "C:\\Users\\test\\İstanbul report.txt" });
  expect(call.dest.path).toBe("/home/test/İstanbul report.txt");
});

test("pointer drag preserves multiselect, downloads and remote-to-remote copies", async ({ page }) => {
  await page.evaluate(() => { (window as any).entries = { "C:/test": [
    { name: "one.txt", path: "C:/test/one.txt", directory: false, size: 1 },
    { name: "two.txt", path: "C:/test/two.txt", directory: false, size: 2 },
  ] }; });
  await page.locator('[data-file-pane="0"]').getByRole("button", { name: "Refresh directory" }).click();
  await choose(page, 1, "Kök makine");
  const rows = page.locator('[data-file-pane="0"] .file-row');
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ["Control"] });
  await dragRow(page, 0, 1);
  await expect(page.locator(".transfer-row")).toHaveCount(2);
  await dragRow(page, 1, 0);
  await expect(page.locator(".transfer-row")).toHaveCount(3);
  await choose(page, 0, "Kök makine");
  await dragRow(page, 0, 1);
  await expect(page.locator(".transfer-row")).toHaveCount(4);
  const calls = await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === "file_transfer"));
  expect(calls.slice(0, 2).map((c: any) => c.source.path)).toEqual(["C:/test/one.txt", "C:/test/two.txt"]);
  expect(calls[2].dest.connection).toBe("local");
  expect(calls[3].source.connection).not.toBe("local");
  expect(calls[3].dest.connection).not.toBe("local");
  expect(calls[3].source.connection).not.toBe(calls[3].dest.connection);
});

test("canceled or changed-source drags cannot enqueue, and touch rows keep vertical scrolling", async ({ page }) => {
  await choose(page, 1, "Kök makine");
  const row = page.locator('[data-file-pane="0"] .file-row');
  const source = await row.boundingBox();
  const target = await page.locator('[data-file-pane="1"] .file-list').boundingBox();
  await page.mouse.move(source!.x + 50, source!.y + 12);
  await page.mouse.down();
  await page.mouse.move(target!.x + 50, target!.y + 20);
  await row.dispatchEvent("pointercancel", { pointerId: 1 });
  await page.mouse.up();
  await page.mouse.move(source!.x + 50, source!.y + 12);
  await page.mouse.down();
  await page.locator('[aria-label="Left path"]').fill("C:/different");
  await page.locator('[aria-label="Left path"]').press("Enter");
  await page.mouse.move(target!.x + 50, target!.y + 20);
  await page.mouse.up();
  await expect(page.locator(".transfer-row")).toHaveCount(0);
  await expect(row).toHaveCSS("touch-action", "pan-y");
  await row.dispatchEvent("pointerdown", { pointerId: 9, pointerType: "touch", isPrimary: true, button: 0 });
  await row.dispatchEvent("pointermove", { pointerId: 9, pointerType: "touch", clientX: target!.x + 50, clientY: target!.y + 20 });
  await row.dispatchEvent("pointerup", { pointerId: 9, pointerType: "touch", clientX: target!.x + 50, clientY: target!.y + 20 });
  await expect(page.locator(".transfer-row")).toHaveCount(0);
});

test("local drive and UNC roots stay at root and folders still open on double click", async ({ page }) => {
  const left = page.locator('[data-file-pane="0"]');
  for (const path of ["C:\\", "\\\\server\\share\\"]) {
    await left.getByRole("textbox", { name: "Left path" }).fill(path);
    await left.getByRole("textbox", { name: "Left path" }).press("Enter");
    await left.getByRole("button", { name: "Parent directory" }).click();
    await expect(left.getByRole("textbox", { name: "Left path" })).toHaveValue(path);
  }
  await page.evaluate(() => { (window as any).entries = { "C:/test": [
    { name: "folder", path: "C:/test/folder", directory: true, size: 0 },
  ] }; });
  await left.getByRole("textbox", { name: "Left path" }).fill("C:/test");
  await left.getByRole("textbox", { name: "Left path" }).press("Enter");
  await left.getByRole("button", { name: "folder", exact: true }).dblclick();
  await expect(left.getByRole("textbox", { name: "Left path" })).toHaveValue("C:/test/folder");
});
test("SFTP browses nested folders, searches all names and ranks successful recent hosts", async ({
  page,
}) => {
  const right = page.locator('[data-file-pane="1"]');
  await right
    .getByRole("button", { name: "Right connection", exact: true })
    .click();
  const d = page.getByRole("dialog", { name: "Choose SFTP host" });
  await expect(
    d.getByRole("button", { name: "Connect to İstanbul PostgreSQL" }),
  ).toHaveCount(0);
  await d.getByRole("button", { name: "Üretim", exact: true }).click();
  await d.getByRole("button", { name: "Veritabanları", exact: true }).click();
  await d
    .getByRole("button", { name: "Connect to İstanbul PostgreSQL" })
    .click();
  await expect(
    right.getByRole("button", { name: "Right connection" }),
  ).toContainText("İstanbul PostgreSQL");
  await expect(right.locator(".path-bar input")).toHaveValue("/home/test");
  await right.getByRole("button", { name: "Right connection" }).click();
  await d.getByRole("textbox", { name: "Search host names" }).fill("ANKARA");
  await d.getByRole("button", { name: "Connect to Ankara backup" }).click();
  await expect(right.locator(".path-bar input")).toHaveValue("/home/test");
  await right.getByRole("button", { name: "Right connection" }).click();
  await d.getByRole("button", { name: "Vault root", exact: true }).click();
  const recent = d.getByRole("region", { name: "Recent connections" });
  await expect(recent.getByRole("button").first()).toHaveAttribute(
    "aria-label",
    "Connect to Ankara backup",
  );
  await expect(recent.getByRole("button").nth(1)).toHaveAttribute(
    "aria-label",
    "Connect to İstanbul PostgreSQL",
  );
  await expect(d).not.toContainText("Telnet only");
  await page.screenshot({ path: "artifacts/team-v2/sftp-host-picker.png" });
  await d.getByRole("textbox", { name: "Search host names" }).fill("istanbul");
  await expect(
    d.getByRole("button", { name: "Connect to İstanbul PostgreSQL" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(d).toHaveCount(0);
  await expect(
    right.getByRole("button", { name: "Right connection" }),
  ).toBeFocused();
});
test("failed or superseded connections never retain old server files or become recent", async ({
  page,
}) => {
  const right = page.locator('[data-file-pane="1"]');
  async function choose(name: string) {
    await right.getByRole("button", { name: "Right connection" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Connect to " + name, exact: true })
      .click();
  }
  await choose("Kök makine");
  await expect(right.locator(".path-bar input")).toHaveValue("/home/test");
  await choose("Başarısız makine");
  await expect(right).toContainText("Connection refused");
  await expect(right.locator(".path-bar input")).toHaveValue("");
  await expect(right.locator(".file-row")).toHaveCount(0);
  await expect(
    right.getByRole("button", { name: "Refresh directory" }),
  ).toBeDisabled();
  await choose("Yavaş makine");
  await right.getByRole("button", { name: "Right connection" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Local computer", exact: true })
    .click();
  await page.evaluate(() => {
    (window as any).releaseConnection();
  });
  await expect(right.locator(".path-bar input")).toHaveValue("C:/test");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as any;
        const slow = w.calls.find(
          (c: any) => c.command === "sftp_connect" && c.hostId === "slow",
        );
        return w.calls.some(
          (c: any) => c.command === "sftp_disconnect" && c.id === slow?.id,
        );
      }),
    )
    .toBe(true);
  await right.getByRole("button", { name: "Right connection" }).click();
  const recent = page.getByRole("region", { name: "Recent connections" });
  await expect(recent.getByRole("button")).toHaveCount(1);
  await expect(recent).toContainText("Kök makine");
});

test("pending or failed directories cannot receive drag/drop transfers or retain old entries", async ({
  page,
}) => {
  const right = page.locator('[data-file-pane="1"]');
  await right.getByRole("button", { name: "Right connection" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Connect to Kök makine" })
    .click();
  await expect(right.locator(".file-row")).toHaveCount(1);
  const path = right.getByRole("textbox", { name: "Right path" });
  async function drop() {
    await dragRow(page, 0, 1);
    expect(await page.evaluate(() => (window as any).notice)).toBe("Wait for both directories to load successfully.");
  }
  await path.fill("/pending");
  await path.press("Enter");
  await expect(
    right.getByRole("button", { name: "New folder", exact: true }),
  ).toBeDisabled();
  await drop();
  await path.fill("/denied");
  await path.press("Enter");
  await expect(right).toContainText("Permission denied");
  await expect(right.locator(".file-actions")).toContainText("0 items");
  await drop();
  await page.evaluate(() => (window as any).releaseDirectory());
  await expect(right).toContainText("Permission denied");
  expect(
    await page.evaluate(
      () =>
        (window as any).calls.filter((c: any) => c.command === "file_transfer")
          .length,
    ),
  ).toBe(0);
  await path.fill("/home/test");
  await path.press("Enter");
  await expect(right.locator(".file-row")).toHaveCount(1);
  await expect(
    right.getByRole("button", { name: "New folder", exact: true }),
  ).toBeEnabled();
});


test('revoked SFTP clears visible files and ignores a late directory response',async({page})=>{
 const right=page.locator('[data-file-pane="1"]');
 await right.getByRole('button',{name:'Right connection'}).click();
 await page.getByRole('region',{name:'Hosts in this folder'}).getByRole('button',{name:'Connect to Kök makine',exact:true}).click();
 await expect(right.locator('.file-row')).toHaveCount(1);
 const id=await page.evaluate(()=>(window as any).calls.find((x:any)=>x.command==='sftp_connect').id);
 await right.getByRole('textbox',{name:'Right path'}).fill('/pending');
 await right.getByRole('textbox',{name:'Right path'}).press('Enter');
 await expect.poll(()=>page.evaluate(()=>typeof (window as any).releaseDirectory)).toBe('function');
 await page.evaluate(id=>(window as any).emitEvent('sftp-closed',{id}),id);
 await page.evaluate(()=>(window as any).releaseDirectory());
 await expect(right).toContainText('SFTP connection closed');
 await expect(right.locator('.file-row')).toHaveCount(0);
 await right.getByRole('button',{name:'Right connection'}).click();
 await page.getByRole('region',{name:'Hosts in this folder'}).getByRole('button',{name:'Connect to Kök makine',exact:true}).click();
 await expect(right.locator('.file-row')).toHaveCount(1);
 await page.evaluate(id=>(window as any).emitEvent('sftp-closed',{id}),id);
 await expect(right.locator('.file-row')).toHaveCount(1);
});
