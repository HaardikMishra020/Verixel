import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");
const sample = join(root, "services/parser/tests/samples/statement.pdf");

/** A one-time invite for a smoke reviewer, made the way an admin makes one. */
function invite(): string {
  const cli = process.env.INVITE_CMD; // e.g. on the server: docker compose exec -T api node dist/invite-cli.js
  const out = cli
    ? execFileSync(cli.split(" ")[0]!, [...cli.split(" ").slice(1), "browser-smoke@verixel.test", "Browser Smoke", "reviewer"], { encoding: "utf8" })
    : execFileSync(process.execPath, ["--env-file=.env", "apps/api/dist/invite-cli.js", "browser-smoke@verixel.test", "Browser Smoke", "reviewer"],
        { cwd: root, encoding: "utf8" });
  const token = out.match(/invite\/([\w-]+)/)?.[1];
  if (!token) throw new Error(`no invite link in: ${out}`);
  return token;
}

test("sign in, upload, review, correct, approve and export", async ({ page }) => {
  // Sign in through the invite link.
  await page.goto(`/invite/${invite()}`);
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  await expect(page.getByText("Browser Smoke")).toBeVisible();

  // Upload the synthetic statement and wait for it to be read.
  const uploaded = page.waitForResponse((r) => r.url().endsWith("/api/files") && r.request().method() === "POST");
  await page.locator('input[type="file"]').setInputFiles(sample);
  const file = await (await uploaded).json();
  expect(file.document_id).toBeTruthy();
  const link = page.locator(`a[href="/documents/${file.document_id}"]`);
  await expect(link).toBeVisible({ timeout: 60_000 });
  await link.click();

  // The review screen: the page, every header value and six rows, none failing a check.
  await expect(page.getByRole("heading", { name: "Statement" })).toBeVisible();
  await expect(page.locator('td[data-ref="field:closing_balance"]')).toContainText("53,739.97");
  await expect(page.locator("table.tx tbody tr")).toHaveCount(6);
  await expect(page.locator("td.v.st-failed")).toHaveCount(0);

  // Correct one value with the keyboard, as a reviewer would.
  const cell = page.locator('table.tx td[data-ref$=":narration"]').first();
  // The cell's text without its status icon.
  const before = await cell.evaluate((td) => [...td.childNodes]
    .filter((n) => !(n instanceof Element && n.classList.contains("ic"))).map((n) => n.textContent).join("").trim());
  await cell.click();
  await page.keyboard.press("e");
  const input = page.getByLabel("Right value, as written on the page");
  await input.fill(`${before} (checked)`);
  // Text that is not written on the page is refused...
  await page.getByRole("button", { name: "Save and re-check" }).click();
  await expect(page.locator(".inspector .error")).toContainText("not found on the page");
  // ...until the reviewer says so, with a reason.
  await page.getByLabel("Not on the page").check();
  await page.getByLabel("Reason").fill("browser smoke test note");
  const saved = page.waitForResponse((r) => r.url().includes("/corrections"));
  await page.getByRole("button", { name: "Save and re-check" }).click();
  const res = await saved;
  expect(res.status(), await res.text()).toBeLessThan(300);
  await expect(cell).toContainText("(checked)");
  await expect(page.locator("details.history summary").first()).toContainText("1 correction");

  // Approve: values lock and the export appears.
  await page.getByRole("button", { name: "Approve" }).click();
  await page.locator(".dialog").getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/Approved by .*Values are locked/)).toBeVisible();

  // Export as CSV: the correction and the closing balance are in it.
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "CSV" }).click();
  const csv = readFileSync(await (await download).path(), "utf8");
  expect(csv).toContain(`${before} (checked)`);
  expect(csv).toMatch(/53,?739\.97|5373997/);
});
