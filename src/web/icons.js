// Drawn for Ask Once (no third-party art). Line icons use currentColor.
const svg = (size, body, vb = 24) => `<svg width="${size}" height="${size}" viewBox="0 0 ${vb} ${vb}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

// App mark: a question card with one answer picked.
export const logo = (size = 28, fill = '#2457d6', ink = '#fff') => `<svg width="${size}" height="${size}" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="8" fill="${fill}"/><path d="M8 10h12M8 14h7" stroke="${ink}" stroke-width="2.2" stroke-linecap="round"/><circle cx="19.5" cy="19" r="2.6" fill="${ink}"/></svg>`;

const AGENT = {
  // Release agent: a rocket leaving.
  'agent-build': '<path d="M12 3c3 2 4.5 5.5 4.5 9.5L15 16H9l-1.5-3.5C7.5 8.5 9 5 12 3z"/><circle cx="12" cy="10" r="1.6"/><path d="M9 16l-1.5 3.5M15 16l1.5 3.5M12 16v4.5"/>',
  // Store agent: a shop front with an awning.
  'agent-ops': '<path d="M4 9l1.5-4.5h13L20 9"/><path d="M4 9c0 1.4 1.1 2.5 2.7 2.5S9.3 10.4 9.3 9c0 1.4 1.2 2.5 2.7 2.5s2.7-1.1 2.7-2.5c0 1.4 1.1 2.5 2.6 2.5S20 10.4 20 9"/><path d="M5.5 11.5V20h13v-8.5"/><path d="M10 20v-4.5h4V20"/>',
  // Support agent: a headset.
  'agent-support': '<path d="M5 14v-2a7 7 0 0 1 14 0v2"/><rect x="3.5" y="13.5" width="3.5" height="5" rx="1.2"/><rect x="17" y="13.5" width="3.5" height="5" rx="1.2"/><path d="M18.5 18.5c0 1.6-1.7 2.5-4.5 2.5"/>',
  // Books agent: a ledger with ruled lines.
  'agent-finance': '<path d="M6 3.5h10.5A1.5 1.5 0 0 1 18 5v15.5H7.5A1.5 1.5 0 0 1 6 19V3.5z"/><path d="M6 17h12M9.5 7.5h5M9.5 10.5h5M9.5 13.5h3"/>',
};
// An agent from outside gets the prompt it is run from.
export const agentIcon = (id, size = 20) => svg(size, AGENT[id] ?? '<path d="M5.5 7.5L10 12l-4.5 4.5M12.5 17h6"/>');

const FEATURE = {
  inbox: '<path d="M4 13l2.2-7.2A1.5 1.5 0 0 1 7.6 4.7h8.8a1.5 1.5 0 0 1 1.4 1.1L20 13v5.5A1.5 1.5 0 0 1 18.5 20h-13A1.5 1.5 0 0 1 4 18.5V13z"/><path d="M4 13h4.5l1 2h5l1-2H20"/>',
  approve: '<path d="M12 3l7 3v5c0 4.4-3 8.3-7 10-4-1.7-7-5.6-7-10V6l7-3z"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6"/>',
  stop: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><path d="M12 14.2v2.2"/>',
  memory: '<path d="M7 4.5h10a1 1 0 0 1 1 1V20l-6-3.6L6 20V5.5a1 1 0 0 1 1-1z"/>',
  decided: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.3l2.4 2.4 4.8-5"/>',
  why: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 0 1 4.8.8c0 1.7-2.4 2-2.4 3.6"/><path d="M12 16.8v.2"/>',
  numbers: '<path d="M5 20V12M10 20V6M15 20v-5M20 20V9"/>',
  hand: '<path d="M4 12h11M11 8l4 4-4 4"/><path d="M19 5v14"/>',
  connect: '<path d="M9 3.5V8M15 3.5V8M6.5 8h11v3.2a5.5 5.5 0 0 1-11 0z"/><path d="M12 16.7v3.8"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
};
export const icon = (name, size = 20) => svg(size, FEATURE[name] ?? '');

// People get their initial, capitalised.
// Type sizes in tokens.css; an avatar letter takes the step nearest to 0.44 of its circle.
const FS_STEPS = [10, 12, 13, 14, 15, 17, 20, 24, 32];
const fsStep = (px) => FS_STEPS.reduce((a, b) => (Math.abs(b - px) < Math.abs(a - px) ? b : a));
export const avatar = (name, size = 28, bg = 'var(--gray-200)', fg = 'var(--gray-900)') => `<span style="width:${size}px;height:${size}px;border-radius:50%;background:${bg};color:${fg};display:inline-grid;place-items:center;font-weight:600;font-size:var(--fs-${fsStep(size * 0.44)});flex:none">${String(name).trim().charAt(0).toUpperCase()}</span>`;
