import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, normalize, relative, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { validateSingRequest } from "./src/composer/singScore";
import { DEFAULT_CLAUDE_EFFORT, DEFAULT_CLAUDE_MODEL, resolveClaudeConfig, type ClaudeEffortLevel } from "./src/gemini/claudeConfig";
import {
  classifySingFailure,
  computeRenderTimeoutMs,
  createAbandonedPidTracker,
  evaluateSingerHealth,
  HUD_SINGER_RESTART_FAILED,
  SINGER_STARTUP_TIMEOUT_MS,
  type SingerHealthSnapshot,
} from "./src/singer/singerSupervisor";

const AUDIO_EXT_RE = /\.(wav|mp3|ogg|flac|m4a|aac|aiff|webm)$/i;

function isPathInside(parentDir: string, candidatePath: string): boolean {
  const rel = relative(resolve(parentDir), resolve(candidatePath));
  if (isAbsolute(rel)) return false;
  const first = rel.split(/[\\/]/)[0];
  return first !== "..";
}

function runChildProcess(
  cmd: string,
  args: string[],
  timeoutMs: number,
  maxBuffer = 4 * 1024 * 1024
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let settled = false;

    const finish = (
      err: Error | null,
      res?: { status: number | null; stdout: string; stderr: string; timedOut: boolean }
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectPromise(err);
      else resolvePromise(res!);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes <= maxBuffer) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      errBytes += chunk.length;
      if (errBytes <= maxBuffer) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(err));
    child.on("close", (code) => finish(null, { status: code, stdout, stderr, timedOut }));
  });
}

interface SseClient {
  role: "studio" | "tv" | "remote";
  res: ServerResponse;
}

function findBrowserExecutable(): string | null {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Zero-dependency WebRTC signaling relay (SSE + POST) + PC Auto-Wake embedded in Vite.
 * When the Samsung TV app opens and no studio tab is connected yet, Vite automatically
 * launches Chrome/Edge on your host machine with --autoplay-policy=no-user-gesture-required
 * to http://localhost:5173/?autobeam=1 so the RTX 5070 studio boots hands-free!
 */
function tvSignalingPlugin(): Plugin {
  const clients = new Set<SseClient>();
  let lastAutoLaunchMs = 0;

  function hasRole(role: "studio" | "tv" | "remote"): boolean {
    for (const c of clients) {
      if (c.role === role) return true;
    }
    return false;
  }

  function safeWrite(res: ServerResponse, chunk: string): boolean {
    if (res.writableEnded || res.destroyed) return false;
    try {
      res.write(chunk);
      return true;
    } catch {
      return false;
    }
  }

  function broadcastTo(targetRole: "studio" | "tv" | "remote", payload: unknown): void {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const c of clients) {
      if (c.role === targetRole) {
        if (!safeWrite(c.res, line)) {
          clients.delete(c);
        }
      }
    }
  }

  function maybeAutoWakeStudio(): boolean {
    if (hasRole("studio")) return false;
    const now = Date.now();
    if (now - lastAutoLaunchMs < 15_000) return true;
    const browser = findBrowserExecutable();
    if (!browser) return false;

    lastAutoLaunchMs = now;
    try {
      const child = spawn(
        browser,
        [
          "--autoplay-policy=no-user-gesture-required",
          "--new-window",
          "http://localhost:5173/?autobeam=1",
        ],
        { detached: true, stdio: "ignore" }
      );
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  return {
    name: "tv-webrtc-signaling",
    configureServer(server) {
      server.middlewares.use("/api/rtc/events", (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? "", "http://localhost");
        const rawRole = url.searchParams.get("role");
        const role: "studio" | "tv" | "remote" =
          rawRole === "tv" ? "tv" : rawRole === "remote" ? "remote" : "studio";

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*",
        });
        safeWrite(res, `data: ${JSON.stringify({ type: "connected", role })}\n\n`);

        const client: SseClient = { role, res };
        // Evict any stale duplicate client of studio/tv so two studio tabs
        // can NEVER race WebRTC offers against the Samsung TV.
        // Multiple phone remotes are allowed simultaneously.
        if (role !== "remote") {
          for (const existing of clients) {
            if (existing.role === role) {
              try {
                existing.res.end();
              } catch {
                // ignore
              }
              clients.delete(existing);
            }
          }
        }
        clients.add(client);

        if (role === "tv") {
          if (hasRole("studio")) {
            safeWrite(
              res,
              `data: ${JSON.stringify({
                type: "progress",
                percent: 45,
                message: "Studio Host online — locking 720p30 HD stream...",
              })}\n\n`
            );
          } else {
            const woke = maybeAutoWakeStudio();
            safeWrite(
              res,
              `data: ${JSON.stringify({
                type: "progress",
                percent: 32,
                message: woke
                  ? "Waking GPU Studio automatically..."
                  : "Waiting for Studio Host (http://localhost:5173)...",
              })}\n\n`
            );
          }
        } else if (role === "remote") {
          broadcastTo("studio", { type: "remote-joined" });
        }

        if (role === "tv" || role === "studio") {
          broadcastTo(role === "tv" ? "studio" : "tv", { type: "peer-joined", role });
        }

        const keepAlive = setInterval(() => {
          if (!safeWrite(res, ": ping\n\n")) {
            clearInterval(keepAlive);
            clients.delete(client);
          }
        }, 15_000);

        req.on("close", () => {
          clearInterval(keepAlive);
          const wasPresent = clients.delete(client);
          if (wasPresent && (role === "tv" || role === "studio") && !hasRole(role)) {
            broadcastTo(role === "tv" ? "studio" : "tv", { type: "peer-left", role });
          }
        });
      });

      server.middlewares.use("/api/rtc/send", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end();
          return;
        }
        let raw = "";
        req.on("data", (chunk) => {
          raw += String(chunk);
        });
        req.on("end", () => {
          try {
            const msg = JSON.parse(raw) as {
              to?: "studio" | "tv" | "remote";
              [k: string]: unknown;
            };
            if (msg.to === "studio" || msg.to === "tv" || msg.to === "remote") {
              broadcastTo(msg.to, msg);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end('{"ok":true}');
          } catch {
            res.writeHead(400);
            res.end('{"ok":false}');
          }
        });
      });

      // Live Vocal Stem Recorder endpoint -> saves 16-bit WAV takes into public/samples/vocals/
      // and updates public/samples/vocals/strudel.json so Strudel & any AI agent can play s("vocal:N")!
      server.middlewares.use("/api/vocals/save", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        req.on("end", () => {
          try {
            const vocalsDir = resolve(process.cwd(), "public", "samples", "vocals");
            mkdirSync(vocalsDir, { recursive: true });
            const existing = readdirSync(vocalsDir)
              .filter((f) => /^take-\d+\.wav$/u.test(f))
              .sort((a, b) => {
                const na = Number(/\d+/u.exec(a)?.[0] ?? 0);
                const nb = Number(/\d+/u.exec(b)?.[0] ?? 0);
                return na - nb;
              });
            const nextNum = existing.length + 1;
            const filename = `take-${nextNum}.wav`;
            const wavBuf = Buffer.concat(chunks);
            writeFileSync(resolve(vocalsDir, filename), wavBuf);

            const allTakes = [...existing, filename];
            const manifestPath = resolve(vocalsDir, "strudel.json");
            let existingSung: string[] | undefined;
            if (existsSync(manifestPath)) {
              try {
                const prev = JSON.parse(readFileSync(manifestPath, "utf8")) as { sung?: unknown };
                if (Array.isArray(prev.sung)) {
                  existingSung = prev.sung.filter((x): x is string => typeof x === "string");
                }
              } catch {
                // ignore malformed previous manifest
              }
            }
            const manifest: Record<string, unknown> = {
              _base: "/samples/vocals/",
              vocal: allTakes,
            };
            if (existingSung && existingSung.length > 0) {
              manifest.sung = existingSung;
            }
            writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: true,
                index: allTakes.length - 1,
                filename,
                manifestUrl: "/samples/vocals/strudel.json",
                takes: allTakes,
              })
            );
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
          }
        });
      });

      // Raw studio take debug saver -> saves WAVs into public/samples/takes/take-<ts>-<kind>.wav
      // without touching public/samples/vocals/strudel.json or vocal:N numbering.
      server.middlewares.use("/api/takes/save", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end();
          return;
        }
        const url = new URL(req.url ?? "", "http://localhost");
        const rawKind = (url.searchParams.get("kind") ?? "").toLowerCase();
        const safeKind =
          rawKind === "instrument" || rawKind === "drums" || rawKind === "vocal"
            ? rawKind
            : "take";
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        req.on("end", () => {
          try {
            const takesDir = resolve(process.cwd(), "public", "samples", "takes");
            mkdirSync(takesDir, { recursive: true });
            const filename = `take-${Date.now()}-${safeKind}.wav`;
            const wavBuf = Buffer.concat(chunks);
            writeFileSync(resolve(takesDir, filename), wavBuf);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: true,
                kind: safeKind,
                filename,
                url: `/samples/takes/${filename}`,
              })
            );
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
          }
        });
      });
    },
  };
}

/**
 * Optional local bridge to YuE2-Studio (default http://127.0.0.1:8791) + local YuE2 directory (YUE2_ROOT).
 * Gracefully reports offline when YuE2-Studio isn't running so Disco Live Coder
 * remains zero-dependency for standalone users.
 */
function yue2BridgePlugin(): Plugin {
  const YUE2_API_BASE = process.env.YUE2_API_URL ?? "http://127.0.0.1:8791";
  const YUE2_ROOT = process.env.YUE2_ROOT ?? resolve(process.cwd(), "yue2-studio");

  function getYue2SamplesDir(): string {
    return resolve(process.cwd(), "public", "samples", "yue2");
  }

  function readYue2Manifest(): { _base: string; yue2: string[] } {
    const dir = getYue2SamplesDir();
    const manifestPath = resolve(dir, "strudel.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          _base?: string;
          yue2?: unknown;
        };
        if (Array.isArray(parsed.yue2)) {
          return {
            _base: parsed._base ?? "/samples/yue2/",
            yue2: parsed.yue2.filter((x): x is string => typeof x === "string"),
          };
        }
      } catch {
        // fall through to rebuild
      }
    }
    if (!existsSync(dir)) return { _base: "/samples/yue2/", yue2: [] };
    const wavs = readdirSync(dir)
      .filter((f) => /\.(wav|mp3|ogg|flac)$/iu.test(f))
      .sort();
    return { _base: "/samples/yue2/", yue2: wavs };
  }

  function sanitizeSlug(raw: string): string {
    const cleaned = raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 48);
    return cleaned || `track-${Date.now()}`;
  }

  return {
    name: "yue2-studio-bridge",
    configureServer(server) {
      // GET /api/yue2/health -> checks local YuE2-Studio API + staged SMB assets
      server.middlewares.use("/api/yue2/health", async (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        let apiOnline = false;
        let apiStatus: number | null = null;
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 1500);
          const r = await fetch(YUE2_API_BASE, { signal: ctrl.signal });
          clearTimeout(timer);
          apiOnline = true;
          apiStatus = r.status;
        } catch {
          apiOnline = false;
        }

        const appExe = resolve(YUE2_ROOT, "app", "YuE2-Studio.exe");
        const v2Model = resolve(
          YUE2_ROOT,
          "models",
          "YuE2-RS-FTW-4.6B_v2",
          "YuE2-RS-FTW-4.6B-Q8_0.gguf"
        );
        const manifest = readYue2Manifest();

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            apiOnline,
            apiStatus,
            apiBase: YUE2_API_BASE,
            stagedApp: existsSync(appExe),
            stagedModelV2Q8: existsSync(v2Model),
            samples: manifest.yue2,
            manifestUrl: "/samples/yue2/strudel.json",
          })
        );
      });

      // GET /api/yue2/samples -> lists imported YuE2 stems/tracks available to Strudel as s("yue2:N")
      server.middlewares.use("/api/yue2/samples", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        const manifest = readYue2Manifest();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, manifestUrl: "/samples/yue2/strudel.json", ...manifest }));
      });

      // POST /api/yue2/import -> imports either raw audio bytes OR JSON { sourcePath, name } from YUE2_ROOT
      // into public/samples/yue2/ and updates public/samples/yue2/strudel.json
      server.middlewares.use("/api/yue2/import", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end('{"ok":false,"error":"Method not allowed"}');
          return;
        }

        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        req.on("end", () => {
          try {
            const bodyBuf = Buffer.concat(chunks);
            const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
            const samplesDir = getYue2SamplesDir();
            mkdirSync(samplesDir, { recursive: true });

            let filename: string;
            if (contentType.includes("application/json")) {
              const payload = JSON.parse(bodyBuf.toString("utf8")) as {
                sourcePath?: string;
                name?: string;
              };
              if (!payload.sourcePath) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end('{"ok":false,"error":"Missing sourcePath"}');
                return;
              }
              const normSrc = normalize(payload.sourcePath);
              if (!isPathInside(YUE2_ROOT, normSrc)) {
                res.writeHead(403, { "Content-Type": "application/json" });
                res.end('{"ok":false,"error":"sourcePath must be inside YUE2_ROOT"}');
                return;
              }
              if (!AUDIO_EXT_RE.test(normSrc)) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end('{"ok":false,"error":"Unsupported audio file extension"}');
                return;
              }
              if (!existsSync(normSrc)) {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end('{"ok":false,"error":"sourcePath not found"}');
                return;
              }
              const ext = extname(normSrc) || ".wav";
              const slug = sanitizeSlug(payload.name ?? basename(normSrc, ext));
              filename = `${slug}${ext.toLowerCase()}`;
              copyFileSync(normSrc, resolve(samplesDir, filename));
            } else {
              const url = new URL(req.url ?? "", "http://localhost");
              const slug = sanitizeSlug(url.searchParams.get("name") ?? `yue2-${Date.now()}`);
              filename = `${slug}.wav`;
              writeFileSync(resolve(samplesDir, filename), bodyBuf);
            }

            const manifest = readYue2Manifest();
            const existingIdx = manifest.yue2.indexOf(filename);
            const index = existingIdx >= 0 ? existingIdx : manifest.yue2.length;
            if (existingIdx < 0) {
              manifest.yue2.push(filename);
            }
            writeFileSync(
              resolve(samplesDir, "strudel.json"),
              JSON.stringify(manifest, null, 2)
            );

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: true,
                index,
                sampleName: `yue2:${index}`,
                filename,
                manifestUrl: "/samples/yue2/strudel.json",
                samples: manifest.yue2,
              })
            );
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
          }
        });
      });

      // Upgrade 1: POST /api/yue2/analyze -> Self-Listening MixLens AI Audio Critique (0 VRAM)
      server.middlewares.use("/api/yue2/analyze", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end('{"ok":false,"error":"Method not allowed"}');
          return;
        }
        let raw = "";
        req.on("data", (c) => {
          raw += String(c);
        });
        req.on("end", async () => {
          try {
            const body = JSON.parse(raw) as { filePath?: string; genre?: string; key?: string };
            if (
              !body.filePath ||
              body.filePath.trim().startsWith("-") ||
              !AUDIO_EXT_RE.test(body.filePath) ||
              !existsSync(body.filePath)
            ) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end('{"ok":false,"error":"filePath missing, invalid, or not found"}');
              return;
            }
            if (
              (body.genre !== undefined && String(body.genre).trim().startsWith("-")) ||
              (body.key !== undefined && String(body.key).trim().startsWith("-"))
            ) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end('{"ok":false,"error":"Invalid genre or key"}');
              return;
            }
            const mixlens = resolve(YUE2_ROOT, "app", "resources", "analysis-tools", "mixlens.exe");
            if (!existsSync(mixlens)) {
              res.writeHead(503, { "Content-Type": "application/json" });
              res.end('{"ok":false,"error":"mixlens.exe not found"}');
              return;
            }
            const args = ["analyze", body.filePath, "--ai"];
            if (body.genre) args.push("--genre", body.genre);
            if (body.key) args.push("--key", body.key);
            const proc = await runChildProcess(mixlens, args, 45_000);
            if (proc.timedOut || proc.status !== 0) {
              throw new Error(proc.stderr || proc.stdout || (proc.timedOut ? "mixlens timed out" : "mixlens failed"));
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, report: proc.stdout }));
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });

      // Upgrade 2: POST /api/yue2/stems -> Zero-VRAM FFmpeg Hybrid Stem Splitter (vox/bass/other)
      // Registers yue2_vox, yue2_bass, yue2_other into public/samples/yue2/strudel.json
      server.middlewares.use("/api/yue2/stems", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end('{"ok":false,"error":"Method not allowed"}');
          return;
        }
        let raw = "";
        req.on("data", (c) => {
          raw += String(c);
        });
        req.on("end", async () => {
          try {
            const body = JSON.parse(raw) as { sourcePath?: string; name?: string; bpm?: number };
            if (
              !body.sourcePath ||
              body.sourcePath.trim().startsWith("-") ||
              !AUDIO_EXT_RE.test(body.sourcePath) ||
              !existsSync(body.sourcePath)
            ) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end('{"ok":false,"error":"sourcePath missing, invalid, or not found"}');
              return;
            }
            const slug = sanitizeSlug(body.name ?? basename(body.sourcePath, extname(body.sourcePath)));
            const stemsDir = resolve(getYue2SamplesDir(), "stems", slug);
            mkdirSync(stemsDir, { recursive: true });

            const voxOut = resolve(stemsDir, "vox.wav");
            const bassOut = resolve(stemsDir, "bass.wav");
            const otherOut = resolve(stemsDir, "other.wav");

            // Fast zero-VRAM frequency + mid/side stem isolation via FFmpeg
            const stemJobs: string[][] = [
              [
                "-y", "-hide_banner", "-loglevel", "error", "-i", body.sourcePath,
                "-af", "pan=mono|c0=0.5*c0+0.5*c1,highpass=f=220,lowpass=f=4800",
                "-ar", "48000", "-ac", "2", voxOut,
              ],
              [
                "-y", "-hide_banner", "-loglevel", "error", "-i", body.sourcePath,
                "-af", "lowpass=f=180",
                "-ar", "48000", "-ac", "2", bassOut,
              ],
              [
                "-y", "-hide_banner", "-loglevel", "error", "-i", body.sourcePath,
                "-af", "stereotools=mlev=0.35:slev=1.25,highpass=f=180",
                "-ar", "48000", "-ac", "2", otherOut,
              ],
            ];
            for (const ffArgs of stemJobs) {
              const proc = await runChildProcess("ffmpeg", ffArgs, 60_000);
              if (proc.timedOut || proc.status !== 0) {
                throw new Error(proc.stderr || proc.stdout || (proc.timedOut ? "ffmpeg timed out" : "ffmpeg failed"));
              }
            }

            const samplesDir = getYue2SamplesDir();
            const manifestPath = resolve(samplesDir, "strudel.json");
            const manifest: Record<string, unknown> = existsSync(manifestPath)
              ? (JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>)
              : { _base: "/samples/yue2/", yue2: [] };

            const appendStem = (bank: string, rel: string) => {
              const arr = Array.isArray(manifest[bank]) ? [...(manifest[bank] as string[])] : [];
              if (!arr.includes(rel)) arr.push(rel);
              manifest[bank] = arr;
              return arr.indexOf(rel);
            };
            const voxIdx = appendStem("yue2_vox", `stems/${slug}/vox.wav`);
            const bassIdx = appendStem("yue2_bass", `stems/${slug}/bass.wav`);
            const otherIdx = appendStem("yue2_other", `stems/${slug}/other.wav`);
            writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              ok: true,
              slug,
              bpm: body.bpm ?? 128,
              manifestUrl: "/samples/yue2/strudel.json",
              stems: {
                vox: `yue2_vox:${voxIdx}`,
                bass: `yue2_bass:${bassIdx}`,
                other: `yue2_other:${otherIdx}`,
              },
            }));
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });

      // Upgrade 3: POST /api/couch/transcribe -> Local CPU faster-whisper (127.0.0.1:8795, 0 VRAM)
      server.middlewares.use("/api/couch/transcribe", (req: IncomingMessage, res: ServerResponse) => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on("end", async () => {
          try {
            const upstream = await fetch("http://127.0.0.1:8795/transcribe", {
              method: "POST",
              headers: { "Content-Type": "audio/wav" },
              body: Buffer.concat(chunks),
            });
            const text = await upstream.text();
            res.writeHead(upstream.status, { "Content-Type": "application/json" });
            res.end(text);
          } catch (err) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              ok: false,
              error: "Local couch_whisper.py server not running on 127.0.0.1:8795",
              detail: err instanceof Error ? err.message : String(err),
            }));
          }
        });
      });

      // Upgrade 4: POST /api/yue2/transcribe -> SheetSage2 Audio-to-ABC-Score on yue-server (:18087)
      server.middlewares.use("/api/yue2/transcribe", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on("end", async () => {
          try {
            const yueServerUrl = process.env.YUE_SERVER_URL ?? "http://127.0.0.1:18087";
            const upstream = await fetch(`${yueServerUrl}/transcribe`, {
              method: "POST",
              headers: { "Content-Type": String(req.headers["content-type"] ?? "audio/wav") },
              body: Buffer.concat(chunks),
            });
            const text = await upstream.text();
            res.writeHead(upstream.status, { "Content-Type": "application/json" });
            res.end(text);
          } catch (err) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              ok: false,
              error: "yue-server /transcribe unreachable (start yue-server with --transcriber <sheetsage.gguf>)",
              detail: err instanceof Error ? err.message : String(err),
            }));
          }
        });
      });

      // POST /api/perform/analyze?mode=hum|beatbox&bpm=128&key=F%20minor -> Universal Phone/Browser Hum & Beatbox analyzer
      server.middlewares.use("/api/perform/analyze", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
          return;
        }
        const url = new URL(req.url ?? "/", "http://localhost");
        const mode = (url.searchParams.get("mode") ?? "hum").toLowerCase() === "beatbox" ? "beatbox" : "hum";
        const bpm = Number(url.searchParams.get("bpm") ?? "128") || 128;
        const key = (url.searchParams.get("key") ?? "C minor").slice(0, 32);
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on("end", async () => {
          const tmpFile = resolve(tmpdir(), `dlc-perform-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.audio`);
          try {
            const buf = Buffer.concat(chunks);
            if (buf.length < 256) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "Empty audio clip" }));
              return;
            }
            writeFileSync(tmpFile, buf);
            const scriptPath = resolve(process.cwd(), "scripts", "analyze-perform.py");
            const proc = await runChildProcess(
              "python",
              [scriptPath, tmpFile, mode, String(bpm), key],
              45_000,
              4 * 1024 * 1024
            );
            if (proc.timedOut || proc.status !== 0) {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: proc.stderr || proc.stdout || "analyze-perform failed" }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(proc.stdout.trim() || JSON.stringify({ ok: false, error: "Empty analyzer response" }));
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          } finally {
            try { unlinkSync(tmpFile); } catch { /* ignore */ }
          }
        });
      });

      // POST /api/yue2/fusion -> Upgrade 5: Agent-Callable Multi-Pass Beat-Locked DJ Fusion Engine
      server.middlewares.use("/api/yue2/fusion", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
          return;
        }
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
              slug?: string;
              bpm?: number;
              key?: string;
              movements?: unknown[];
              mashupClimax?: boolean;
              stripDownOutro?: boolean;
              autoImportToStrudel?: boolean;
              outputDir?: string;
            };
            if (!Array.isArray(body.movements) || body.movements.length < 2) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "movements array with at least 2 pure-genre sections is required" }));
              return;
            }
            const slug = sanitizeSlug(body.slug ?? `fusion-${Date.now()}`);
            const outDir = body.outputDir ? resolve(body.outputDir) : resolve(getYue2SamplesDir(), "fusion", slug);
            if (body.outputDir && !isPathInside(process.cwd(), outDir) && !isPathInside(YUE2_ROOT, outDir)) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "outputDir must be inside project folder or YUE2_ROOT" }));
              return;
            }
            mkdirSync(outDir, { recursive: true });
            const recipePath = resolve(outDir, `${slug}.recipe.json`);
            writeFileSync(
              recipePath,
              JSON.stringify(
                {
                  slug,
                  bpm: body.bpm ?? 128,
                  key: body.key ?? "F minor",
                  movements: body.movements,
                  mashupClimax: body.mashupClimax ?? true,
                  stripDownOutro: body.stripDownOutro ?? true,
                  outputDir: outDir,
                  yueServerUrl: process.env.YUE_SERVER_URL ?? "http://127.0.0.1:18087",
                },
                null,
                2
              )
            );
            const scriptPath = resolve(process.cwd(), "scripts", "dj-fusion.py");
            const proc = await runChildProcess(
              "python",
              [scriptPath, recipePath],
              900_000,
              20 * 1024 * 1024
            );
            if (proc.timedOut || proc.status !== 0) {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: proc.stderr || proc.stdout || "dj-fusion failed" }));
              return;
            }
            const parsed = JSON.parse(proc.stdout.trim().split(/\r?\n/).pop() || "{}") as {
              ok?: boolean;
              wavPath?: string;
              mp3Path?: string;
              timeline?: unknown[];
              durationSec?: number;
            };
            let strudelSample: string | undefined;
            if (body.autoImportToStrudel !== false && parsed.wavPath && existsSync(parsed.wavPath)) {
              const samplesDir = getYue2SamplesDir();
              mkdirSync(samplesDir, { recursive: true });
              const targetName = `${slug}_fusion.wav`;
              copyFileSync(parsed.wavPath, resolve(samplesDir, targetName));
              const manifest = readYue2Manifest();
              if (!manifest.yue2.includes(targetName)) manifest.yue2.push(targetName);
              writeFileSync(resolve(samplesDir, "strudel.json"), JSON.stringify(manifest, null, 2));
              const idx = manifest.yue2.indexOf(targetName);
              strudelSample = `yue2:${idx}`;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ...parsed, strudelSample, recipePath }));
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });

      // ALL /api/yue2/proxy/* -> transparent local proxy to YuE2-Studio Axum API (127.0.0.1:8791)
      server.middlewares.use("/api/yue2/proxy", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkOptionalOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const subPath = req.url ?? "/";
        const targetUrl = `${YUE2_API_BASE}${subPath.startsWith("/") ? subPath : `/${subPath}`}`;
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        req.on("end", async () => {
          try {
            const hasBody = req.method !== "GET" && req.method !== "HEAD" && chunks.length > 0;
            const upstream = await fetch(targetUrl, {
              method: req.method ?? "GET",
              headers: req.headers["content-type"]
                ? { "Content-Type": String(req.headers["content-type"]) }
                : undefined,
              body: hasBody ? Buffer.concat(chunks) : undefined,
            });
            const ct = upstream.headers.get("content-type") ?? "application/octet-stream";
            const buf = Buffer.from(await upstream.arrayBuffer());
            res.writeHead(upstream.status, { "Content-Type": ct });
            res.end(buf);
          } catch (err) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                error: "YuE2-Studio local API is unreachable",
                detail: err instanceof Error ? err.message : String(err),
              })
            );
          }
        });
      });
    },
  };
}

function resolveClaudeBinary(): string | null {
  const candidates = [
    process.env.CLAUDE_BIN,
    process.env.APPDATA
      ? resolve(process.env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")
      : undefined,
    // Native installer location (claude.exe); avoids spawning via cmd.exe shell, which truncates
    // a multi-line --system-prompt at the first newline.
    process.env.USERPROFILE ? resolve(process.env.USERPROFILE, ".local", "bin", "claude.exe") : undefined,
    "claude",
  ].filter((v): v is string => Boolean(v));

  for (const candidate of candidates) {
    if (candidate === "claude") {
      if (process.platform === "win32") {
        try {
          const whereRes = spawnSync("where.exe", ["claude"], {
            encoding: "utf8",
            timeout: 2000,
            windowsHide: true,
          });
          if (whereRes.status === 0 && whereRes.stdout) {
            const lines = whereRes.stdout
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            const exeLine = lines.find((l) => /\.exe$/i.test(l) && existsSync(l));
            if (exeLine) return exeLine;
            for (const line of lines) {
              if (/\.cmd$/i.test(line)) {
                const siblingExe = resolve(dirname(line), "claude.exe");
                if (existsSync(siblingExe)) return siblingExe;
              }
            }
          }
        } catch {
          // fall through to bare "claude"
        }
      }
      return candidate;
    }
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function buildClaudeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  return env;
}

function resolveAgyBinary(): string | null {
  if (process.env.AGY_BIN && existsSync(process.env.AGY_BIN)) return process.env.AGY_BIN;
  const localAppData = process.env.LOCALAPPDATA ?? "";
  if (localAppData) {
    const specific = resolve(localAppData, "agy", "bin", "agy.exe");
    if (existsSync(specific)) return specific;
  }
  return null; // PATH fallback verified in health endpoint via spawnSync
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(unfenced);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback to outer brace extraction
  }
  const first = unfenced.indexOf("{");
  const last = unfenced.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      const parsed = JSON.parse(unfenced.slice(first, last + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function isLanModeEnabled(): boolean {
  return (
    process.env.STUDIO_LAN === "1" ||
    process.env.VITE_LAN === "1" ||
    process.argv.some((a) => a === "--host" || a.startsWith("--host="))
  );
}

function isTailnetIp(host: string): boolean {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const b = Number(m[1]);
  const c = Number(m[2]);
  const d = Number(m[3]);
  return b >= 64 && b <= 127 && c <= 255 && d <= 255;
}

function isPrivateLanIp(host: string): boolean {
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m) {
    const b = Number(m[1]);
    return b >= 16 && b <= 31;
  }
  return false;
}

function extraAllowedHosts(): string[] {
  return (process.env.DISCO_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function stripPort(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(1, end) : trimmed;
  }
  return trimmed.split(":")[0] ?? trimmed;
}

function isTrustedHost(hostname: string, lanMode: boolean): boolean {
  const h = hostname.trim().toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  if (h.endsWith(".ts.net")) return true;
  if (extraAllowedHosts().includes(h)) return true;
  if (lanMode && (isTailnetIp(h) || isPrivateLanIp(h))) return true;
  return false;
}

function getAllowedOriginsEnv(): Set<string> {
  const raw = process.env.CLAUDE_ALLOWED_ORIGINS ?? "";
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}

function isTrustedOriginHeader(origin: string, lanMode: boolean): boolean {
  const extraAllowed = getAllowedOriginsEnv();
  if (extraAllowed.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      isTrustedHost(parsed.hostname, lanMode)
    );
  } catch {
    return false;
  }
}

function checkOptionalOrigin(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (!origin) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    return true;
  }
  if (!isTrustedOriginHeader(origin, isLanModeEnabled())) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Forbidden origin" }));
    return false;
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  return true;
}

function checkClaudeOrigin(req: IncomingMessage, res: ServerResponse): boolean {
  const lanMode = isLanModeEnabled();
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";

  if (origin) {
    if (!isTrustedOriginHeader(origin, lanMode)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Forbidden origin for Claude bridge" }));
      return false;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    return true;
  }

  const hostHeader = typeof req.headers.host === "string" ? req.headers.host : "";
  const hostname = stripPort(hostHeader);
  if (!hostname || !isTrustedHost(hostname, lanMode)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Forbidden host for Claude bridge" }));
    return false;
  }
  return true;
}

interface PendingTurn {
  resolve: (value: { text: string; latencyMs: number }) => void;
  reject: (err: Error) => void;
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
}

class PersistentClaudeWorker {
  private child: ReturnType<typeof spawn> | null = null;
  private buffer = "";
  private turns = 0;
  private systemPrompt = "";
  private model = DEFAULT_CLAUDE_MODEL;
  private effort: ClaudeEffortLevel = DEFAULT_CLAUDE_EFFORT;
  private pending: PendingTurn | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly maxTurns = 8;

  private reset(reason?: string): void {
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error(reason ?? "Claude worker reset"));
      this.pending = null;
    }
    if (this.child) {
      try { this.child.kill("SIGKILL"); } catch { /* ignore */ }
      this.child = null;
    }
    this.buffer = "";
    this.turns = 0;
  }

  public dispose(): void {
    this.reset("Server shutting down");
  }

  private ensureStarted(binary: string, model: string, effort: ClaudeEffortLevel, systemPrompt: string): void {
    if (
      this.child &&
      !this.child.killed &&
      this.child.exitCode === null &&
      this.turns < this.maxTurns &&
      this.model === model &&
      this.effort === effort &&
      this.systemPrompt === systemPrompt
    ) {
      return;
    }
    this.reset("Recycling worker");
    this.model = model;
    this.effort = effort;
    this.systemPrompt = systemPrompt;
    const args = [
      "-p",
      "--verbose",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--tools", "",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--strict-mcp-config",
      "--model", model,
      "--effort", effort,
      "--system-prompt", systemPrompt,
    ];
    const child = spawn(binary, args, {
      env: buildClaudeEnv(),
      shell: process.platform === "win32" && binary === "claude",
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stdout?.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      let nl: number;
      while ((nl = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line || !this.pending) continue;
        try {
          const msg = JSON.parse(line) as { type?: string; is_error?: boolean; result?: unknown };
          if (msg.type === "result") {
            const turn = this.pending;
            this.pending = null;
            clearTimeout(turn.timer);
            this.turns += 1;
            if (msg.is_error) {
              turn.reject(new Error(String(msg.result ?? "Claude CLI stream error")));
            } else {
              turn.resolve({
                text: typeof msg.result === "string" ? msg.result : JSON.stringify(msg.result ?? ""),
                latencyMs: Date.now() - turn.startedAt,
              });
            }
          }
        } catch {
          // Ignore non-JSON diagnostic lines
        }
      }
    });
    child.on("error", (err) => {
      if (this.child === child) this.reset("Claude worker spawn error: " + err.message);
    });
    child.on("close", (code) => {
      if (this.child === child) this.reset("Claude worker exited (" + String(code) + ")");
    });
  }

  public send(binary: string, model: string, effort: ClaudeEffortLevel, systemPrompt: string, userMessage: string, timeoutMs = 25_000): Promise<{ text: string; latencyMs: number }> {
    const run = (): Promise<{ text: string; latencyMs: number }> =>
      new Promise((resolve, reject) => {
        try {
          this.ensureStarted(binary, model, effort, systemPrompt);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        if (!this.child?.stdin) {
          reject(new Error("Claude worker stdin unavailable"));
          return;
        }
        const startedAt = Date.now();
        const timer = setTimeout(() => {
          this.reset("Claude action worker timed out");
        }, timeoutMs);
        this.pending = { resolve, reject, startedAt, timer };
        const payload = JSON.stringify({
          type: "user",
          message: { role: "user", content: userMessage },
        }) + "\n";
        this.child.stdin.write(payload, "utf8");
      });
    const next = this.chain.then(run, run);
    this.chain = next.then(() => undefined, () => undefined);
    return next;
  }
}

function runOneShotClaude(
  binary: string,
  model: string,
  fullPrompt: string,
  timeoutMs: number,
  effort: ClaudeEffortLevel = DEFAULT_CLAUDE_EFFORT
): Promise<{ text: string; latencyMs: number }> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const args = [
      "-p",
      "--output-format", "json",
      "--tools", "",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--strict-mcp-config",
      "--model", model,
      "--effort", effort,
    ];
    const child = spawn(binary, args, {
      env: buildClaudeEnv(),
      shell: process.platform === "win32" && binary === "claude",
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (err: Error | null, value?: { text: string; latencyMs: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      done(new Error("Claude CLI timed out after " + Math.round(timeoutMs / 1000) + "s"));
    }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    child.on("error", (err) => done(new Error("Failed to spawn Claude CLI: " + err.message)));
    child.on("close", (code) => {
      const latencyMs = Date.now() - startedAt;
      let resultText = stdout;
      try {
        const envelope = JSON.parse(stdout) as { result?: unknown; is_error?: boolean };
        if (envelope.is_error) {
          done(new Error(String(envelope.result ?? "Claude CLI error")));
          return;
        }
        if (typeof envelope.result === "string") resultText = envelope.result;
      } catch {
        // Fallback to raw stdout
      }
      if (code !== 0) {
        done(new Error(stderr.trim() || resultText.trim() || "Claude CLI exited with code " + String(code)));
        return;
      }
      done(null, { text: resultText, latencyMs });
    });
    child.stdin?.write(fullPrompt, "utf8");
    child.stdin?.end();
  });
}

/**
 * Local Claude Code CLI bridge (/api/claude/*) so users with a Claude Pro/Max
 * subscription can generate live Strudel music + Three.js worlds with zero API key billing.
 * Uses a persistent Sonnet (medium effort) stream-json worker for action calls, and Sonnet (medium effort) for full-code fallback.
 */
function claudeCliBridgePlugin(): Plugin {
  const actionWorker = new PersistentClaudeWorker();
  return {
    name: "disco-claude-cli-bridge",
    configureServer(server) {
      server.httpServer?.on("close", () => actionWorker.dispose());
      process.once("exit", () => actionWorker.dispose());

      server.middlewares.use("/api/claude/health", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkClaudeOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/json");
        const binary = resolveClaudeBinary();
        res.writeHead(200);
        res.end(
          JSON.stringify({
            ok: Boolean(binary),
            available: Boolean(binary),
            binary: binary ? basename(binary) : null,
            persistentActionWorker: true,
            defaultModel: resolveClaudeConfig().model,
            defaultEffort: resolveClaudeConfig().effort,
          })
        );
      });

      server.middlewares.use("/api/claude/prompt", (req: IncomingMessage, res: ServerResponse) => {
        if (!checkClaudeOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        req.on("data", (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total <= 256 * 1024) chunks.push(buf);
        });
        req.on("end", async () => {
          if (total > 256 * 1024) {
            res.writeHead(413, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
            return;
          }

          let body: { prompt?: string; state?: unknown; systemPrompt?: string; model?: string; effort?: string; mode?: "action" | "full" };
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Invalid JSON body" }));
            return;
          }

          const userPrompt = String(body.prompt ?? "").trim();
          if (!userPrompt) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Empty prompt" }));
            return;
          }

          const binary = resolveClaudeBinary();
          if (!binary) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Claude CLI not found on PATH" }));
            return;
          }

          const mode = body.mode === "action" ? "action" : "full";
          const { model, effort } = resolveClaudeConfig({ model: body.model, effort: body.effort });

          try {
            if (mode === "action") {
              const sysPrompt = String(body.systemPrompt ?? 'Return ONLY valid JSON: {"actions":[],"summary":""}');
              const userMsg = "STATE: " + JSON.stringify(body.state ?? {}) + "\nUSER: " + userPrompt;
              let out: { text: string; latencyMs: number };
              try {
                out = await actionWorker.send(binary, model, effort, sysPrompt, userMsg, 25_000);
              } catch {
                out = await runOneShotClaude(binary, model, sysPrompt + "\n\n" + userMsg, 25_000, effort);
              }
              const parsed = extractJsonObject(out.text);
              if (!parsed || !Array.isArray(parsed.actions)) {
                res.writeHead(502, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: false, error: "Claude action response missing actions array", raw: out.text.slice(0, 400) }));
                return;
              }
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: true, response: parsed, latencyMs: out.latencyMs, model, effort, mode }));
              return;
            }

            const fullPrompt = [
              body.systemPrompt ?? "",
              "",
              "IMPORTANT: Return ONLY a single valid JSON object (no markdown fences, no commentary before or after).",
              "",
              "CURRENT_SESSION_STATE_JSON:\n" + JSON.stringify(body.state ?? {}),
              "",
              "USER_REQUEST: " + userPrompt,
            ].join("\n");
            const out = await runOneShotClaude(binary, model, fullPrompt, 90_000, effort);
            const parsed = extractJsonObject(out.text);
            if (!parsed || typeof parsed.strudelCode !== "string") {
              res.writeHead(502, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "Claude CLI did not return valid live-code JSON", raw: out.text.slice(0, 600) }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, response: parsed, latencyMs: out.latencyMs, model, mode }));
          } catch (err) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

function classifyAgyOutput(stdout: string, stderr: string): "not_signed_in" | "quota" | "bad_output" {
  const combined = stdout + "\n" + stderr;
  if (
    /not (signed|logged) in|please (sign|log) in|authentication (required|failed)|token (expired|invalid)|(invalid|missing|no|expired) credentials|credentials (expired|invalid|missing)|login required/i.test(
      combined
    )
  )
    return "not_signed_in";
  if (
    /quota|weekly limit|limit (exceeded|reached)|rate.?limit|too many requests|usage limit/i.test(
      combined
    )
  )
    return "quota";
  return "bad_output";
}

function parseAgyQuotaServer(output: string): number | undefined {
  const m1 = /weekly\s+limit\s+remaining\s+(\d{1,3})%/i.exec(output);
  if (m1) return Number(m1[1]);
  const m2 = /remaining[:\s]+(\d{1,3})%/i.exec(output);
  if (m2) return Number(m2[1]);
  return undefined;
}

function parseGeminiWeeklyRemaining(output: string): number | undefined {
  for (const line of output.split(/\r?\n/)) {
    if (/gemini/i.test(line) && /weekly/i.test(line)) {
      const m = /(\d{1,3})%/.exec(line);
      if (m) return Number(m[1]);
    }
  }
  return undefined;
}

/**
 * Local bridge to David's Antigravity (agy) CLI, authenticated via his OAuth plan quota.
 * NEVER sets or reads GEMINI_API_KEY / GOOGLE_API_KEY / GOOGLE_GENAI_API_KEY.
 * Runs agy in a temp directory outside the project so it cannot edit the repo.
 */
function antigravityBridgePlugin(): Plugin {
  let cachedQuotaPct: number | undefined;
  let cachedQuotaFetchMs = 0;
  let quotaFetchInFlight = false;

  function getAgyTempDir(): string {
    const dir = resolve(tmpdir(), "disco-agy");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  function buildFilteredEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Hard rule: never leak API key env vars to the agy process
    delete env.GEMINI_API_KEY;
    delete env.GOOGLE_API_KEY;
    delete env.GOOGLE_GENAI_API_KEY;
    delete env.GOOGLE_APPLICATION_CREDENTIALS;
    delete env.VERTEX_API_KEY;
    delete env.GOOGLE_CLOUD_PROJECT;
    return env;
  }

  function maybeRefreshQuota(binary: string): void {
    if (quotaFetchInFlight || Date.now() - cachedQuotaFetchMs < 60_000) return;
    quotaFetchInFlight = true;
    cachedQuotaFetchMs = Date.now();
    const child = spawn(binary, ["usage"], {
      cwd: getAgyTempDir(),
      env: buildFilteredEnv(),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdin?.end();
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      quotaFetchInFlight = false;
    }, 10_000);
    child.on("close", () => {
      clearTimeout(timer);
      quotaFetchInFlight = false;
      const q = parseGeminiWeeklyRemaining(stdout + "\n" + stderr);
      if (q !== undefined) cachedQuotaPct = q;
    });
    child.on("error", () => {
      clearTimeout(timer);
      quotaFetchInFlight = false;
    });
  }

  function runAgy(
    binary: string,
    promptText: string,
    timeoutMs: number
  ): Promise<{ text: string; stderr: string; latencyMs: number }> {
    return new Promise((resolve2, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const startedAt = Date.now();
      const printTimeoutSec = Math.max(10, Math.floor(timeoutMs / 1000) - 5);

      const done = (
        err: Error | null,
        value?: { text: string; stderr: string; latencyMs: number }
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (err) reject(err);
        else resolve2(value!);
      };

      const hardTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        done(Object.assign(new Error("Antigravity timed out"), { code: "timeout" }));
      }, timeoutMs);

      const child = spawn(
        binary,
        [
          "-p", promptText,
          "--model", "gemini-helium-medium",
          "--output-format", "text",
          "--disable-slash-commands",
          "--no-server",
          "--print-timeout", String(printTimeoutSec) + "s",
        ],
        {
          cwd: getAgyTempDir(),
          env: buildFilteredEnv(),
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        }
      );
      child.stdin?.end();

      child.stdout?.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      child.stderr?.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      child.on("error", (err) =>
        done(new Error("Failed to spawn agy: " + err.message))
      );
      child.on("close", (code) => {
        if (code !== 0) {
          const classification = classifyAgyOutput(stdout, stderr);
          const detail = (stderr || stdout).trim().slice(0, 200);
          done(
            Object.assign(
              new Error(
                classification === "not_signed_in"
                  ? "Antigravity: not signed in — run `agy` and log in first"
                  : classification === "quota"
                  ? "Antigravity quota exhausted for this week"
                  : `Antigravity exited with code ${String(code)}: ${detail}`
              ),
              { code: classification }
            )
          );
          return;
        }
        done(null, { text: stdout, stderr, latencyMs: Date.now() - startedAt });
      });
    });
  }

  return {
    name: "disco-antigravity-bridge",
    configureServer(server) {
      server.middlewares.use(
        "/api/antigravity/health",
        (req: IncomingMessage, res: ServerResponse) => {
          if (!checkClaudeOrigin(req, res)) return;
          res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
          if (req.method === "OPTIONS") {
            res.writeHead(204);
            res.end();
            return;
          }
          res.setHeader("Content-Type", "application/json");

          let binary = resolveAgyBinary();
          let available = Boolean(binary);

          if (!binary) {
            // Try PATH
            const r = spawnSync("agy", ["--version"], {
              timeout: 2000,
              windowsHide: true,
              encoding: "utf8",
            });
            if (!r.error) {
              binary = "agy";
              available = true;
            }
          }

          if (available && binary) maybeRefreshQuota(binary);

          res.writeHead(200);
          res.end(
            JSON.stringify({
              ok: true,
              available,
              binary: binary ? basename(binary) : null,
              quotaPct: cachedQuotaPct,
            })
          );
        }
      );

      server.middlewares.use(
        "/api/antigravity/prompt",
        (req: IncomingMessage, res: ServerResponse) => {
          if (!checkClaudeOrigin(req, res)) return;
          res.setHeader("Access-Control-Allow-Headers", "Content-Type");
          res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
          if (req.method === "OPTIONS") {
            res.writeHead(204);
            res.end();
            return;
          }
          if (req.method !== "POST") {
            res.writeHead(405, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;
          req.on("data", (chunk: Buffer) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total <= 256 * 1024) chunks.push(buf);
          });
          req.on("end", async () => {
            if (total > 256 * 1024) {
              res.writeHead(413, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
              return;
            }

            let body: {
              prompt?: string;
              state?: unknown;
              systemPrompt?: string;
              mode?: "action" | "full";
            };
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            } catch {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "Invalid JSON body" }));
              return;
            }

            const userPrompt = String(body.prompt ?? "").trim();
            if (!userPrompt) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "Empty prompt" }));
              return;
            }

            let binary = resolveAgyBinary();
            if (!binary) {
              const r = spawnSync("agy", ["--version"], {
                timeout: 2000,
                windowsHide: true,
                encoding: "utf8",
              });
              if (!r.error) binary = "agy";
            }
            if (!binary) {
              res.writeHead(503, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  ok: false,
                  error: "Antigravity CLI (agy) not found — install from antigravity.sh",
                  errorCode: "not_installed",
                })
              );
              return;
            }

            const mode = body.mode === "action" ? "action" : "full";

            // Build the full prompt text: system prompt prepended, same contract as Claude bridge
            let fullPromptText: string;
            if (mode === "action") {
              const sysPrompt = String(
                body.systemPrompt ?? 'Return ONLY valid JSON: {"actions":[],"summary":""}'
              );
              fullPromptText =
                sysPrompt +
                "\n\nSTATE: " +
                JSON.stringify(body.state ?? {}) +
                "\nUSER: " +
                userPrompt;
            } else {
              fullPromptText = [
                body.systemPrompt ?? "",
                "",
                "IMPORTANT: Return ONLY a single valid JSON object (no markdown fences, no commentary before or after).",
                "",
                "CURRENT_SESSION_STATE_JSON:\n" + JSON.stringify(body.state ?? {}),
                "",
                "USER_REQUEST: " + userPrompt,
              ].join("\n");
            }

            const timeoutMs = mode === "action" ? 30_000 : 95_000;

            try {
              const out = await runAgy(binary, fullPromptText, timeoutMs);

              // Cache quota from this run's output
              const quota = parseAgyQuotaServer(out.text + "\n" + out.stderr);
              if (quota !== undefined) cachedQuotaPct = quota;

              const parsed = extractJsonObject(out.text);

              if (mode === "action") {
                if (!parsed || !Array.isArray(parsed.actions)) {
                  res.writeHead(502, { "Content-Type": "application/json" });
                  res.end(
                    JSON.stringify({
                      ok: false,
                      error: "Antigravity action response missing actions array",
                      errorCode: "bad_output",
                      raw: out.text.slice(0, 400),
                    })
                  );
                  return;
                }
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                  JSON.stringify({
                    ok: true,
                    response: parsed,
                    latencyMs: out.latencyMs,
                    model: "gemini-helium-medium",
                    mode,
                    quotaPct: cachedQuotaPct,
                  })
                );
                return;
              }

              if (!parsed || typeof parsed.strudelCode !== "string") {
                res.writeHead(502, { "Content-Type": "application/json" });
                res.end(
                  JSON.stringify({
                    ok: false,
                    error: "Antigravity did not return valid live-code JSON",
                    errorCode: "bad_output",
                    raw: out.text.slice(0, 600),
                  })
                );
                return;
              }
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  ok: true,
                  response: parsed,
                  latencyMs: out.latencyMs,
                  model: "gemini-helium-medium",
                  mode,
                  quotaPct: cachedQuotaPct,
                })
              );
            } catch (err) {
              const isTimeout = (err as { code?: string }).code === "timeout";
              const isAuth = (err as { code?: string }).code === "not_signed_in";
              const isQuota = (err as { code?: string }).code === "quota";
              const errorCode = isTimeout
                ? "timeout"
                : isAuth
                ? "not_signed_in"
                : isQuota
                ? "quota"
                : "bad_output";
              res.writeHead(502, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                  errorCode,
                })
              );
            }
          });
        }
      );
    },
  };
}

function findFreeLocalPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolvePort(port);
        else rejectPort(new Error("Could not allocate local port"));
      });
    });
  });
}

interface SingCacheEntry {
  wavBuf: Buffer;
  sampleToken: string;
  trackName: string;
  index: number;
  filename: string;
  manifestUrl: string;
  durationSec: number;
  bars: number;
  device: string;
  renderMs: number;
}

/**
 * Local SoulX-Singer singing-voice synthesis bridge (/api/sing/health, /api/sing).
 * Lazily spawns tools/singer/.venv/Scripts/python.exe tools/singer/server.py on 127.0.0.1
 * with all caches redirected inside tools/singer/.
 */
function singerBridgePlugin(): Plugin {
  let child: ReturnType<typeof spawn> | null = null;
  let serverPort: number | null = null;
  let serverDevice: string | null = null;
  let serverWarm = false;
  let restarting = false;
  let startPromise: Promise<{ port: number; health: SingerHealthSnapshot }> | null = null;
  let restartPromise: Promise<{ port: number; health: SingerHealthSnapshot }> | null = null;
  const abandonedPids = createAbandonedPidTracker();
  const wavCache = new Map<string, SingCacheEntry>();

  function getSingerPaths() {
    const projectRoot = process.cwd();
    const singerDir = resolve(projectRoot, "tools", "singer");
    return {
      singerDir,
      pythonExe: resolve(singerDir, ".venv", "Scripts", "python.exe"),
      serverPy: resolve(singerDir, "server.py"),
      modelPt: resolve(singerDir, "models", "model.pt"),
      soulxDir: resolve(singerDir, "SoulX-Singer"),
      hfHome: resolve(singerDir, ".cache", "hf"),
      torchHome: resolve(singerDir, ".cache", "torch"),
      nltkData: resolve(singerDir, "nltk_data"),
    };
  }

  function isInstalled(): boolean {
    const p = getSingerPaths();
    return existsSync(p.pythonExe) && existsSync(p.modelPt) && existsSync(p.serverPy);
  }

  function isPidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      return code === "EPERM";
    }
  }

  function killPidTreeSync(pid: number): void {
    if (!Number.isInteger(pid) || pid <= 0) return;
    if (process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
          timeout: 3000,
        });
      } catch {
        // ignore
      }
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  async function killPidTreeAsync(pid: number): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 0) return;
    if (process.platform === "win32") {
      await runChildProcess("taskkill", ["/PID", String(pid), "/T", "/F"], 4000).catch(() => null);
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  async function killChildTree(proc: ReturnType<typeof spawn> | null): Promise<void> {
    if (!proc) return;
    const pid = proc.pid;
    if (!pid) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      return;
    }

    const waitForExit =
      proc.exitCode !== null || proc.signalCode !== null
        ? Promise.resolve()
        : new Promise<void>((resolveWait) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              proc.off("close", finish);
              proc.off("exit", finish);
              resolveWait();
            };
            const timer = setTimeout(finish, 2500);
            proc.once("close", finish);
            proc.once("exit", finish);
          });

    await killPidTreeAsync(pid);
    await waitForExit;

    if (isPidAlive(pid)) {
      abandonedPids.add(pid);
      console.warn(
        `[singer] Process tree ${pid} did not exit promptly; tracking as abandoned PID and moving to a fresh port.`
      );
    } else {
      abandonedPids.remove(pid);
    }
  }

  async function retryKillAbandonedPids(): Promise<void> {
    const pids = abandonedPids.list();
    for (const pid of pids) {
      if (!isPidAlive(pid)) {
        abandonedPids.remove(pid);
        continue;
      }
      await killPidTreeAsync(pid);
      if (!isPidAlive(pid)) {
        abandonedPids.remove(pid);
      }
    }
  }

  function detachChild(expectedProc?: ReturnType<typeof spawn>): ReturnType<typeof spawn> | null {
    if (expectedProc && child !== expectedProc) {
      return null;
    }
    const old = child;
    child = null;
    serverPort = null;
    serverDevice = null;
    serverWarm = false;
    startPromise = null;
    return old;
  }

  function disposeChildSync(): void {
    const old = detachChild();
    if (old?.pid) {
      killPidTreeSync(old.pid);
    } else if (old) {
      try {
        old.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    for (const pid of abandonedPids.list()) {
      killPidTreeSync(pid);
      if (!isPidAlive(pid)) abandonedPids.remove(pid);
    }
  }

  async function killCurrentAndForget(reason: string): Promise<void> {
    console.warn(`[singer] Resetting singer process (${reason}).`);
    const old = detachChild();
    await killChildTree(old);
    if (abandonedPids.size() > 0) {
      void retryKillAbandonedPids();
    }
  }

  async function ensureServerRunning(
    maxRenderMs?: number
  ): Promise<{ port: number; health: SingerHealthSnapshot; restarted?: boolean }> {
    if (abandonedPids.size() > 0) {
      void retryKillAbandonedPids();
    }

    if (child && !child.killed && child.exitCode === null && serverPort !== null) {
      const currentPort = serverPort;
      try {
        const res = await fetch(`http://127.0.0.1:${currentPort}/health`, {
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          const health = (await res.json()) as SingerHealthSnapshot;
          const freezeThresholdMs =
            maxRenderMs ??
            computeRenderTimeoutMs({
              device: health.device ?? serverDevice,
              warm: true,
            });
          const evalResult = evaluateSingerHealth(health, freezeThresholdMs);
          if (evalResult.healthy) {
            if (typeof health.device === "string") serverDevice = health.device;
            serverWarm = Boolean(health.modelLoaded ?? true);
            return { port: currentPort, health };
          }
          console.warn(
            `[singer] /health reported ${evalResult.reason} (busy=${String(health.busy)}, renderingForMs=${String(health.renderingForMs)}); restarting singer.`
          );
          const fresh = await restartAndRespawn(evalResult.reason ?? "render_stuck");
          return { ...fresh, restarted: true };
        }
      } catch {
        // Health probe failed; kill tree & respawn below
      }
      await killCurrentAndForget("health_probe_failed");
    }

    if (startPromise) return startPromise;

    startPromise = (async () => {
      const p = getSingerPaths();
      if (!existsSync(p.pythonExe) || !existsSync(p.modelPt) || !existsSync(p.serverPy)) {
        throw Object.assign(
          new Error("Local singing engine not installed. Run tools/singer/setup.ps1 inside the project folder."),
          { notInstalled: true }
        );
      }

      const port = await findFreeLocalPort();
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PYTHONPATH: p.soulxDir,
        HF_HOME: p.hfHome,
        TORCH_HOME: p.torchHome,
        NLTK_DATA: p.nltkData,
        HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
      };

      let stderrTail = "";
      let exitedEarly: string | null = null;

      const proc = spawn(p.pythonExe, [p.serverPy, "--port", String(port)], {
        cwd: p.singerDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      child = proc;
      serverPort = port;
      serverDevice = null;
      serverWarm = false;

      proc.stderr?.on("data", (d: Buffer) => {
        stderrTail = (stderrTail + d.toString("utf8")).slice(-2000);
      });
      proc.on("error", (err) => {
        exitedEarly = `Failed to spawn singer server: ${err.message}`;
        if (child === proc) detachChild(proc);
      });
      proc.on("close", (code) => {
        exitedEarly = `Singer server exited with code ${String(code)}${stderrTail ? `: ${stderrTail.trim().slice(-300)}` : ""}`;
        if (child === proc) detachChild(proc);
      });

      const deadline = Date.now() + SINGER_STARTUP_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (exitedEarly) {
          throw new Error(exitedEarly);
        }
        try {
          const r = await fetch(`http://127.0.0.1:${port}/health`, {
            signal: AbortSignal.timeout(1500),
          });
          if (r.ok) {
            const health = (await r.json()) as SingerHealthSnapshot;
            if (child === proc) {
              if (typeof health.device === "string") serverDevice = health.device;
              serverWarm = Boolean(health.modelLoaded ?? true);
            }
            return { port, health };
          }
        } catch {
          // still loading model
        }
        await new Promise((r) => setTimeout(r, 400));
      }

      if (child === proc) {
        detachChild(proc);
      }
      await killChildTree(proc);
      throw new Error("Local singing engine timed out during startup");
    })();

    try {
      return await startPromise;
    } finally {
      startPromise = null;
    }
  }

  async function restartAndRespawn(
    reason: string
  ): Promise<{ port: number; health: SingerHealthSnapshot }> {
    if (restartPromise) return restartPromise;
    restarting = true;
    restartPromise = (async () => {
      await killCurrentAndForget(reason);
      return await ensureServerRunning();
    })();
    try {
      return await restartPromise;
    } finally {
      restarting = false;
      restartPromise = null;
    }
  }

  function saveSungWavAndUpdateManifest(wavBuf: Buffer): {
    index: number;
    filename: string;
    trackName: string;
    sampleToken: string;
    manifestUrl: string;
  } {
    const vocalsDir = resolve(process.cwd(), "public", "samples", "vocals");
    mkdirSync(vocalsDir, { recursive: true });

    const existingSungFiles = readdirSync(vocalsDir)
      .filter((f) => /^sung-\d+\.wav$/u.test(f))
      .sort((a, b) => {
        const na = Number(/\d+/u.exec(a)?.[0] ?? 0);
        const nb = Number(/\d+/u.exec(b)?.[0] ?? 0);
        return na - nb;
      });
    const maxNum = existingSungFiles.reduce((acc, f) => {
      const n = Number(/\d+/u.exec(f)?.[0] ?? 0);
      return Math.max(acc, n);
    }, 0);
    const nextNum = maxNum + 1;
    const trackName = `sung-${nextNum}`;
    const filename = `${trackName}.wav`;
    writeFileSync(resolve(vocalsDir, filename), wavBuf);

    const manifestPath = resolve(vocalsDir, "strudel.json");
    let manifest: Record<string, unknown> = { _base: "/samples/vocals/" };
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          manifest = { ...parsed };
        }
      } catch {
        // rebuild cleanly
      }
    }
    if (typeof manifest._base !== "string") {
      manifest._base = "/samples/vocals/";
    }

    const existingVocal = Array.isArray(manifest.vocal)
      ? manifest.vocal.filter((x): x is string => typeof x === "string")
      : readdirSync(vocalsDir)
          .filter((f) => /^take-\d+\.wav$/u.test(f))
          .sort((a, b) => Number(/\d+/u.exec(a)?.[0] ?? 0) - Number(/\d+/u.exec(b)?.[0] ?? 0));
    manifest.vocal = existingVocal;

    const sungList = Array.isArray(manifest.sung)
      ? manifest.sung.filter((x): x is string => typeof x === "string")
      : [...existingSungFiles];
    sungList.push(filename);
    manifest.sung = sungList;

    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const index = sungList.length - 1;
    return {
      index,
      filename,
      trackName,
      sampleToken: `sung:${index}`,
      manifestUrl: "/samples/vocals/strudel.json",
    };
  }

  return {
    name: "disco-singer-bridge",
    configureServer(server) {
      server.httpServer?.on("close", () => disposeChildSync());
      process.once("exit", () => disposeChildSync());

      server.middlewares.use("/api/sing/health", async (req: IncomingMessage, res: ServerResponse) => {
        if (!checkClaudeOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "GET") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
          return;
        }

        if (!isInstalled()) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              notInstalled: true,
              error: "Local singing engine not installed. Run tools/singer/setup.ps1 inside the project folder.",
            })
          );
          return;
        }

        if (restarting) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              installed: true,
              running: false,
              restarting: true,
              modelLoaded: false,
            })
          );
          return;
        }

        if (child && !child.killed && child.exitCode === null && serverPort !== null) {
          try {
            const upstream = await fetch(`http://127.0.0.1:${serverPort}/health`, {
              signal: AbortSignal.timeout(2500),
            });
            if (upstream.ok) {
              const data = (await upstream.json()) as SingerHealthSnapshot;
              const evalResult = evaluateSingerHealth(
                data,
                computeRenderTimeoutMs({
                  device: data.device ?? serverDevice,
                  warm: true,
                })
              );
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  ok: true,
                  running: true,
                  restarting: false,
                  frozen: evalResult.frozen,
                  ...data,
                })
              );
              return;
            }
          } catch {
            // fall through to report installed-not-started
          }
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            installed: true,
            running: false,
            restarting: false,
            modelLoaded: false,
          })
        );
      });

      server.middlewares.use("/api/sing", (req: IncomingMessage, res: ServerResponse) => {
        // Ignore subpaths like /api/sing/health handled above
        const reqPath = (req.url ?? "/").split("?")[0];
        if (reqPath !== "/" && reqPath !== "") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Not found" }));
          return;
        }

        if (!checkClaudeOrigin(req, res)) return;
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
          return;
        }

        if (!isInstalled()) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              notInstalled: true,
              error: "Local singing engine not installed. Run tools/singer/setup.ps1 inside the project folder.",
            })
          );
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        req.on("data", (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total <= 128 * 1024) chunks.push(buf);
        });
        req.on("end", async () => {
          if (total > 128 * 1024) {
            res.writeHead(413, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
            return;
          }

          let rawBody: unknown;
          try {
            rawBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Invalid JSON body" }));
            return;
          }

          const validated = validateSingRequest(rawBody);
          if (!validated.ok) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: validated.error }));
            return;
          }

          const { data } = validated;
          const cached = wavCache.get(data.cacheKey);
          if (cached) {
            const vocalsDir = resolve(process.cwd(), "public", "samples", "vocals");
            const wavPath = resolve(vocalsDir, cached.filename);
            if (!existsSync(wavPath)) {
              mkdirSync(vocalsDir, { recursive: true });
              writeFileSync(wavPath, cached.wavBuf);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: true,
                sampleToken: cached.sampleToken,
                trackName: cached.trackName,
                index: cached.index,
                filename: cached.filename,
                manifestUrl: cached.manifestUrl,
                durationSec: cached.durationSec,
                bars: cached.bars,
                device: cached.device,
                renderMs: 0,
                cached: true,
              })
            );
            return;
          }

          let restarted = false;

          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const initialTimeoutMs = computeRenderTimeoutMs({
                device: serverDevice,
                warm: serverWarm,
                bars: data.bars,
                syllableCount: data.syllables.length,
              });
              const running = await ensureServerRunning(initialTimeoutMs);
              const { port, health } = running;
              if (running.restarted) restarted = true;
              const renderTimeoutMs = computeRenderTimeoutMs({
                device: health.device ?? serverDevice,
                warm: Boolean(health.modelLoaded ?? true),
                bars: data.bars,
                syllableCount: data.syllables.length,
              });

              const upstream = await fetch(`http://127.0.0.1:${port}/synthesize`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  syllables: data.syllables,
                  voice: data.voice,
                  bpm: data.bpm,
                  bars: data.bars,
                  addReverb: data.addReverb,
                  style: data.style,
                }),
                signal: AbortSignal.timeout(renderTimeoutMs),
              });

              if (!upstream.ok) {
                const errText = await upstream.text().catch(() => "");
                let errMsg = `Singing engine failed (${upstream.status})`;
                try {
                  const parsedErr = JSON.parse(errText) as { error?: string };
                  if (parsedErr.error) errMsg = parsedErr.error;
                } catch {
                  if (errText) errMsg = errText.slice(0, 300);
                }
                const decision = classifySingFailure({
                  attempt,
                  status: upstream.status,
                  error: errMsg,
                });
                if (decision.shouldRestart) {
                  if (decision.shouldRetry) {
                    restarted = true;
                    await restartAndRespawn(`upstream_${upstream.status}`);
                    continue;
                  }
                  void killCurrentAndForget(`upstream_${upstream.status}_final`);
                  res.writeHead(502, { "Content-Type": "application/json" });
                  res.end(
                    JSON.stringify({
                      ok: false,
                      restarted: true,
                      code: "SINGER_RESTART_FAILED",
                      error: HUD_SINGER_RESTART_FAILED,
                    })
                  );
                  return;
                }
                res.writeHead(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502, {
                  "Content-Type": "application/json",
                });
                res.end(JSON.stringify({ ok: false, error: errMsg }));
                return;
              }

              const wavBuf = Buffer.from(await upstream.arrayBuffer());
              const renderMs = Number(upstream.headers.get("x-render-ms") ?? "0") || 0;
              const device = upstream.headers.get("x-device") ?? health.device ?? "cpu";
              serverDevice = device;
              serverWarm = true;
              const durationSec =
                Number(upstream.headers.get("x-duration-sec") ?? "0") ||
                (240 / data.bpm) * data.bars;

              const saved = saveSungWavAndUpdateManifest(wavBuf);
              const entry: SingCacheEntry = {
                wavBuf,
                sampleToken: saved.sampleToken,
                trackName: saved.trackName,
                index: saved.index,
                filename: saved.filename,
                manifestUrl: saved.manifestUrl,
                durationSec,
                bars: data.bars,
                device,
                renderMs,
              };
              wavCache.set(data.cacheKey, entry);

              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  ok: true,
                  sampleToken: entry.sampleToken,
                  trackName: entry.trackName,
                  index: entry.index,
                  filename: entry.filename,
                  manifestUrl: entry.manifestUrl,
                  durationSec: entry.durationSec,
                  bars: entry.bars,
                  device: entry.device,
                  renderMs: entry.renderMs,
                  cached: false,
                  ...(restarted ? { restarted: true } : {}),
                })
              );
              return;
            } catch (err) {
              const notInstalled = Boolean((err as { notInstalled?: boolean }).notInstalled);
              if (notInstalled) {
                res.writeHead(503, { "Content-Type": "application/json" });
                res.end(
                  JSON.stringify({
                    ok: false,
                    notInstalled: true,
                    error: err instanceof Error ? err.message : String(err),
                  })
                );
                return;
              }

              const decision = classifySingFailure({
                attempt,
                error: err,
              });
              if (decision.shouldRestart && decision.shouldRetry) {
                restarted = true;
                try {
                  await restartAndRespawn(decision.reason);
                  continue;
                } catch (restartErr) {
                  const restartNotInstalled = Boolean(
                    (restartErr as { notInstalled?: boolean }).notInstalled
                  );
                  res.writeHead(restartNotInstalled ? 503 : 502, {
                    "Content-Type": "application/json",
                  });
                  res.end(
                    JSON.stringify({
                      ok: false,
                      ...(restartNotInstalled ? { notInstalled: true } : { restarted: true, code: "SINGER_RESTART_FAILED" }),
                      error: restartNotInstalled
                        ? restartErr instanceof Error
                          ? restartErr.message
                          : String(restartErr)
                        : HUD_SINGER_RESTART_FAILED,
                    })
                  );
                  return;
                }
              }

              if (decision.shouldRestart) {
                void killCurrentAndForget(`${decision.reason}_final`);
                res.writeHead(502, { "Content-Type": "application/json" });
                res.end(
                  JSON.stringify({
                    ok: false,
                    restarted: true,
                    code: decision.reason === "timeout" ? "SINGER_TIMEOUT" : "SINGER_RESTART_FAILED",
                    error: HUD_SINGER_RESTART_FAILED,
                  })
                );
                return;
              }

              res.writeHead(502, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  ok: false,
                  ...(restarted ? { restarted: true } : {}),
                  error: restarted
                    ? HUD_SINGER_RESTART_FAILED
                    : err instanceof Error
                      ? err.message
                      : String(err),
                })
              );
              return;
            }
          }
        });
      });
    },
  };
}

const lanMode = isLanModeEnabled();

export default defineConfig({
  plugins: [
    tvSignalingPlugin(),
    yue2BridgePlugin(),
    claudeCliBridgePlugin(),
    antigravityBridgePlugin(),
    singerBridgePlugin(),
  ],
  server: {
    host: lanMode ? "0.0.0.0" : "127.0.0.1",
    port: 5173,
    strictPort: true,
    allowedHosts: ["localhost", "127.0.0.1", ".ts.net", ...extraAllowedHosts()],
    watch: {
      ignored: [
        "**/src/audio/fixtures/**",
        "**/public/samples/takes/**",
        "**/public/samples/lib/**",
        "**/.swarm/**",
      ],
    },
  },
  build: {
    target: "es2022",
  },
});
