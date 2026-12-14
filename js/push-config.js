// Push notifications (daily reminders + group alerts) are sent by a small Cloudflare Worker.
// PUSH_URL is that Worker's address; leave it empty to hide push and offer calendar reminders only.
// VAPID_PUBLIC is the public half of the Worker's signing key (safe to publish).
export const PUSH_URL = 'https://lifeforge-push.lifeforge-app.workers.dev';
export const VAPID_PUBLIC = 'BHuwBwO_ikWI9r5aC3ZUIJ2lR7KxVq2XchL3c5Go040w3k80y8JpdO73Tptg9WCchzmXAW7fF2TtRizO_f9o2Ik';
