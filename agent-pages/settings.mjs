// The settings that each browser keeps for itself, one set for each address that the pages are opened on.

/** The theme the user chose, "light" or "dark", or null to follow the system. Each page reads it before its first paint. */
export const storedScheme = () => localStorage.getItem('scheme');

const showScheme = () => {
  document.documentElement.style.colorScheme = storedScheme() ?? '';
};

export function chooseScheme(scheme) {
  if (scheme) localStorage.setItem('scheme', scheme);
  else localStorage.removeItem('scheme');
  showScheme();
}

/** Keeps the page in the theme that another tab chooses, or that was chosen while the browser kept this page for Back. */
export function followScheme() {
  addEventListener('storage', showScheme);
  addEventListener('pageshow', showScheme);
}

/** "on" or "off", or why the user cannot turn notifications on here: "insecure", "unsupported" or "blocked". */
export function notificationState() {
  if (!isSecureContext) return 'insecure';
  if (!('Notification' in globalThis)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  // Without a stored choice, a permission given to the page is the choice.
  return Notification.permission === 'granted' && localStorage.getItem('notifications') !== 'off' ? 'on' : 'off';
}

/** Asks for the browser's permission where it is still open, so call it only from a click. */
export async function turnNotificationsOn() {
  if (await Notification.requestPermission() === 'granted') localStorage.setItem('notifications', 'on');
}

export const turnNotificationsOff = () => localStorage.setItem('notifications', 'off');
