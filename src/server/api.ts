import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentId, UpdateChannel, UserSourceBinding } from "../types.js";
import { previewSkillUpdate } from "../core/diff-preview.js";
import { discoverSkillsBatch, needsSourceBinding } from "../core/discovery.js";
import { fixSafeLintDefect } from "../core/doctor.js";
import { computeSkillContentHash } from "../core/hash.js";
import {
  installSkillFromGitHub,
  previewSkillInstall,
  searchUpstreamRegistries,
} from "../core/installer.js";
import type { RuntimePaths } from "../core/paths.js";
import { scanWorkspace } from "../core/scanner.js";
import { listSnapshots, rollbackSkillSnapshot } from "../core/snapshots.js";
import {
  bindUserSource,
  getUserBinding,
  parseGithubInput,
  restoreUserBinding,
  setSkillChannel,
  unbindUserSource,
} from "../core/sources.js";
import { stashSkill, unstashSkill } from "../core/stash.js";
import { readCachedTelemetry, refreshLocalTelemetry } from "../core/telemetry.js";
import { applySkillUpdate, checkUpdates, detectSkillSubpathInRepo } from "../core/updater.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, "web");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, code: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export async function startWebServer(
  paths: RuntimePaths,
  port = 4789
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const pathname = reqUrl.pathname;
      const method = req.method ?? "GET";

      // REST API
      if (pathname === "/api/scan" && method === "GET") {
        const report = scanWorkspace(paths);
        sendJson(res, 200, report);
        return;
      }

      if (pathname === "/api/skill-detail" && method === "GET") {
        const name = reqUrl.searchParams.get("name")?.trim() ?? "";
        const report = scanWorkspace(paths);
        const skill = report.skills.find((s) => s.name === name);
        if (!skill) {
          sendJson(res, 404, { ok: false, error: `找不到技能: ${name}` });
          return;
        }
        const primary = skill.instances.find((i) => i.realPath && i.hasSkillMd) ?? skill.instances[0];
        let markdown = "";
        if (primary?.realPath) {
          const mdPath = path.join(primary.realPath, "SKILL.md");
          if (fs.existsSync(mdPath)) {
            markdown = fs.readFileSync(mdPath, "utf8").slice(0, 12000);
          }
        }
        sendJson(res, 200, { ok: true, skill, markdown });
        return;
      }

      if ((pathname === "/api/stash" || pathname === "/api/disable") && method === "POST") {
        const body = await readJsonBody(req);
        const names = Array.isArray(body.names) ? (body.names as string[]) : [];
        const agents = Array.isArray(body.agents) ? (body.agents as AgentId[]) : undefined;
        const results = names.flatMap((n) => stashSkill(paths, n, agents, false));
        sendJson(res, 200, { ok: true, results, report: scanWorkspace(paths) });
        return;
      }

      if ((pathname === "/api/unstash" || pathname === "/api/enable") && method === "POST") {
        const body = await readJsonBody(req);
        const names = Array.isArray(body.names) ? (body.names as string[]) : [];
        const agents = Array.isArray(body.agents) ? (body.agents as AgentId[]) : undefined;
        const results = names.flatMap((n) => unstashSkill(paths, n, agents, false));
        sendJson(res, 200, { ok: true, results, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/detect-subpath" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const rawRepo = String(body.repo ?? "").trim();
        const parsed = parseGithubInput(rawRepo);
        if (!parsed.repo) {
          sendJson(res, 400, { ok: false, error: `无法识别 GitHub 仓库地址：${rawRepo}` });
          return;
        }
        if (parsed.subpath) {
          sendJson(res, 200, {
            ok: true,
            repo: parsed.repo,
            matchedSubpath: parsed.subpath,
            reason: "url-subpath",
            candidates: [parsed.subpath],
          });
          return;
        }
        const detected = await detectSkillSubpathInRepo(parsed.repo, name);
        sendJson(res, 200, { ok: true, ...detected });
        return;
      }

      if (pathname === "/api/discover" && method === "POST") {
        const body = await readJsonBody(req);
        const requestedNames = Array.isArray(body.names)
          ? (body.names as string[]).map((x) => String(x).trim()).filter(Boolean)
          : [];
        const report = scanWorkspace(paths);
        const targets =
          requestedNames.length > 0
            ? report.skills.filter((s) => requestedNames.includes(s.name))
            : report.skills.filter(needsSourceBinding);
        const results = await discoverSkillsBatch(targets, { concurrency: 3 });
        sendJson(res, 200, { ok: true, results });
        return;
      }

      if (pathname === "/api/bind-batch" && method === "POST") {
        const body = await readJsonBody(req);
        const rawItems = Array.isArray(body.items) ? body.items : [];
        const report = scanWorkspace(paths);
        const bound: Array<{ name: string; repo: string; subpath: string }> = [];
        const failed: Array<{ name: string; error: string }> = [];
        const previousBindings: Array<{ name: string; binding: UserSourceBinding | null }> = [];

        for (const item of rawItems) {
          const rec = item as Record<string, unknown>;
          const name = String(rec.name ?? "").trim();
          const rawRepo = String(rec.repo ?? "").trim();
          const branch = typeof rec.branch === "string" && rec.branch.trim() ? rec.branch.trim() : undefined;
          if (!name || !rawRepo) {
            failed.push({ name: name || "(unknown)", error: "缺少技能名或仓库地址" });
            continue;
          }
          const parsed = parseGithubInput(rawRepo);
          if (!parsed.repo) {
            failed.push({ name, error: `无法识别 GitHub 仓库地址：${rawRepo}` });
            continue;
          }
          let subpath = typeof rec.subpath === "string" ? rec.subpath.trim() : (parsed.subpath ?? "");
          if (rec.subpath === undefined && !parsed.subpath) {
            try {
              const detected = await detectSkillSubpathInRepo(parsed.repo, name, branch);
              if (detected.matchedSubpath !== null) {
                subpath = detected.matchedSubpath;
              } else {
                failed.push({
                  name,
                  error:
                    detected.reason === "ambiguous"
                      ? `仓库 ${parsed.repo} 含多个技能，请单独选择子目录`
                      : `未在 ${parsed.repo} 中检测到 SKILL.md`,
                });
                continue;
              }
            } catch (err) {
              failed.push({
                name,
                error: err instanceof Error ? err.message : String(err),
              });
              continue;
            }
          }

          const found = report.skills.find((s) => s.name === name);
          const realDir = found?.instances.find((i) => i.realPath)?.realPath;
          const baseHash = realDir ? computeSkillContentHash(realDir) : undefined;
          previousBindings.push({ name, binding: getUserBinding(paths, name) });
          const binding = bindUserSource(paths, name, parsed.repo, subpath, branch, baseHash);
          bound.push({ name, repo: binding.repo!, subpath: binding.subpath ?? "" });
        }

        sendJson(res, 200, { ok: true, bound, failed, previousBindings, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/bind" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const rawRepo = String(body.repo ?? "").trim();
        const manualSubpath = Boolean(body.manualSubpath);
        const branch = typeof body.branch === "string" ? body.branch : undefined;

        const parsed = parseGithubInput(rawRepo);
        if (!parsed.repo) {
          sendJson(res, 400, { ok: false, error: `无法识别 GitHub 仓库地址：${rawRepo}` });
          return;
        }

        let subpath = typeof body.subpath === "string" ? body.subpath.trim() : "";
        let detectReason = "manual";

        if (!manualSubpath && !subpath) {
          if (parsed.subpath) {
            subpath = parsed.subpath;
            detectReason = "url-subpath";
          } else {
            const detected = await detectSkillSubpathInRepo(parsed.repo, name, branch);
            if (detected.matchedSubpath !== null) {
              subpath = detected.matchedSubpath;
              detectReason = detected.reason;
            } else if (detected.reason === "ambiguous") {
              sendJson(res, 200, {
                ok: false,
                needsSelection: true,
                repo: parsed.repo,
                candidates: detected.candidates,
                error: `仓库 ${parsed.repo} 中包含多个 Skill，请直接点选对应的目录。`,
              });
              return;
            } else {
              sendJson(res, 400, {
                ok: false,
                error: `未在仓库 ${parsed.repo} 中找到任何 SKILL.md，请确认仓库地址是否正确（或展开高级选项手动填写）。`,
              });
              return;
            }
          }
        }

        const report = scanWorkspace(paths);
        const found = report.skills.find((s) => s.name === name);
        const realDir = found?.instances.find((i) => i.realPath)?.realPath;
        const baseHash = realDir ? computeSkillContentHash(realDir) : undefined;
        const previousBinding = getUserBinding(paths, name);
        const binding = bindUserSource(paths, name, parsed.repo, subpath, branch, baseHash);
        sendJson(res, 200, { ok: true, binding, previousBinding, detectReason, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/unbind" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const previousBinding = getUserBinding(paths, name);
        const ok = unbindUserSource(paths, name);
        sendJson(res, 200, { ok, previousBinding, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/restore-binding" && method === "POST") {
        const body = await readJsonBody(req);
        if (Array.isArray(body.items)) {
          let restoredCount = 0;
          const failed: Array<{ name: string; error: string }> = [];
          for (const raw of body.items) {
            const rec = raw as Record<string, unknown>;
            const name = String(rec?.name ?? "").trim();
            if (!name) {
              failed.push({ name: "(unknown)", error: "缺少技能名" });
              continue;
            }
            const binding = (rec.binding ?? null) as UserSourceBinding | null;
            try {
              restoreUserBinding(paths, name, binding);
              restoredCount++;
            } catch (err) {
              failed.push({ name, error: err instanceof Error ? err.message : String(err) });
            }
          }
          sendJson(res, 200, { ok: failed.length === 0, restoredCount, failed, report: scanWorkspace(paths) });
          return;
        }
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { ok: false, error: "缺少技能名" });
          return;
        }
        const binding = (body.binding ?? null) as UserSourceBinding | null;
        restoreUserBinding(paths, name, binding);
        sendJson(res, 200, { ok: true, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/set-channel" && method === "POST") {
        const body = await readJsonBody(req);
        const names = Array.isArray(body.names)
          ? (body.names as string[]).map((x) => String(x).trim()).filter(Boolean)
          : [String(body.name ?? "").trim()].filter(Boolean);
        const channel = body.channel === "main" ? "main" : "stable";
        for (const n of names) {
          setSkillChannel(paths, n, channel as UpdateChannel);
        }
        const report = scanWorkspace(paths);
        const updates = names.length > 0 ? await checkUpdates(report.skills, paths, names) : [];
        sendJson(res, 200, {
          ok: true,
          report,
          updateResults: updates,
          updateResult: updates[0] ?? null,
        });
        return;
      }

      if (pathname === "/api/check-updates" && method === "POST") {
        const body = await readJsonBody(req);
        const names = Array.isArray(body.names) ? (body.names as string[]) : undefined;
        const report = scanWorkspace(paths);
        const results = await checkUpdates(report.skills, paths, names);
        sendJson(res, 200, { ok: true, results });
        return;
      }

      if (pathname === "/api/update-preview" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const report = scanWorkspace(paths);
        const sk = report.skills.find((s) => s.name === name);
        if (!sk) {
          sendJson(res, 404, { ok: false, error: `找不到技能：${name}` });
          return;
        }
        const preview = await previewSkillUpdate(sk);
        sendJson(res, 200, { ok: true, preview });
        return;
      }

      if (pathname === "/api/snapshots" && method === "GET") {
        const skill = reqUrl.searchParams.get("skill")?.trim() || undefined;
        const snapshots = listSnapshots(paths, skill);
        sendJson(res, 200, { ok: true, snapshots });
        return;
      }

      if (pathname === "/api/telemetry" && method === "GET") {
        const cached = readCachedTelemetry(paths, 30);
        sendJson(res, 200, { ok: true, summary: cached });
        return;
      }

      if (pathname === "/api/telemetry" && method === "POST") {
        const body = await readJsonBody(req);
        const windowDays =
          typeof body.windowDays === "number" && body.windowDays > 0 ? Math.min(365, body.windowDays) : 30;
        const summary = await refreshLocalTelemetry(paths, { windowDays });
        sendJson(res, 200, { ok: true, summary, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/registry-search" && method === "POST") {
        const body = await readJsonBody(req);
        const query = String(body.query ?? "").trim();
        const report = scanWorkspace(paths);
        const installed = new Set(report.skills.map((s) => s.name.toLowerCase()));
        const result = await searchUpstreamRegistries(query, installed);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (pathname === "/api/install-preview" && method === "POST") {
        const body = await readJsonBody(req);
        const repo = String(body.repo ?? "").trim();
        const skillName = typeof body.skillName === "string" ? body.skillName.trim() : undefined;
        const subpath = typeof body.subpath === "string" ? body.subpath.trim() : undefined;
        const report = scanWorkspace(paths);
        const preview = await previewSkillInstall(repo, skillName, report.skills, subpath || undefined);
        sendJson(res, 200, { ok: true, preview });
        return;
      }

      if (pathname === "/api/install" && method === "POST") {
        const body = await readJsonBody(req);
        const repo = String(body.repo ?? "").trim();
        const skillName = String(body.skillName ?? "").trim();
        const subpath = typeof body.subpath === "string" ? body.subpath.trim() : undefined;
        const agents = Array.isArray(body.agents) ? (body.agents as AgentId[]) : undefined;
        const overwrite = Boolean(body.overwrite);
        const expectedCommitSha =
          typeof body.expectedCommitSha === "string" && body.expectedCommitSha.trim()
            ? body.expectedCommitSha.trim()
            : undefined;
        const result = await installSkillFromGitHub(paths, {
          repo,
          skillName,
          subpath,
          agents,
          overwrite,
          expectedCommitSha,
        });
        if (!result.installed) {
          sendJson(res, 400, { ok: false, error: result.message, result });
          return;
        }
        sendJson(res, 200, { ok: true, result, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/doctor-fix" && method === "POST") {
        const body = await readJsonBody(req);
        const report = scanWorkspace(paths);

        const resolveDefectDirs = (skillName: string, kind: "utf8-bom" | "skill-md-casing"): string[] => {
          const sk = report.skills.find((s) => s.name === skillName);
          if (!sk) return [];
          const affectedAgents = new Set(
            report.defects.filter((d) => d.skill === skillName && d.kind === kind).map((d) => d.agent)
          );
          const dirs = sk.instances
            .filter(
              (i) =>
                i.status === "active" &&
                Boolean(i.realPath) &&
                (affectedAgents.size === 0 || affectedAgents.has(i.agent))
            )
            .map((i) => i.realPath as string);
          return Array.from(new Set(dirs));
        };

        if (Array.isArray(body.items)) {
          const items = body.items as Array<{ name?: unknown; kind?: unknown }>;
          for (const item of items) {
            const name = String(item?.name ?? "").trim();
            const kind = item?.kind === "utf8-bom" || item?.kind === "skill-md-casing" ? item.kind : null;
            if (!name || !kind) {
              sendJson(res, 400, { ok: false, error: "批量修复参数格式无效（仅支持 utf8-bom 与 skill-md-casing）。" });
              return;
            }
          }

          let fixedCount = 0;
          let skippedCount = 0;
          const conflicts: string[] = [];
          const failed: Array<{ name: string; error: string }> = [];
          const details: string[] = [];

          for (const item of items) {
            const name = String(item.name).trim();
            const kind = item.kind as "utf8-bom" | "skill-md-casing";
            const dirs = resolveDefectDirs(name, kind);
            if (dirs.length === 0) {
              skippedCount++;
              continue;
            }
            try {
              const resFix = fixSafeLintDefect(dirs, kind);
              if (resFix.fixedCount > 0) {
                fixedCount += resFix.fixedCount;
                details.push(`${name}: ${resFix.message}`);
              } else {
                skippedCount++;
              }
              if (resFix.conflicts.length > 0) {
                conflicts.push(...resFix.conflicts);
              }
            } catch (err) {
              failed.push({ name, error: err instanceof Error ? err.message : String(err) });
            }
          }

          const parts: string[] = [];
          if (fixedCount > 0) parts.push(`已无损修复 ${fixedCount} 处问题`);
          if (conflicts.length > 0) parts.push(`${conflicts.length} 处因存在重名冲突已跳过`);
          if (failed.length > 0) parts.push(`${failed.length} 项修复失败`);
          const message = parts.length > 0 ? parts.join("，") : "没有需要修复的项目";

          sendJson(res, 200, {
            ok: true,
            fixedCount,
            skippedCount,
            conflicts,
            failed,
            message,
            details,
            report: scanWorkspace(paths),
          });
          return;
        }

        const name = String(body.name ?? "").trim();
        const kind = body.kind === "utf8-bom" || body.kind === "skill-md-casing" ? body.kind : null;
        if (!name || !kind) {
          sendJson(res, 400, { ok: false, error: "仅支持自动修复 utf8-bom 与 skill-md-casing。" });
          return;
        }
        const sk = report.skills.find((s) => s.name === name);
        if (!sk) {
          sendJson(res, 404, { ok: false, error: `找不到技能：${name}` });
          return;
        }
        const dirs = resolveDefectDirs(name, kind);
        const resFix = fixSafeLintDefect(dirs, kind);
        sendJson(res, 200, { ok: true, ...resFix, report: scanWorkspace(paths) });
        return;
      }

      if (pathname === "/api/rollback" && method === "POST") {
        const body = await readJsonBody(req);
        const snapshotId = String(body.snapshotId ?? "").trim();
        if (!snapshotId) {
          sendJson(res, 400, { ok: false, error: "缺少 snapshotId 参数" });
          return;
        }
        const reportBefore = scanWorkspace(paths);
        const targetSnap = listSnapshots(paths).find((s) => s.id === snapshotId);
        const currentSkill = targetSnap
          ? reportBefore.skills.find((s) => s.name === targetSnap.skill)
          : undefined;
        const result = rollbackSkillSnapshot(paths, snapshotId, currentSkill);
        if (!result.restored) {
          sendJson(res, 400, { ok: false, error: result.message, result });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          result,
          snapshots: listSnapshots(paths),
          report: scanWorkspace(paths),
        });
        return;
      }

      if (pathname === "/api/update" && method === "POST") {
        const body = await readJsonBody(req);
        const names = Array.isArray(body.names) ? (body.names as string[]) : [];
        const force = Boolean(body.force);
        const report = scanWorkspace(paths);
        const results = [];
        for (const name of names) {
          const sk = report.skills.find((s) => s.name === name);
          if (!sk) continue;
          results.push(await applySkillUpdate(sk, paths, { force }));
        }
        sendJson(res, 200, { ok: true, results, report: scanWorkspace(paths) });
        return;
      }

      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, {
          ok: false,
          error: `后端未找到接口 ${pathname}（如刚更新过代码，请先按 Ctrl+C 重启 sm ui）`,
        });
        return;
      }

      // Static web workbench assets
      const fileRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const safePath = path.resolve(WEB_DIR, fileRel);
      if (!safePath.startsWith(WEB_DIR) || !fs.existsSync(safePath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const ext = path.extname(safePath);
      res.writeHead(200, {
        "Content-Type": MIME[ext] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(fs.readFileSync(safePath));
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return { server, url: `http://127.0.0.1:${actualPort}` };
}
