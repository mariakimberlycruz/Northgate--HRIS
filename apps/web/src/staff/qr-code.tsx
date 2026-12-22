import qrcode from "qrcode-generator";

// Draws a QR code as inline SVG, entirely in the browser: the setup address (which carries the secret) is never sent to a QR web service,
// and no image source is needed, so the Content-Security-Policy stays as it is.
export function QrCode({ value, label }: { value: string; label: string }) {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  const size = n + quiet * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} width={200} height={200} shapeRendering="crispEdges" style={{ background: "#fff", border: "1px solid #d0d5dd", borderRadius: 8 }}>
      <path d={d} fill="#000" />
    </svg>
  );
}
