/** Lazy, synthetic archive: arbitrary whole-page volume per local calendar day. */
export function createRateTimeline(dailyPages: number[], targetDay: number) {
  const prefix = [0];
  for (const pages of dailyPages) prefix.push(prefix[prefix.length - 1]! + pages);
  const totalPages = prefix[prefix.length - 1]!;
  const midnight = new Date('2026-12-12T00:00:00');
  const dayEnd = (day: number) => {
    const date = new Date(midnight);
    date.setDate(date.getDate() - day);
    return date;
  };
  const date = dayEnd(targetDay + 1);
  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return {
    dateFrom: dateKey,
    dateTo: dateKey,
    boundary: prefix[targetDay]! + 1,
    endExclusive: dayEnd(targetDay).getTime() / 1000,
    async fetchPage(page: number) {
      if (page > totalPages) return [];
      let low = 0;
      let high = dailyPages.length;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (prefix[middle]! < page) low = middle;
        else high = middle;
      }
      const end = dayEnd(low).getTime() / 1000;
      const start = dayEnd(low + 1).getTime() / 1000;
      const spacing = (end - start) / (dailyPages[low]! * 10);
      const offset = (page - prefix[low]! - 1) * 10;
      return Array.from({ length: 10 }, (_, index) => ({
        pid: (totalPages - page + 1) * 10 - index,
        timestamp: end - (offset + index + 0.5) * spacing,
      }));
    },
  };
}
