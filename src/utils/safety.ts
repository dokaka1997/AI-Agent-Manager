const SECRET_PATTERNS = [
  /([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API[_-]?KEY|PRIVATE[_-]?KEY)[A-Z0-9_]*\s*[:=]\s*)(["']?)[^\s"']+/gi,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /(sk-[A-Za-z0-9_-]{12,})/g
];

const DEFAULT_PROTECTED_FILES = [".env", ".env.*", "secrets/**", "application-prod.yml"];

export function defaultProtectedFiles(extra: string[] = []): string[] {
  return Array.from(new Set([...DEFAULT_PROTECTED_FILES, ...extra]));
}

export function redactSecrets(input: string): string {
  return SECRET_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, (_match, prefix = "") => `${prefix}[REDACTED]`),
    input
  );
}

export function isProtectedPath(filePath: string, protectedFiles: string[] = []): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const patterns = defaultProtectedFiles(protectedFiles);

  return patterns.some((pattern) => {
    const cleanPattern = pattern.replace(/\\/g, "/").replace(/^\/+/, "");
    if (cleanPattern === normalized) {
      return true;
    }
    if (cleanPattern.endsWith("/**")) {
      return normalized.startsWith(cleanPattern.slice(0, -3));
    }
    if (cleanPattern.startsWith("**/")) {
      const suffix = cleanPattern.slice(3);
      return normalized === suffix || normalized.endsWith(`/${suffix}`);
    }
    if (cleanPattern.includes("*")) {
      const regex = new RegExp(`^${escapeRegExp(cleanPattern).replace(/\\\*/g, "[^/]*")}$`);
      return regex.test(normalized);
    }
    return normalized.endsWith(`/${cleanPattern}`);
  });
}

export function sanitizeDiff(diff: string, protectedFiles: string[] = []): string {
  const lines = diff.split("\n");
  const sanitized: string[] = [];
  let hiddenFile = "";
  let hiding = false;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const nextFile = match?.[2] ?? "";
      hiding = Boolean(nextFile && isProtectedPath(nextFile, protectedFiles));
      hiddenFile = nextFile;
      sanitized.push(line);
      if (hiding) {
        sanitized.push(`[protected file diff hidden: ${hiddenFile}]`);
      }
      continue;
    }

    if (!hiding) {
      sanitized.push(redactSecrets(line));
    }
  }

  return sanitized.join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
