"use client";

import { useEffect, useRef } from "react";

/**
 * §13's keyboard rules for a modal (§6.11): focus goes into the dialog when it
 * opens, Tab cycles inside it rather than reaching the table behind the overlay,
 * and closing puts focus back on the control that opened it.
 *
 * **Why this is a hook and not two copies.** The Bankrupt and End game dialogs
 * are both plain modals built on `role="dialog"` (no dialog library), so the
 * three rules were written out once here. A `disabled` first control — an
 * End game list whose first player is already out — used to defeat `autoFocus`
 * and leave focus on the trigger, behind the overlay: the keyboard user then had
 * no visible focus and Escape did nothing. This picks the first *enabled*
 * control instead, and focuses the panel itself in the impossible case that
 * nothing inside is focusable.
 *
 * It does not handle Escape: the dialogs already close on it, and a dialog that
 * is `busy` must refuse to close, which is a rule about the flow rather than
 * about focus.
 *
 * The element that had focus is remembered when the dialog opens and refocused
 * when it unmounts. Nothing here traps a keyboard user: Escape (or Cancel, or
 * the backdrop) always closes, and only Tab is redirected.
 */

const FOCUSABLE = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "[tabindex]",
].join(",");

function focusableIn(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => {
    if (element.hasAttribute("disabled")) return false;
    if (element.getAttribute("aria-hidden") === "true") return false;
    if (element.tabIndex < 0) return false;
    // A control inside a `hidden` region is not rendered. The dialogs have no
    // such region today; this keeps the rule honest if one is added without
    // jsdom's layout engine being able to say so in a unit test.
    if (element.closest("[hidden]") !== null) return false;
    return true;
  });
}

export function useDialogFocus(open: boolean) {
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const panel = panelRef.current;
    if (panel === null) return;

    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const first = focusableIn(panel)[0] ?? panel;
    first.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;

      const focusable = focusableIn(panel);

      if (focusable.length === 0) {
        // Nothing to move to: keep the panel itself focused rather than let Tab
        // wander behind the overlay.
        event.preventDefault();
        panel.focus();
        return;
      }

      const active = document.activeElement;
      const firstControl = focusable[0];
      const lastControl = focusable[focusable.length - 1];

      if (!panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? lastControl : firstControl).focus();
        return;
      }

      if (event.shiftKey && active === firstControl) {
        event.preventDefault();
        lastControl.focus();
      } else if (!event.shiftKey && active === lastControl) {
        event.preventDefault();
        firstControl.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);

    return () => {
      document.removeEventListener("keydown", onKeyDown, true);

      const target = returnFocusRef.current;
      if (target !== null && target.isConnected) {
        target.focus();
      }
    };
  }, [open]);

  return panelRef;
}
