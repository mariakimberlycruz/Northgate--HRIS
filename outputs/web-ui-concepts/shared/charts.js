// Tiny SVG chart helpers (map 1:1 to react-native-svg in the real app).
window.CH = {
  line(vals, w, h, stroke, fill, sw = 2, dots = false) {
    const mn = Math.min(...vals), mx = Math.max(...vals), pad = 4;
    const pts = vals.map((v, i) => [pad + (i * (w - pad * 2)) / (vals.length - 1), h - pad - ((v - mn) / (mx - mn || 1)) * (h - pad * 2)]);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    const area = fill ? `<path d="${d}L${pts[pts.length - 1][0]},${h}L${pts[0][0]},${h}Z" fill="${fill}"/>` : "";
    const dd = dots ? pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="${i === pts.length - 1 ? 4 : 2.5}" fill="${stroke}"/>`).join("") : "";
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">${area}<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>${dd}</svg>`;
  },
  bars(vals, w, h, color, hi, gap = 4, r = 2) {
    const mx = Math.max(...vals), bw = (w - gap * (vals.length - 1)) / vals.length;
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" aria-hidden="true">${vals.map((v, i) => { const bh = Math.max(2, (v / mx) * h); return `<rect x="${(i * (bw + gap)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${r}" fill="${i === vals.length - 1 && hi ? hi : color}"/>`; }).join("")}</svg>`;
  },
  donut(parts, size, sw, track) {
    const R = (size - sw) / 2, C = 2 * Math.PI * R, tot = parts.reduce((a, p) => a + p[0], 0);
    let off = 0;
    const segs = parts.map(([v, c]) => { const len = (v / tot) * C; const s = `<circle cx="${size / 2}" cy="${size / 2}" r="${R}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-dasharray="${len - 2} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`; off += len; return s; }).join("");
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${R}" fill="none" stroke="${track}" stroke-width="${sw}"/>${segs}</svg>`;
  },
  ring(pct, size, sw, color, track) {
    const R = (size - sw) / 2, C = 2 * Math.PI * R;
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${R}" fill="none" stroke="${track}" stroke-width="${sw}"/><circle cx="${size / 2}" cy="${size / 2}" r="${R}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${(pct / 100) * C} ${C}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
  },
};
window.KIND = { leave: "Leave", overtime: "Overtime", correction: "Correction", payroll: "Payroll" };
