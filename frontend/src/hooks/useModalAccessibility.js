import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const activeModalStack = [];
let previousBodyOverflow = null;

/**
 * Provides Escape-key closing, initial focus placement, Tab focus trapping,
 * stacked-modal isolation, background scroll locking, and focus restoration
 * on close for accessible modal dialogs.
 */
export function useModalAccessibility({
  isOpen,
  onClose,
  disabled = false,
  containerRef,
  initialFocusRef = null,
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return undefined;

    const modalToken = Symbol("modal");
    if (activeModalStack.length === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    activeModalStack.push(modalToken);

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (
      initialFocusRef?.current instanceof HTMLElement &&
      !initialFocusRef.current.hasAttribute("disabled")
    ) {
      initialFocusRef.current.focus();
    } else {
      const container = containerRef?.current;
      if (container) {
        const focusables = container.querySelectorAll(FOCUSABLE_SELECTOR);
        if (focusables.length > 0 && focusables[0] instanceof HTMLElement) {
          focusables[0].focus();
        } else {
          container.focus();
        }
      }
    }

    function handleKeyDown(e) {
      // Only the topmost modal in a stacked dialog flow should intercept keys.
      if (activeModalStack[activeModalStack.length - 1] !== modalToken) {
        return;
      }

      if (e.key === "Escape") {
        if (!disabled && typeof onCloseRef.current === "function") {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }

      if (e.key !== "Tab") return;
      const container = containerRef?.current;
      if (!container) return;

      const focusables = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
        (el) => el instanceof HTMLElement && el.offsetParent !== null
      );
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === container)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const idx = activeModalStack.lastIndexOf(modalToken);
      if (idx !== -1) {
        activeModalStack.splice(idx, 1);
      }
      if (activeModalStack.length === 0) {
        document.body.style.overflow = previousBodyOverflow ?? "";
        previousBodyOverflow = null;
      }
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") {
        previousFocus.focus();
      }
    };
  }, [isOpen, disabled, containerRef, initialFocusRef]);
}