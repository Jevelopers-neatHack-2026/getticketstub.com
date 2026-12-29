"use client";
import styles from "./EditSaveNotice.module.css";

/** Persistent notice that the current editor design could not be saved locally. */
export function EditSaveNotice({ show, sticky = false }: { show: boolean; sticky?: boolean }) {
  return (
    <p role="status" aria-live="polite" aria-atomic="true" className={sticky ? styles.sticky : styles.notice}>
      {show && <>This design couldn&apos;t be saved on this device. Your changes are still here, but may be lost if you leave or reload.</>}
    </p>
  );
}
