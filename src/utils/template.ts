export function renderTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => {
    return variables[key] ?? "";
  });
}
