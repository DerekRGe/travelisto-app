import clsx from "clsx";
import type { ComponentProps } from "react";

/**
 * A textarea that grows with its text, and with its placeholder while empty.
 * An invisible copy with the same classes sits in the same grid cell and sets
 * the height, so it works where `field-sizing: content` doesn't (iOS Safari
 * ignores a placeholder that wraps).
 */
export function AutoTextarea({ className, wrapClassName, value, placeholder, ...rest }: ComponentProps<"textarea"> & { wrapClassName?: string }) {
  const shown = String(value ?? "") || placeholder || "";
  return (
    <div className={clsx("grid", wrapClassName)}>
      <div aria-hidden className={clsx(className, "invisible col-start-1 row-start-1 whitespace-pre-wrap break-words")}>
        {shown + " "}
      </div>
      <textarea {...rest} value={value} placeholder={placeholder} className={clsx(className, "col-start-1 row-start-1 resize-none overflow-hidden")} />
    </div>
  );
}
