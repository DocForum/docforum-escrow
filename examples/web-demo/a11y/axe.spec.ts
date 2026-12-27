import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// Fails on `serious` and `critical` violations only; `minor`/`moderate` ones
// are reported in the output but do not fail the run.
const BLOCKING = new Set(["serious", "critical"]);

for (const locale of ["en", "es"]) {
  test(`no serious or critical axe violations (${locale}, no contract configured)`, async ({ page }) => {
    await page.goto("/");
    if (locale !== "en") await page.getByRole("combobox").selectOption(locale);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
      .analyze();

    const blocking = violations.filter((v) => BLOCKING.has(v.impact ?? ""));
    const summary = (list: typeof violations) =>
      list.map((v) => `${v.impact} ${v.id}: ${v.help}\n  ${v.nodes.map((n) => n.target.join(" ")).join("\n  ")}`);
    if (violations.length > blocking.length) {
      console.log("Non-blocking axe findings:\n" + summary(violations.filter((v) => !blocking.includes(v))).join("\n"));
    }
    expect(blocking, summary(blocking).join("\n")).toEqual([]);
  });
}
