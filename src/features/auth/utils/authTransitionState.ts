const POST_CALLBACK_WELCOME_KEY = "roadsense.auth.welcomePending";

function readSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function markPostCallbackWelcomePending(): void {
  const storage = readSessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(POST_CALLBACK_WELCOME_KEY, "1");
  } catch {
    // Ignore storage quota / privacy mode failures cleanly.
  }
}

export function hasPostCallbackWelcomePending(): boolean {
  const storage = readSessionStorage();
  if (!storage) {
    return false;
  }
  try {
    return storage.getItem(POST_CALLBACK_WELCOME_KEY) === "1";
  } catch {
    return false;
  }
}

export function consumePostCallbackWelcomePending(): boolean {
  const storage = readSessionStorage();
  if (!storage) {
    return false;
  }
  try {
    const val = storage.getItem(POST_CALLBACK_WELCOME_KEY);
    if (val === "1") {
      storage.removeItem(POST_CALLBACK_WELCOME_KEY);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function clearPostCallbackWelcomePending(): void {
  const storage = readSessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(POST_CALLBACK_WELCOME_KEY);
  } catch {
    // Ignore storage failures.
  }
}
