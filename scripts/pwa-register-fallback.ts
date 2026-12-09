type RegisterOptions = {
  immediate?: boolean;
  onRegisteredSW?: (serviceWorkerUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
  onRegisterError?: (error: unknown) => void;
};

export function registerSW(options: RegisterOptions = {}) {
  if (!("serviceWorker" in navigator)) {
    return async () => undefined;
  }

  const registrationPromise = navigator.serviceWorker.register("/sw.js").then((registration) => {
    options.onRegisteredSW?.("/sw.js", registration);
    return registration;
  }).catch((error) => {
    options.onRegisterError?.(error);
    return undefined;
  });

  return async () => {
    const registration = await registrationPromise;
    await registration?.update();
  };
}
