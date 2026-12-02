import { useEffect, type RefObject } from "react";
import type { View } from "react-native";

// Native openScreen carries these small route parameters across reloads.
// Remember the exact opener for a return trip, including duplicate roles.
const openers = new Map<string, { id: string; href?: string }>();
export function rememberOpener(key: string, id: string) {
  openers.delete(key);
  openers.set(key, {
    id,
    href: typeof document === "undefined" ? undefined : document.location.href,
  });
  if (openers.size > 32) openers.delete(openers.keys().next().value!);
}
export function useRouteFocus(
  key: string,
  ready: boolean,
  root: RefObject<View | null>,
  back?: () => void,
  returnFocus?: string,
) {
  useEffect(() => {
    if (!ready || typeof document === "undefined") return;
    const container = root.current as unknown as HTMLElement | null;
    if (!container?.querySelector) return;
    const byId = (value: string) =>
      Array.from(container.querySelectorAll<HTMLElement>("[id]")).find(
        (el) => el.id === value,
      );
    const opener = returnFocus ?? openers.get(key)?.id;
    let entryUrl = document.location.href;
    let historyFrame = 0;
    let observer: MutationObserver | undefined;
    const stopWatching = () => observer?.disconnect();
    function focus(target: HTMLElement) {
      if (!target.hasAttribute("tabindex"))
        target.setAttribute("tabindex", "-1");
      target.focus();
    }
    const frame = requestAnimationFrame(() => {
      entryUrl = document.location.href;
      const heading = byId("devcanon-heading");
      const target = opener ? byId(opener) : undefined;
      if (target || heading) focus((target ?? heading)!);
      openers.delete(key);
      // When the SDK re-verifies an opener, it can appear after its screen.
      if (
        opener &&
        !target &&
        heading &&
        typeof MutationObserver !== "undefined"
      ) {
        observer = new MutationObserver(() => {
          if (document.activeElement !== heading) {
            stopWatching();
            return;
          }
          const restored = byId(opener);
          if (restored) {
            stopWatching();
            focus(restored);
          }
        });
        observer.observe(container, { childList: true, subtree: true });
      }
    });
    // Paseo keeps previous screens mounted during browser history traversal.
    // Restore only this entry and allow the native transition to finish.
    function onHistory() {
      // The host can commit a new URL after mounting the React screen.
      // A departure records the actual URL together with its opener.
      const departure = openers.get(key);
      const url = departure?.href ?? entryUrl;
      if (document.location.href !== url) return;
      const id = departure?.id ?? returnFocus ?? "devcanon-heading";
      const deadline = performance.now() + 750;
      function restore() {
        const target = byId(id);
        if (document.location.href !== url) return;
        if (
          target?.getClientRects().length &&
          (document.activeElement === document.body ||
            !container?.contains(document.activeElement))
        )
          focus(target);
        if (performance.now() < deadline)
          historyFrame = requestAnimationFrame(restore);
      }
      historyFrame = requestAnimationFrame(restore);
    }
    const stopRestore = () => {
      stopWatching();
      cancelAnimationFrame(historyFrame);
    };
    function onKey(event: KeyboardEvent) {
      stopRestore();
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        back &&
        container?.contains(document.activeElement)
      ) {
        event.preventDefault();
        event.stopPropagation();
        back();
      }
    }
    window.addEventListener("popstate", onHistory);
    document.addEventListener("pointerdown", stopRestore);
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      stopRestore();
      window.removeEventListener("popstate", onHistory);
      document.removeEventListener("pointerdown", stopRestore);
      document.removeEventListener("keydown", onKey);
    };
  }, [key, ready, root, back, returnFocus]);
}
