import type { FrontmatterData } from "../types.js";

function unquote(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseFrontmatter(markdown: string): { frontmatter: FrontmatterData; body: string } {
  const match = markdown.match(/^\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return {
      frontmatter: {
        disableModelInvocation: false,
        userInvocable: false,
        raw: {},
      },
      body: markdown,
    };
  }

  const rawBlock = match[1];
  const body = match[2];
  const raw: Record<string, string> = {};

  let currentKey: string | null = null;
  let currentLines: string[] = [];

  for (const line of rawBlock.split(/\r?\n/)) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (keyMatch) {
      if (currentKey !== null) {
        raw[currentKey] = unquote(currentLines.join(" ").trim());
      }
      currentKey = keyMatch[1].trim();
      const valuePart = keyMatch[2].trim();
      if (valuePart && !["|", ">", "|-", ">-"].includes(valuePart)) {
        currentLines = [valuePart];
      } else {
        currentLines = [];
      }
    } else if (currentKey !== null && (line.startsWith("  ") || line.startsWith("\t"))) {
      // Also capture nested metadata keys like version/author inside metadata:
      const nestedMatch = line.trim().match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
      if (currentKey === "metadata" && nestedMatch) {
        raw[`metadata.${nestedMatch[1]}`] = unquote(nestedMatch[2]);
      }
      currentLines.push(line.trim());
    }
  }
  if (currentKey !== null) {
    raw[currentKey] = unquote(currentLines.join(" ").trim());
  }

  const dmi = (raw["disable-model-invocation"] ?? "").toLowerCase() === "true";
  const ui = (raw["user-invocable"] ?? "").toLowerCase() === "true";

  return {
    frontmatter: {
      name: raw["name"],
      description: raw["description"],
      version: raw["version"] ?? raw["metadata.version"],
      github: raw["github"],
      source: raw["source"],
      repository: raw["repository"],
      disableModelInvocation: dmi,
      userInvocable: ui,
      raw,
    },
    body,
  };
}
