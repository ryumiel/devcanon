import { ExternalLink } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

// The workspace follows the reviewed project page inside Paseo's native chrome.
export const ink = "#232c2a";
export const muted = "#506158";
export const line = "#d9e0d8";
export const forest = "#23483d";
export const paper = "#f7f7f3";

export function Copy({
  children,
  small = false,
  strong = false,
}: {
  children: ReactNode;
  small?: boolean;
  strong?: boolean;
}) {
  return (
    <Text
      style={{
        color: small ? muted : ink,
        fontSize: small ? 13 : 15,
        lineHeight: small ? 19 : 22,
        fontWeight: strong ? "700" : "400",
        flexShrink: 1,
      }}
    >
      {children}
    </Text>
  );
}

export function Title({
  children,
  hero = false,
  compact = false,
}: {
  children: ReactNode;
  hero?: boolean;
  compact?: boolean;
}) {
  const size = hero ? (compact ? 32 : 44) : 21;
  return (
    <Text
      nativeID={hero ? "devcanon-heading" : undefined}
      accessibilityRole="header"
      style={{
        color: ink,
        fontSize: size,
        lineHeight: size + 6,
        fontWeight: "700",
        letterSpacing: hero ? -1.3 : -0.45,
      }}
    >
      {children}
    </Text>
  );
}

export function Panel({
  children,
  accent = false,
}: {
  children: ReactNode;
  accent?: boolean;
}) {
  return (
    <View
      style={{
        backgroundColor: accent ? "#f1f5e9" : "#ffffff",
        borderWidth: 1,
        borderColor: accent ? "#cddabd" : line,
        borderLeftWidth: accent ? 4 : 1,
        borderLeftColor: accent ? "#799e5b" : line,
        borderRadius: 12,
        padding: 18,
        gap: 10,
        minWidth: 0,
      }}
    >
      {children}
    </View>
  );
}

export function Action({
  label,
  onPress,
  id,
  primary = false,
  arrow = false,
}: {
  label: string;
  onPress: () => void;
  id?: string;
  primary?: boolean;
  arrow?: boolean;
}) {
  return (
    <Pressable
      nativeID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        alignSelf: primary ? "flex-start" : "stretch",
        maxWidth: "100%",
        minHeight: 44,
        paddingHorizontal: primary ? 13 : 2,
        paddingVertical: 8,
        alignItems: "center",
        gap: 8,
        flexDirection: "row",
        justifyContent: primary ? "center" : "space-between",
        borderRadius: primary ? 6 : 2,
        borderTopWidth: arrow && !primary ? 1 : 0,
        borderTopColor: line,
        backgroundColor: primary ? forest : pressed ? "#edf1ed" : "transparent",
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Text
        style={{
          fontSize: 14,
          lineHeight: 20,
          flexShrink: 1,
          fontWeight: primary ? "700" : "500",
          color: primary ? "#ffffff" : forest,
        }}
      >
        {label}
      </Text>
      {arrow && (
        <Text
          accessible={false}
          style={{ fontSize: 16, color: primary ? "#ffffff" : forest }}
        >
          ↗
        </Text>
      )}
    </Pressable>
  );
}

export function SourceLink({ url, label }: { url: string; label: string }) {
  return (
    <ExternalLink href={url} accessibilityLabel={label}>
      <Text
        style={{
          color: forest,
          paddingVertical: 12,
          minHeight: 44,
          fontSize: 14,
          fontWeight: "600",
          textDecorationLine: "underline",
        }}
      >
        {label}
      </Text>
    </ExternalLink>
  );
}

export function Stamp({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        maxWidth: "100%",
        alignSelf: "flex-start",
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 5,
        backgroundColor: "#edf1ed",
      }}
    >
      <Text
        style={{
          color: "#42584d",
          fontSize: 12,
          lineHeight: 18,
          fontWeight: "600",
        }}
      >
        {children}
      </Text>
    </View>
  );
}

export function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
