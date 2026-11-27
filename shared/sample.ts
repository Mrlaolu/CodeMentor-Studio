export function normalizeOutput(text: string) {
  return text.replace(/\r\n/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').trimEnd();
}
