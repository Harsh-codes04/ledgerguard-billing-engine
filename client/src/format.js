const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});

export function formatMoney(paise = 0) {
  return inrFormatter.format(Number(paise || 0) / 100);
}

export function parseRupeesToPaise(value) {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;

  const [rupeesText, paiseText = ""] = text.split(".");
  const paise = Number(rupeesText) * 100 + Number(paiseText.padEnd(2, "0"));
  return Number.isSafeInteger(paise) ? paise : null;
}

export function csvCell(value) {
  const text = String(value ?? "");
  const safeText = /^[\s]*[=+@\-]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

function triggerBlobDownload(blob, filename) {
  const downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = downloadUrl;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
}

export function downloadCsvFile({ filename, headings, rows }) {
  const csv = [headings, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const file = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  triggerBlobDownload(file, filename);
}

export function downloadJsonFile({ filename, data }) {
  const file = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  triggerBlobDownload(file, filename);
}
