import { describe, expect, it } from "vitest";
import {
  detectSkillOverlaps,
  isValidSkillName,
  searchUpstreamRegistries,
} from "../src/core/installer.js";
import type { UnifiedSkill } from "../src/types.js";

function makeExisting(name: string, description: string, active = true): UnifiedSkill {
  return {
    name,
    description,
    owner: "npx-skills",
    source: { kind: "github", provider: "skill-lock", repo: "org/repo" },
    visibility: "auto",
    hasScripts: false,
    scriptFiles: [],
    lineCount: 40,
    activeAgents: active ? ["agents"] : [],
    stashedAgents: active ? [] : ["agents"],
    instances: [],
    defects: [],
  };
}

describe("restrained precision installer", () => {
  it("validates safe single-segment skill names and rejects path traversal", () => {
    expect(isValidSkillName("code-review")).toBe(true);
    expect(isValidSkillName("ui_ux.v2")).toBe(true);
    expect(isValidSkillName("../evil")).toBe(false);
    expect(isValidSkillName("a/b")).toBe(false);
    expect(isValidSkillName("")).toBe(false);
  });

  it("detects both exact-name collisions and semantic overlap with existing installed skills", () => {
    const existing = [
      makeExisting(
        "frontend-design",
        "Design polished frontend landing pages, UI typography, layout systems, and responsive web interfaces.",
        true
      ),
      makeExisting(
        "pptx",
        "Create and edit PowerPoint slides",
        false
      ),
    ];

    const exact = detectSkillOverlaps("pptx", "Create slides", "# pptx", existing);
    expect(exact[0]).toMatchObject({
      existingSkill: "pptx",
      kind: "exact-name",
      existingStatus: "stashed",
    });

    const semantic = detectSkillOverlaps(
      "web-ui-craft",
      "Design polished frontend landing pages, UI typography, layout systems, and modern web interfaces.",
      "# Web UI Craft",
      existing
    );
    expect(semantic.some((w) => w.existingSkill === "frontend-design" && w.kind === "semantic-overlap")).toBe(
      true
    );
  });

  it("merges skills.sh and SkillHub search results and tags alreadyInstalled skills", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("skills.sh/api/search")) {
        return new Response(
          JSON.stringify({
            skills: [
              { source: "anthropics/skills", skillId: "pptx", name: "pptx", installs: 278000 },
              { source: "vercel-labs/agent-skills", skillId: "web-design-guidelines", name: "web-design-guidelines", installs: 95000 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            skills: [
              {
                slug: "pptx",
                name: "pptx",
                upstream_url: "https://github.com/anthropics/skills",
                description_zh: "官方 PPTX 幻灯片创建与编辑技能",
                stars: 12000,
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const res = await searchUpstreamRegistries("pptx", new Set(["pptx"]), { fetchFn: mockFetch });
    expect(res.items).toHaveLength(2);
    expect(res.items[0].skillId).toBe("pptx");
    expect(res.items[0].alreadyInstalled).toBe(true);
    expect(res.items[0].descriptionZh).toContain("幻灯片");
    expect(res.items[1].alreadyInstalled).toBe(false);
  });
});
