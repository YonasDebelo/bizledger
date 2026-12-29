import { ApiError } from "./client.js";

function buildQuery(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      query.set(key, String(value));
    }
  });
  const str = query.toString();
  return str ? `?${str}` : "";
}

function parseSafeFilename(contentDisposition, fallbackName) {
  if (typeof contentDisposition !== "string") return fallbackName;
  const match = contentDisposition.match(/filename="?([A-Za-z0-9._-]+)"?/);
  return match && match[1] ? match[1] : fallbackName;
}

async function downloadCsv(url, fallbackName) {
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
  });

  if (!response.ok) {
    const isJson = (response.headers.get("content-type") || "").includes("application/json");
    const data = isJson ? await response.json().catch(() => null) : null;
    const msg =
      data && typeof data.detail === "string"
        ? data.detail
        : `Export failed (${response.status})`;
    throw new ApiError(msg, response.status, data);
  }

  const filename = parseSafeFilename(response.headers.get("content-disposition"), fallbackName);
  const blob = await response.blob();

  if (typeof document !== "undefined" && typeof URL !== "undefined" && URL.createObjectURL) {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return { filename, size: blob.size };
}

export const exportsApi = {
  exportTransactionsCsv(params = {}) {
    return downloadCsv(
      `/api/exports/transactions.csv${buildQuery(params)}`,
      "bizledger-transactions.csv"
    );
  },

  exportCreditCsv(params = {}) {
    const view = params.view || "balances";
    return downloadCsv(
      `/api/exports/credit.csv${buildQuery(params)}`,
      `bizledger-credit-${view}.csv`
    );
  },
};
