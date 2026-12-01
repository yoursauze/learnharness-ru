export function tr(english: string, russian: string): string {
  const language = globalThis.document?.documentElement?.lang ?? "";
  return /^ru(?:-|$)/i.test(language) ? russian : english;
}
