/**
 * Browser control HTTP routes.
 *
 * Endpoints:
 *   GET  /browser/status      - Check if browser is connected
 *   POST /browser/connect     - Connect to browser
 *   GET  /browser/tabs        - List open tabs
 *   POST /browser/navigate    - Navigate to URL
 *   GET  /browser/snapshot    - Get page snapshot for AI
 *   POST /browser/screenshot  - Capture screenshot
 *   POST /browser/act         - Perform action (click, type, etc.)
 *   POST /browser/evaluate    - Run JavaScript
 *   POST /browser/close       - Close a page
 */

import { Router, type Request, type Response } from "express";
import * as browser from "./client.js";

export function createBrowserRouter() {
  const router = Router();

  // Health check
  router.get("/status", async (_req: Request, res: Response) => {
    try {
      const connected = await browser.isConnected();
      res.json({ ok: true, connected });
    } catch (err) {
      res.json({ ok: false, connected: false, error: String(err) });
    }
  });

  // Connect to browser
  router.post("/connect", async (req: Request, res: Response) => {
    try {
      const { cdpUrl } = req.body ?? {};
      await browser.connect({ cdpUrl });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // List tabs
  router.get("/tabs", async (_req: Request, res: Response) => {
    try {
      const tabs = await browser.listTabs();
      res.json({ ok: true, tabs });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Navigate
  router.post("/navigate", async (req: Request, res: Response) => {
    try {
      const { url, cdpUrl } = req.body ?? {};
      if (!url) {
        res.status(400).json({ ok: false, error: "url is required" });
        return;
      }
      const result = await browser.navigate(url, { cdpUrl });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Snapshot
  router.get("/snapshot", async (req: Request, res: Response) => {
    try {
      const targetId = req.query.targetId as string | undefined;
      const result = await browser.snapshot({ targetId });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Screenshot
  router.post("/screenshot", async (req: Request, res: Response) => {
    try {
      const { targetId, fullPage } = req.body ?? {};
      const result = await browser.screenshot({ targetId, fullPage });

      // Return as base64 for JSON response
      res.json({
        ok: true,
        image: result.buffer.toString("base64"),
        contentType: "image/png",
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Act
  router.post("/act", async (req: Request, res: Response) => {
    try {
      const {
        kind,
        ref,
        text,
        key,
        values,
        submit,
        direction,
        timeMs,
        waitForText,
        targetId,
      } = req.body ?? {};

      if (!kind) {
        res.status(400).json({ ok: false, error: "kind is required" });
        return;
      }

      const result = await browser.act(
        { kind, ref, text, key, values, submit, direction, timeMs, waitForText },
        { targetId }
      );

      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Evaluate JavaScript
  router.post("/evaluate", async (req: Request, res: Response) => {
    try {
      const { expression, targetId } = req.body ?? {};

      if (!expression) {
        res.status(400).json({ ok: false, error: "expression is required" });
        return;
      }

      const result = await browser.evaluate(expression, { targetId });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Close page
  router.post("/close", async (req: Request, res: Response) => {
    try {
      const { targetId } = req.body ?? {};
      await browser.closePage({ targetId });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  return router;
}
