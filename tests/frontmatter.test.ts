import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../src/core/frontmatter.js";

describe("parseFrontmatter", () => {
  it("parses multiline description, github url, and nested metadata version", () => {
    const md = `---
name: web-access
github: https://github.com/eze-is/web-access
description:
  First line of description.
  Second line of description.
metadata:
  author: test
  version: "2.4.1"
---
# Body
`;
    const { frontmatter, body } = parseFrontmatter(md);
    expect(frontmatter.name).toBe("web-access");
    expect(frontmatter.github).toBe("https://github.com/eze-is/web-access");
    expect(frontmatter.description).toBe("First line of description. Second line of description.");
    expect(frontmatter.version).toBe("2.4.1");
    expect(frontmatter.disableModelInvocation).toBe(false);
    expect(body.trim()).toBe("# Body");
  });

  it("detects disable-model-invocation: true for slash-only skills", () => {
    const md = `---
name: handoff
description: Compact conversation into handoff doc.
disable-model-invocation: true
---
Body
`;
    const { frontmatter } = parseFrontmatter(md);
    expect(frontmatter.disableModelInvocation).toBe(true);
  });
});
