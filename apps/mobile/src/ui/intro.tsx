import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { Sheet, T } from "./kit";
import { useTheme } from "./theme";

// A screen's or a card's explanation as one short line with an "i" (D297), like the website's InfoTip (apps/web/src/staff/infotip.tsx):
// the first sentence stays on the screen, the whole text opens in a sheet when the "i" is pressed. Phones have no hover, so it opens
// on a press. Nothing is hidden for good: the sheet always holds the full text, and a screen reader reads the "i" as "More about …".

/** The first sentence of a text, or the whole text when it has only one. */
export function firstSentence(text: string): string {
  const m = /^(.+?[.!?])\s+\S/.exec(text);
  return m ? m[1]! : text;
}

export function Intro({ text, title = "About this screen", v = "muted" }: { text: string; title?: string; v?: "muted" | "small" }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const short = firstSentence(text);
  const more = short.length < text.length;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
      <T v={v} style={{ flex: 1 }}>
        {short}
      </T>
      {more ? (
        <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`More about this: ${short}`} hitSlop={10} style={({ pressed }) => ({ width: 28, height: 28, marginTop: -4, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? c.accentSoft : "transparent" })}>
          <Ionicons name="information-circle-outline" size={20} color={c.muted} />
        </Pressable>
      ) : null}
      {open ? (
        <Sheet title={title} onClose={() => setOpen(false)}>
          <T selectable>{text}</T>
        </Sheet>
      ) : null}
    </View>
  );
}
