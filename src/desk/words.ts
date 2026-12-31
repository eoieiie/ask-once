// Small wording helpers, so a time or a list of names reads the same in a panel, a trace and a report.
export const utc = (iso?: string) => (iso ?? '').slice(0, 16).replace('T', ' ');
// Times a person reads are in the desk's own time zone, with the zone named.
export const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' }).replace(',', ' at') : '');
const list = (word: 'and' | 'or') => (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs[xs.length - 1]}`);
export const and = list('and'), or = list('or');
export const sentence = (s: string) => s.replace(/([^.!?])$/, '$1.');
