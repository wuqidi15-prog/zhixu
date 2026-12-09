self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "知序", body: event.data?.text() ?? "任务提醒" };
  }
  if (payload.web_push === 8030) return;
  const showing = self.registration.showNotification(payload.title || "知序", {
      body: payload.body || "任务提醒",
      icon: "/icon-192.png?v=20261004-purple1",
      badge: "/icon-192.png?v=20261004-purple1",
      data: { url: payload.url || "/" },
      tag: payload.tag
    });
  const parsedBadgeCount = Number(payload.badgeCount);
  const badgeCount = Number.isFinite(parsedBadgeCount) && parsedBadgeCount >= 0
    ? Math.trunc(parsedBadgeCount)
    : 1;
  const badging = self.navigator && "setAppBadge" in self.navigator
    ? self.navigator.setAppBadge(badgeCount)
    : Promise.resolve();
  event.waitUntil(Promise.all([showing, badging]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => client.url.startsWith(self.location.origin));
      if (existing) {
        existing.navigate(target);
        return existing.focus();
      }
      return self.clients.openWindow(target);
    })
  );
});
