/** Keep paragraphs intact where possible, including the end of long stories. */
export function splitPassages(paragraphs: string[]): string[] {
  const passages: string[] = [];
  let remaining = 60_000;
  for (const paragraph of paragraphs) {
    let text = paragraph.trim().slice(0, remaining);
    remaining -= text.length;
    while (text) {
      if (text.length <= 640) {
        passages.push(text);
        break;
      }
      const start = text.slice(0, 640);
      const sentence = start.lastIndexOf(". ");
      const space = start.lastIndexOf(" ");
      const cut = sentence >= 320 ? sentence + 1 : space >= 320 ? space : 640;
      passages.push(text.slice(0, cut));
      text = text.slice(cut).trimStart();
    }
    if (!remaining) break;
  }
  return passages;
}
