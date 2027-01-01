/** Asks for nothing and tells of no failure: without the worker the page works as before. */
export async function registerWorker(): Promise<ServiceWorkerRegistration | undefined> {
  // A browser has none at an address that is not secure.
  if (!('serviceWorker' in navigator)) return undefined;
  try {
    return await navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' });
  } catch {
    // The browser refuses workers, or the file did not come, as after the end of the login.
    return undefined;
  }
}
