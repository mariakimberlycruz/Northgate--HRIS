import { useState } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Stop, Rect } from "react-native-svg";
import { NUM, useTheme } from "./theme";

// Small charts for the overview: a sparkline, an area line, a donut and month bars. Each has an accessibility label that says the
// figures in words, so nothing is carried by the picture alone.

function useWidth(initial = 300): [number, (e: LayoutChangeEvent) => void] {
  const [w, setW] = useState(initial);
  return [w, (e) => setW(Math.max(40, Math.round(e.nativeEvent.layout.width)))];
}

const points = (values: number[], w: number, h: number, pad = 6) => {
  const max = Math.max(...values);
  const lo = Math.min(...values);
  // a trend line starts a little below its lowest point, so the change is visible (the figures are in the label)
  const min = lo - (max - lo) * 0.25;
  const span = max - min || 1;
  return values.map((v, i) => ({ x: pad + (values.length === 1 ? (w - 2 * pad) / 2 : (i * (w - 2 * pad)) / (values.length - 1)), y: pad + (h - 2 * pad) * (1 - (v - min) / span) }));
};

export function Sparkline({ values, height = 34, label, color }: { values: number[]; height?: number; label: string; color?: string }) {
  const { c } = useTheme();
  const [w, onLayout] = useWidth(120);
  if (values.length === 0) return null;
  const p = points(values, w, height, 5);
  const d = p.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ");
  const last = p[p.length - 1]!;
  return (
    <View onLayout={onLayout} accessible accessibilityLabel={label} style={{ height }}>
      <Svg width={w} height={height}>
        <Path d={d} stroke={color ?? c.accent} strokeWidth={2.5} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        <Circle cx={last.x} cy={last.y} r={4.5} fill={color ?? c.accent} />
      </Svg>
    </View>
  );
}

export function AreaLine({ values, labels, height = 150, label }: { values: number[]; labels?: string[]; height?: number; label: string }) {
  const { c } = useTheme();
  const [w, onLayout] = useWidth();
  if (values.length === 0) return null;
  const p = points(values, w, height - (labels ? 16 : 0), 8);
  const line = p.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ");
  const base = height - (labels ? 16 : 0);
  const area = `${line} L${p[p.length - 1]!.x},${base} L${p[0]!.x},${base} Z`;
  return (
    <View onLayout={onLayout} accessible accessibilityLabel={label}>
      <Svg width={w} height={base}>
        <Defs>
          <LinearGradient id="g" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={c.accent} stopOpacity={0.28} />
            <Stop offset="1" stopColor={c.accent} stopOpacity={0.04} />
          </LinearGradient>
        </Defs>
        <Path d={area} fill="url(#g)" />
        <Path d={line} stroke={c.accent} strokeWidth={2} fill="none" />
        {p.map((q, i) => (
          <Circle key={i} cx={q.x} cy={q.y} r={i === p.length - 1 ? 5 : 3.5} fill={i === p.length - 1 ? c.accent : c.surface} stroke={c.accent} strokeWidth={1.5} />
        ))}
      </Svg>
      {labels ? (
        <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 2 }}>
          {labels.map((l, i) => (
            <Text key={i} style={{ color: c.faint, fontSize: 10.5, ...NUM }}>
              {l}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function Donut({ segments, size = 104, label }: { segments: Array<{ value: number; color: string }>; size?: number; label: string }) {
  const { c } = useTheme();
  const total = segments.reduce((n, s) => n + s.value, 0);
  const r = size / 2 - 9;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  return (
    <View accessible accessibilityLabel={label} style={{ width: size, height: size }}>
      <Svg width={size} height={size} style={{ transform: [{ rotate: "-90deg" }] }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={c.bar} strokeWidth={14} fill="none" />
        {total > 0
          ? segments.map((s, i) => {
              const len = (s.value / total) * circ;
              const el = <Circle key={i} cx={size / 2} cy={size / 2} r={r} stroke={s.color} strokeWidth={14} fill="none" strokeDasharray={`${len} ${circ - len}`} strokeDashoffset={-offset} />;
              offset += len;
              return el;
            })
          : null}
      </Svg>
    </View>
  );
}

export function Bars({ values, labels, height = 110, label }: { values: number[]; labels: string[]; height?: number; label: string }) {
  const { c } = useTheme();
  const [w, onLayout] = useWidth();
  const max = Math.max(...values, 1);
  const n = values.length || 1;
  const gap = 6;
  const bw = Math.max(4, (w - gap * (n - 1)) / n);
  return (
    <View onLayout={onLayout} accessible accessibilityLabel={label}>
      <Svg width={w} height={height}>
        {values.map((v, i) => {
          const h = Math.max(6, (v / max) * (height - 4));
          return <Rect key={i} x={i * (bw + gap)} y={height - h} width={bw} height={h} rx={3} fill={i === n - 1 ? c.accent : c.bar} />;
        })}
      </Svg>
      <View style={{ flexDirection: "row", gap }}>
        {labels.map((l, i) => (
          <Text key={i} style={{ width: bw, textAlign: "center", color: c.faint, fontSize: 10.5, marginTop: 4, ...NUM }}>
            {l}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** The run's place on the pipeline: done steps ticked, the current one highlighted. */
export function Pipeline({ steps, current }: { steps: string[]; current: number }) {
  const { c } = useTheme();
  return (
    <View accessible accessibilityLabel={`Pipeline: ${steps.map((s, i) => `${s} ${i < current ? "done" : i === current ? "current" : "to do"}`).join(", ")}`} style={{ flexDirection: "row", alignItems: "flex-start" }}>
      {steps.map((s, i) => {
        const done = i < current;
        const now = i === current;
        const col = done ? c.ok : now ? c.warn : c.faint;
        return (
          <View key={s} style={{ flex: 1, alignItems: "center" }}>
            <View style={{ flexDirection: "row", alignItems: "center", width: "100%" }}>
              <View style={{ flex: 1, height: 2, backgroundColor: i === 0 ? "transparent" : i <= current ? c.ok : c.border }} />
              <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: col, backgroundColor: done ? c.ok : "transparent", alignItems: "center", justifyContent: "center" }}>
                {done ? <Text style={{ color: c.mode === "dark" ? "#052e12" : "#fff", fontSize: 11, fontWeight: "800" }}>✓</Text> : now ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.warn }} /> : null}
              </View>
              <View style={{ flex: 1, height: 2, backgroundColor: i === steps.length - 1 ? "transparent" : i < current ? c.ok : c.border }} />
            </View>
            <Text style={{ color: now ? c.warn : done ? c.text : c.muted, fontSize: 11, marginTop: 4, fontWeight: now ? "700" : "500" }} numberOfLines={1}>
              {s}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export function Legend({ items }: { items: Array<{ color: string; text: string }> }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 5 }}>
      {items.map((i) => (
        <View key={i.text} style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <View style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: i.color }} />
          <Text style={{ color: c.text, fontSize: 13, ...NUM }}>{i.text}</Text>
        </View>
      ))}
    </View>
  );
}
