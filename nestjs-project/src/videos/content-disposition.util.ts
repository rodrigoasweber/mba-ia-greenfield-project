/**
 * Builds an `attachment` Content-Disposition (RFC 6266). The quoted `filename`
 * is an ASCII fallback (quotes, backslashes, control and non-ASCII characters
 * replaced by `_`); `filename*` carries the original name UTF-8 encoded (RFC 5987).
 */
export const attachmentDisposition = (fileName: string): string => {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
};
