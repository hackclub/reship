// Stickers on the closed box: grab one, carry it, press it down somewhere
// else. The scene owns the stickers and their motion; this file turns
// pointer input into pick / move / drop and plays the sounds.

export function bindStickers(parcel, { scene, canPlay, sound }) {
  let pointer = null;
  let justDropped = false;

  const local = (e) => {
    const r = parcel.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const hit = (e) => (canPlay() ? scene().stickers.at(...local(e)) : null);

  // Capture phase, so a sticker wins over the tape and controls beneath it.
  parcel.addEventListener(
    "pointerdown",
    (e) => {
      if (pointer !== null || e.button > 0) return;
      const id = hit(e);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      pointer = e.pointerId;
      parcel.setPointerCapture(e.pointerId);
      parcel.classList.add("sticker-held");
      scene().stickers.pick(id, ...local(e));
      sound.peel();
    },
    { capture: true },
  );
  parcel.addEventListener("pointermove", (e) => {
    if (e.pointerId === pointer) {
      scene().stickers.move(...local(e));
      return;
    }
    if (pointer === null && e.pointerType === "mouse") parcel.classList.toggle("sticker-hover", !!hit(e));
  });
  const end = (cancel) => (e) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    justDropped = true;
    setTimeout(() => (justDropped = false), 0);
    parcel.classList.remove("sticker-held");
    scene().stickers.drop(cancel);
  };
  parcel.addEventListener("pointerup", end(false));
  parcel.addEventListener("pointercancel", end(true));
  parcel.addEventListener("lostpointercapture", end(false));
  // No stray click on whatever was under the drop.
  parcel.addEventListener(
    "click",
    (e) => {
      if (!justDropped) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
  // Touch: holding a sticker must not scroll the page.
  parcel.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 1 && hit(e.touches[0])) e.preventDefault();
    },
    { passive: false },
  );
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pointer !== null) {
      const id = pointer;
      pointer = null;
      parcel.releasePointerCapture?.(id);
      parcel.classList.remove("sticker-held");
      scene().stickers.drop(true);
    }
  });

  return {
    get holding() {
      return pointer !== null || !!scene()?.stickers.holding;
    },
  };
}
