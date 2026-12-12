export function guideLabelsBetween(start: Date, end: Date): string[] {
  const label = (date: Date) => {
    const year = date.getUTCFullYear();
    return date.getUTCMonth() === 11 && date.getUTCDate() >= 10 ? `${year}–${year + 1}` : `${year}`;
  };
  return [...new Set([label(start), label(end)])];
}

export async function fetchGuide(url: string): Promise<{ html: string; labels: string[] }> {
  const start = new Date();
  const response = await fetch(url);
  const html = await response.text();
  const end = new Date();
  if (!response.ok) throw new Error(`Unexpected response status: ${response.status}`);
  return { html, labels: guideLabelsBetween(start, end) };
}
