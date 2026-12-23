// Extract first http(s):// URL from a string. Handles 抖音/头条 share text.
const URL_RE = /https?:\/\/[^\s"'<>{}|\\^\x60，。、；：！？【】（）《》“”「」‘’]+/i;

export function extractUrl(text: string): string | null {
  if (!text) return null;
  const m = text.match(URL_RE);
  if (!m) return null;
  // Strip trailing punctuation that often clings to URLs in share text
  let url = m[0].replace(/[.,;:!?)\]]+$/, '');
  // Chinese slugs (e.g. an encyclopedia article) belong to the URL. These
  // platforms use ASCII post identifiers followed by sharing instructions.
  if (
    /^https?:\/\/(?:[\w-]+\.)*(?:xiaohongshu\.com|xhslink\.com|weixin\.qq\.com|douyin\.com|b23\.tv)\//i.test(
      url
    )
  ) {
    url = url.replace(/[\u3400-\u9fff].*$/u, '');
  }
  return url;
}

export function isPureUrl(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (!/^https?:\/\//i.test(t)) return false;
  return !/\s/.test(t);
}
