self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const url = typeof data.url === 'string' && data.url.startsWith('/admin/withdrawals')
    ? data.url
    : '/admin/withdrawals';
  event.waitUntil(self.registration.showNotification(data.title || 'Sovereign Admin', {
    body: data.body || 'A withdrawal request is waiting for review.',
    icon: '/admin/admin-icon.svg',
    badge: '/admin/admin-icon.svg',
    data: { url },
    vibrate: [200, 100, 200],
    actions: [{ action: 'open_review', title: 'Review request' }]
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = event.notification.data?.url;
  const target = typeof path === 'string' && path.startsWith('/admin/withdrawals')
    ? new URL(path, self.location.origin).href
    : new URL('/admin/withdrawals', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin + '/admin/withdrawals')) {
        await client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});
