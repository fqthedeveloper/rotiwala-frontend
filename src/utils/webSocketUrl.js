const normalizePath = (path) => {
  const value = String(path || "");
  return value.startsWith("/") ? value : `/${value}`;
};

const getConfiguredBase = () => {
  const configured = import.meta.env.VITE_WS_URL?.trim();
  if (configured) {
    if (/^wss?:\/\//i.test(configured)) {
      return configured.replace(/\/+$/, "");
    }
    if (/^https?:\/\//i.test(configured)) {
      return configured.replace(/^http/i, "ws").replace(/\/+$/, "");
    }
    return `${window.location.protocol === "https:" ? "wss" : "ws"}://${configured.replace(/^\/+/, "").replace(/\/+$/, "")}`;
  }

  const apiUrl = import.meta.env.VITE_API_URL?.trim();
  if (apiUrl) {
    try {
      const parsed = new URL(apiUrl, window.location.origin);
      const protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
      return `${protocol}//${parsed.host}`;
    } catch {
      // Fall through to the current browser host.
    }
  }

  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}`;
};

export const buildWebSocketUrl = (path) =>
  `${getConfiguredBase()}${normalizePath(path)}`;
