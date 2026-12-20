import { settings } from "../../shared/infra/settings/settings";

/** `/pay/<claim code>/`, the only shape a pay link has; anything else is 404. */
const PAY_PATH = /^\/pay(?:\/([A-Za-z0-9_-]{1,64}))?\/?$/;

/**
 * An older plugin's pay link, PAY_URL + `<claim code>/` (since 7.0, TASK-2.7). allay.chat's site sends it on itself,
 * but a copy of allay.chat on its own domain has no site in front, so the backend answers PUBLIC_URL/pay/ the same way:
 * into the server panel's enter page with the code after #, where it signs in by the code and opens the License page.
 * The code is a key, so no cache keeps the answer and no Referer carries it.
 */
export const payLinks = () => async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const match = url.pathname.match(PAY_PATH);
  if (!match) return new Response("Not found", { status: 404 });
  const panel = settings.get("PANEL_URL");
  const location = match[1] ? `${panel}enter${url.search}#claim=${match[1]}` : panel;
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" },
  });
};
