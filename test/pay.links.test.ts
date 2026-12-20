import { describe, expect, test } from "bun:test";
import { payLinks } from "../src/features/panel/panel.pay";

const open = (path: string) => payLinks()(new Request(`http://localhost${path}`));

describe("an older plugin's pay link on the backend itself (TASK-2.7)", () => {
  test("goes into the server panel with the code after #, where no log or Referer sees it", async () => {
    const response = await open("/pay/AbC-12_xyz/");
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://allay.chat/panel/enter#claim=AbC-12_xyz");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  });

  test("keeps the plugin's pick and takes the link without its slash", async () => {
    expect((await open("/pay/code1?plan=advanced_month")).headers.get("Location")).toBe("https://allay.chat/panel/enter?plan=advanced_month#claim=code1");
  });

  test("without a code opens the panel, and anything else is not found", async () => {
    expect((await open("/pay/")).headers.get("Location")).toBe("https://allay.chat/panel/");
    for (const path of ["/pay/a%20b/", "/pay/a/b/", `/pay/${"x".repeat(65)}/`, "/payments/"]) expect((await open(path)).status).toBe(404);
  });
});
