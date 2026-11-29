/* Daywheel only handles push notifications; no offline cache is installed. */
self.addEventListener('push', event => {
 let data;
 try { data = event.data?.json(); } catch { return; }
 if (!data || typeof data.title !== 'string') return;
 event.waitUntil(self.registration.showNotification(data.title, {
  body: typeof data.body === 'string' ? data.body : '',
  tag: typeof data.reminder_id === 'string' && data.reminder_id ? data.reminder_id : undefined,
  data: { target_path: data.target_path },
 }));
});
self.addEventListener('notificationclick', event => {
 event.notification.close();
 const path = event.notification.data?.target_path;
 const url = new URL(typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : '/timewheel', self.location.origin);
 event.waitUntil((async () => {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) {
   if (new URL(client.url).origin === url.origin) {
    const navigated = await client.navigate(url.href);
    if (navigated) { await navigated.focus(); return; }
   }
  }
  await self.clients.openWindow(url.href);
 })());
});
