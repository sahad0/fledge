import { sendJson } from "../http.js";

export function health(_req, res) {
  sendJson(res, 200, { ok: true, service: "notes" });
}
