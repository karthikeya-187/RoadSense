/**
 * Reads a key from localStorage without throwing in restricted browser environments.
 */
export function readStorageItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch (error) {
    console.warn(`Unable to read "${key}" from localStorage.`, error);
    return null;
  }
}

/**
 * Writes a key to localStorage without throwing in restricted browser environments.
 */
export function writeStorageItem(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Unable to persist "${key}" to localStorage.`, error);
  }
}
