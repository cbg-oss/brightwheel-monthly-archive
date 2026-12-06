export const firstMonth = '2025-04';
export const firstDate = '2025-04-02';

export function pacificToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = type => parts.find(part => part.type === type).value;
  return [get('year'), get('month'), get('day')].join('-');
}

export function archiveRange(month, today = pacificToday()) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) ||
      month < firstMonth || month > today.slice(0, 7)) return null;
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const lastDate = month + '-' + lastDay;
  return {
    month,
    start: month === firstMonth ? firstDate : month + '-01',
    end: lastDate < today ? lastDate : today,
  };
}

export function dateInRange(date, range) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') && date >= range.start && date <= range.end;
}

export function intersectDateRanges(left, right) {
  const start = left.start > right.start ? left.start : right.start;
  const end = left.end < right.end ? left.end : right.end;
  return start <= end ? {start, end} : null;
}

export function displayRange(range) {
  const format = date => {
    const [year, month, day] = date.split('-');
    return month + '/' + day + '/' + year;
  };
  return format(range.start) + ' to ' + format(range.end);
}
