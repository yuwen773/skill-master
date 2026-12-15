const SAFE_SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function isValidSkillName(name: string): boolean {
  return typeof name === "string" && SAFE_SKILL_NAME_RE.test(name.trim());
}

export function assertValidSkillName(name: string): string {
  if (typeof name !== "string" || name !== name.trim() || !isValidSkillName(name)) {
    throw new Error(`非法技能名称 "${String(name)}"（仅允许字母、数字、点、横杠与下划线，且不能包含路径分隔符）。`);
  }
  return name;
}
