import { expect, test } from "@playwright/test";

test("Chief of Staff uses native records, edits dates and shows honest empty finance on desktop/mobile", async ({ page, request }) => {
  // The existing Playwright config always starts a throwaway local_trusted database.
  // No model, real schedule, production record or external provider is invoked.
  const response = await request.post("/api/companies", { data: { name: `Command Center QA ${Date.now()}` } });
  expect(response.ok()).toBeTruthy();
  const company = await response.json();
  const issueResponse = await request.post(`/api/companies/${company.id}/issues`, { data: { title: "QA fixture — calendrier Chief of Staff", status: "todo" } });
  expect(issueResponse.ok()).toBeTruthy();
  const issue = await issueResponse.json();
  const observedAt = new Date().toISOString();
  const registry = await request.put(`/api/issues/${issue.id}/documents/chief-of-staff-registry`, { data: {
    format: "markdown", baseRevisionId: null, body: JSON.stringify({ version: 1, observedAt, automations: [{ id: "existing-schedule-fixture", title: "Schedule existant — fixture QA", source: "Work", url: "https://example.test/schedule", status: "active", cadence: "Horaire", lastRunAt: null, nextRunAt: observedAt, lastResult: null }] }),
  } });
  expect(registry.ok()).toBeTruthy();
  await page.goto(`/${company.issuePrefix}/command-center`);
  await expect(page.locator("#main-content").getByRole("heading", { name: "Command Center", exact: true })).toBeVisible();
  await expect(page.getByText("Schedule existant — fixture QA", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Command Center", exact: true })).toHaveAttribute("href", `/${company.issuePrefix}/command-center`);
  await page.getByRole("button", { name: "Missions", exact: true }).click();
  await expect(page.getByText("QA fixture — calendrier Chief of Staff", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "Modifier le calendrier et le suivi" }).click();
  await page.getByLabel("Objectif mesurable").fill("Valider la modification native sans doublon");
  await page.getByLabel("Échéance", { exact: true }).fill("2026-12-13T17:22");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText("Objectif : Valider la modification native sans doublon")).toBeVisible();
  const planResponse = await request.get(`/api/issues/${issue.id}/documents/chief-of-staff`);
  expect(planResponse.ok()).toBeTruthy();
  expect(JSON.parse((await planResponse.json()).body).dueAt).toBe("2026-12-13T17:22:00+04:00");
  const list = await request.get(`/api/companies/${company.id}/issues`);
  expect((await list.json()).filter((i: {id:string}) => i.id === issue.id)).toHaveLength(1);
  await page.screenshot({ path: "tests/e2e/test-results/command-center/desktop.png", fullPage: true });
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await expect(page.getByText("Aucun événement financier enregistré aujourd’hui.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Rapport CEO", exact: true }).click();
  await page.getByRole("button", { name: "Préparer un brouillon depuis les données actuelles" }).click();
  await expect(page.getByText("Brouillon local · non enregistré / non envoyé")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Missions", exact: true }).click();
  await expect(page.locator("#main-content").getByRole("heading", { name: "Command Center", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "tests/e2e/test-results/command-center/mobile.png", fullPage: true });
});
