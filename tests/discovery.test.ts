import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeTextSimilarity,
  discoverSkillSource,
  extractLocalGithubClues,
  needsSourceBinding,
  rankAndClassifyCandidates,
} from "../src/core/discovery.js";
import type { DiscoveryCandidate, UnifiedSkill } from "../src/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeSkill(overrides: Partial<UnifiedSkill> = {}): UnifiedSkill {
  return {
    name: "pptx",
    description: "Create and edit PowerPoint presentations with python-pptx",
    owner: "untracked",
    source: { kind: "unknown", provider: "none" },
    visibility: "auto",
    hasScripts: false,
    scriptFiles: [],
    lineCount: 10,
    activeAgents: ["agents"],
    stashedAgents: [],
    instances: [],
    defects: [],
    ...overrides,
  };
}

describe("discovery module", () => {
  it("identifies which skills need source binding (including skills-manager without repo)", () => {
    expect(needsSourceBinding(makeSkill({ owner: "untracked" }))).toBe(true);
    expect(
      needsSourceBinding(
        makeSkill({
          owner: "skills-manager",
          source: { kind: "local", provider: "skills-manager-db" },
        })
      )
    ).toBe(true);
    expect(
      needsSourceBinding(
        makeSkill({
          owner: "npx-skills",
          source: { kind: "github", provider: "skill-lock", repo: "anthropics/skills" },
        })
      )
    ).toBe(false);
    expect(needsSourceBinding(makeSkill({ owner: "local-dev-repo" }))).toBe(false);
    expect(needsSourceBinding(makeSkill({ owner: "app-bundled" }))).toBe(false);
  });

  it("extracts valid GitHub clues from SKILL.md, README.md, and package.json while ignoring placeholders", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-clues-"));
    tempDirs.push(dir);

    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      [
        "---",
        "name: demo-skill",
        "---",
        "Docs at https://github.com/features/actions and https://github.com/owner/repo.",
        "Real source: https://github.com/op7418/humanizer-zh/tree/main/skills/humanizer-zh)",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ repository: { url: "https://github.com/acme/demo-skill.git" } }),
      "utf8"
    );

    const clues = extractLocalGithubClues(dir);
    expect(clues).toContain("op7418/humanizer-zh");
    expect(clues).toContain("acme/demo-skill");
    expect(clues).not.toContain("features/actions");
    expect(clues).not.toContain("owner/repo");
  });

  it("computes meaningful similarity for both English and Chinese SKILL.md texts", () => {
    const localZh =
      "---\nname: luban\ndescription: 鲁班（Luban）——Skill打磨工坊。验料、访行、过尺、慢刨、回炉。\n---\n# 鲁班 | Skill打磨工坊";
    const remoteSame =
      "---\nname: luban\ndescription: 鲁班（Luban）——Skill打磨工坊，五个动作：验料、访行、过尺、慢刨、回炉。\n---\n# 鲁班打磨工坊";
    const remoteOther =
      "---\nname: luban\ndescription: A completely unrelated game configuration table compiler for Unity.\n---";

    const simSame = computeTextSimilarity(localZh, remoteSame);
    const simOther = computeTextSimilarity(localZh, remoteOther);
    expect(simSame).toBeGreaterThan(0.5);
    expect(simOther).toBeLessThan(0.15);
  });

  it("marks unambiguous verified high-confidence match as matched, and competing verified repos as ambiguous", () => {
    const clearWinner: DiscoveryCandidate[] = [
      {
        repo: "anthropics/skills",
        url: "https://github.com/anthropics/skills",
        subpath: "skills/pptx",
        subpathVerified: true,
        skillId: "pptx",
        providers: ["skills-sh"],
        confidence: "low",
        score: 0,
        reasons: [],
        installs: 277000,
        contentSimilarity: 0.72,
      },
      {
        repo: "someone/pptx-fork",
        url: "https://github.com/someone/pptx-fork",
        subpath: "pptx",
        subpathVerified: true,
        skillId: "pptx",
        providers: ["skills-sh"],
        confidence: "low",
        score: 0,
        reasons: [],
        installs: 120,
        contentSimilarity: 0.15,
      },
    ];
    const clearRes = rankAndClassifyCandidates("pptx", clearWinner);
    expect(clearRes.status).toBe("matched");
    expect(clearRes.recommended?.repo).toBe("anthropics/skills");

    const tieContenders: DiscoveryCandidate[] = [
      {
        repo: "anthropics/skills",
        url: "https://github.com/anthropics/skills",
        subpath: "skills/skill-creator",
        subpathVerified: true,
        skillId: "skill-creator",
        providers: ["skills-sh"],
        confidence: "low",
        score: 0,
        reasons: [],
        installs: 50000,
        contentSimilarity: 0.42,
      },
      {
        repo: "openai/skills",
        url: "https://github.com/openai/skills",
        subpath: "skills/skill-creator",
        subpathVerified: true,
        skillId: "skill-creator",
        providers: ["skills-sh"],
        confidence: "low",
        score: 0,
        reasons: [],
        installs: 40000,
        contentSimilarity: 0.4,
      },
    ];
    const tieRes = rankAndClassifyCandidates("skill-creator", tieContenders);
    expect(tieRes.status).toBe("ambiguous");
    expect(tieRes.recommended).toBeUndefined();
    expect(tieRes.sorted).toHaveLength(2);

    // Canonical upstream with massive install dominance beats small cloned fork with similar SKILL.md
    const canonicalVsFork: DiscoveryCandidate[] = [
      {
        repo: "morluto/rea",
        url: "https://github.com/morluto/rea",
        subpath: ".agents/skills/reverse-engineer-anything",
        subpathVerified: true,
        skillId: "reverse-engineer-anything",
        providers: ["local-clue", "skills-sh"],
        confidence: "low",
        score: 0,
        reasons: [],
        installs: 25356,
        contentSimilarity: 0.61,
      },
      {
        repo: "forker/reverse-engineer-copy",
        url: "https://github.com/forker/reverse-engineer-copy",
        subpath: ".agents/skills/reverse-engineer-anything",
        subpathVerified: true,
        skillId: "reverse-engineer-anything",
        providers: ["skills-sh"],
        confidence: "low",
        score: 0,
        reasons: [],
        installs: 17,
        contentSimilarity: 0.64,
      },
    ];
    const forkRes = rankAndClassifyCandidates("reverse-engineer-anything", canonicalVsFork);
    expect(forkRes.status).toBe("matched");
    expect(forkRes.recommended?.repo).toBe("morluto/rea");
  });

  it("discovers candidates end-to-end with mocked providers and tolerates partial provider failure", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm-disc-"));
    tempDirs.push(dir);
    const skillMd =
      "---\nname: pptx\ndescription: Create and edit PowerPoint presentations safely with OOXML scripts\n---\n# PPTX Skill";
    fs.writeFileSync(path.join(dir, "SKILL.md"), skillMd, "utf8");

    const skill = makeSkill({
      name: "pptx",
      instances: [
        {
          name: "pptx",
          agent: "agents",
          path: dir,
          realPath: dir,
          status: "active",
          isLink: false,
          isBrokenLink: false,
          hasSkillMd: true,
          hasScripts: false,
          scriptFiles: [],
          lineCount: 4,
          contentHash: "abc",
          frontmatter: { disableModelInvocation: false, userInvocable: true, raw: {} },
          descriptionLength: 60,
          mtimeMs: Date.now(),
        },
      ],
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("skills.sh/api/search")) {
        return new Response(
          JSON.stringify({
            skills: [
              {
                source: "anthropics/skills",
                skillId: "pptx",
                name: "pptx",
                installs: 277776,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("api.skillhub.cn")) {
        throw new Error("network timeout");
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const res = await discoverSkillSource(skill, {
      fetchFn: mockFetch,
      verifyRepoFn: async (repo) => ({
        detection: {
          repo,
          matchedSubpath: "skills/pptx",
          reason: "exact-folder",
          candidates: ["skills/pptx", "skills/pdf"],
          commitSha: "deadbeef",
        },
        remoteSkillMd: skillMd,
      }),
    });

    expect(res.status).toBe("matched");
    expect(res.recommended?.repo).toBe("anthropics/skills");
    expect(res.recommended?.subpath).toBe("skills/pptx");
    expect(res.recommended?.contentSimilarity).toBe(1);
    expect(res.warnings.some((w) => w.includes("SkillHub"))).toBe(true);
  });
});
