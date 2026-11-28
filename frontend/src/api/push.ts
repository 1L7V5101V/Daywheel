import { http } from './client';
export const pushApi = {
 publicKey: () => http<{ configured: boolean; public_key: string | null }>('/push/vapid-public-key'),
 subscribe: (body: { endpoint: string; p256dh: string; auth: string }) => http<{ endpoint: string }>('/push/subscriptions', 'POST', body),
 unsubscribe: (endpoint: string) => http<void>('/push/subscriptions?endpoint=' + encodeURIComponent(endpoint), 'DELETE'),
};
export function vapidKeyBytes(key: string): Uint8Array {
 const base64 = key.replace(/-/g, '+').replace(/_/g, '/');
 return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0));
}
export function pushSupported(): boolean {
 return typeof window !== 'undefined' && window.isSecureContext === true && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
}
export async function currentPushSubscription(): Promise<PushSubscription | null> {
 if (!pushSupported()) return null;
 return (await navigator.serviceWorker.getRegistration('/sw.js'))?.pushManager.getSubscription() ?? null;
}
export async function enablePush(): Promise<PushSubscription | null> {
 if (!pushSupported()) return null;
 // Request permission directly from the user gesture, before network requests.
 if (await Notification.requestPermission() !== 'granted') throw new Error('尚未获得通知权限，可在浏览器网站设置中允许通知。');
 const key = await pushApi.publicKey();
 if (!key.configured || !key.public_key) return null;
 await navigator.serviceWorker.register('/sw.js');
 const registration = await navigator.serviceWorker.ready;
 const previous = await registration.pushManager.getSubscription();
 const subscription = previous ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(key.public_key) });
 const json = subscription.toJSON();
 try {
  if (!json.keys?.p256dh || !json.keys.auth) throw new Error('浏览器订阅缺少密钥，请重试。');
  await pushApi.subscribe({ endpoint: subscription.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth });
 } catch (error) { if (!previous) await subscription.unsubscribe().catch(() => false); throw error; }
 return subscription;
}
export async function disablePush(): Promise<void> {
 const subscription = await currentPushSubscription();
 if (!subscription) return;
 await pushApi.unsubscribe(subscription.endpoint);
 if (!await subscription.unsubscribe()) throw new Error('设备订阅未能移除，请重试取消。');
}


