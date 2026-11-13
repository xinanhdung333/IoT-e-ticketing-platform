import { All, Controller, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import { Request, Response } from "express";

/** Premium access control lives in the QR service; the public API forwards /api/v1/access/* unchanged. */
@Controller("api/v1/access")
export class AccessProxyController {
  @All("*")
  async forward(@Req() req: Request, @Res() res: Response) {
    const base = process.env.QR_SERVICE_URL ?? "http://localhost:3005";
    const apiKey = req.headers["x-api-key"];
    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(`${base}${req.originalUrl}`, {
        method: req.method,
        headers: { "Content-Type": "application/json", ...(typeof apiKey === "string" ? { "x-api-key": apiKey } : {}) },
        ...(["GET", "HEAD"].includes(req.method) ? {} : { body: JSON.stringify(req.body ?? {}) }),
        signal: AbortSignal.timeout(8000)
      });
    } catch (error) {
      throw new ServiceUnavailableException({ error: "qr_service_unavailable", message: "QR service is unavailable" }, { cause: error instanceof Error ? error : undefined });
    }
    const payload = await response.json().catch(() => ({ error: "qr_service_error", message: "QR service request failed" }));
    res.setHeader("Cache-Control", "no-store");
    // The widget endpoint is meant to be embedded on the customer's own site.
    if (req.path.includes("/widget/")) res.setHeader("Access-Control-Allow-Origin", "*");
    return res.status(response.status).json(payload);
  }
}
