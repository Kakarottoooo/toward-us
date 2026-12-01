// Match the source receipt produced by readonly-web.mjs, including archived replies.
const urlLine = /^(?:来源|Source|Fuente)：https?:\/\/\S+$/u;
const timeLine = /^(?:抓取时间|此前尝试|checked|previous attempt|consulta|intento anterior)：\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z · .+$/u;

export function splitWebSourceFooter(text: string) {
  const trimmed = text.trimEnd();
  const boundary = trimmed.lastIndexOf("\n\n");
  const offset = boundary < 0 ? 0 : boundary + 2;
  const receipt = trimmed.slice(offset);
  const lines = receipt.split("\n");
  if (lines.length % 2 || lines.some((line, index) => !(index % 2 ? timeLine : urlLine).test(line))) {
    return { body: text, receipt: "" };
  }
  return { body: trimmed.slice(0, offset).trimEnd(), receipt };
}
